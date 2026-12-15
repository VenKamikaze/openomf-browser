#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Fetches and builds the browser build's libraries into
# $DEPS_DIR/wasm-prefix (static, wasm), where CMake finds them:
#
#   zlib        v1.3.2           (for libpng)
#   libpng      v1.6.59          (screenshots)
#   libxmp      libxmp-4.7.4     (PSM music)
#   SDL2_mixer  release-2.8.0    (the mixer only: no codec libraries)
#   libconfuse  v3.4             (openomf.conf; its lexer needs flex)
#
# SDL 2 itself is Emscripten's sdl2 port, from the checkout
# scripts/setup-emsdk.sh made. ENet and vnet are git submodules (ext/).
#
#   scripts/fetch-deps.sh
#   scripts/fetch-deps.sh clean      # remove the sources, builds and prefix
#
# Run scripts/setup-emsdk.sh once before. Environment:
#   DEPS_DIR   as for setup-emsdk.sh (default: <repo>/build-deps)
#   JOBS       parallel jobs (default: the number of CPUs)
#
# Sources are git clones of the pinned tags (checked against the pinned
# commits), never GitHub archive downloads. A library is rebuilt when its
# pin changes (its clone is replaced), when RECIPE_REV changes (all of them),
# when emcc's version changes, and libpng and SDL2_mixer also when zlib or
# SDL 2 change; otherwise a second run only checks.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPS_DIR="${DEPS_DIR:-$root/build-deps}"
mkdir -p "$DEPS_DIR"
DEPS_DIR="$(cd "$DEPS_DIR" && pwd)"
SRC_DIR="$DEPS_DIR/src"
OBJ_DIR="$DEPS_DIR/wasm-build"
PREFIX="$DEPS_DIR/wasm-prefix"
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)}"

case "${1:-}" in
	-h|--help) sed -n '4,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
	clean) rm -rf "$SRC_DIR" "$OBJ_DIR" "$PREFIX"; echo "fetch-deps.sh: removed the sources, builds and prefix"; exit 0 ;;
	"") ;;
	*) echo "fetch-deps.sh: unknown option $1 (see --help)" >&2; exit 2 ;;
esac

log()
{
	echo "fetch-deps.sh: $*"
}

if [ ! -f "$DEPS_DIR/env.sh" ]; then
	log "$DEPS_DIR/env.sh not found, run scripts/setup-emsdk.sh first"
	exit 1
fi
# shellcheck source=/dev/null
source "$DEPS_DIR/env.sh"

# name  repository  tag  commit
PINS=(
	"zlib       https://github.com/madler/zlib.git          v1.3.2          da607da739fa6047df13e66a2af6b8bec7c2a498"
	"libpng     https://github.com/pnggroup/libpng.git      v1.6.59         cd952f49f95bb27154ae77dbb103032d95f6e580"
	"libxmp     https://github.com/libxmp/libxmp.git        libxmp-4.7.4    5d4f6aa2c7dcdf8e9cd8129fe579d45b36a302da"
	"SDL2_mixer https://github.com/libsdl-org/SDL_mixer.git release-2.8.0   a37e09f85d321a13dfcf0d4432827ee09beeb623"
	"libconfuse https://github.com/libconfuse/libconfuse.git v3.4           45b0d08f83190ed20511cfd612e195e6e2d17377"
)

# Bump when a recipe below changes: every library is rebuilt.
RECIPE_REV=3

CFLAGS_DEPS=(-O2 -DNDEBUG)

mkdir -p "$SRC_DIR" "$OBJ_DIR" "$PREFIX/.stamps"

# fetch NAME URL TAG COMMIT: a shallow clone of TAG, which must be COMMIT.
# A clone of another pin of the same repository is replaced.
fetch()
{
	local name="$1" url="$2" tag="$3" commit="$4" dir="$SRC_DIR/$1"
	if [ -d "$dir/.git" ] && [ "$(git -C "$dir" rev-parse HEAD)" = "$commit" ]; then
		return 0
	fi
	if [ -d "$dir/.git" ] && [ "$(git -C "$dir" remote get-url origin 2>/dev/null)" = "$url" ]; then
		log "$name: replacing the clone of another version"
		rm -rf "$dir"
	elif [ -e "$dir" ]; then
		log "$dir is not a clone of $url; remove it (scripts/fetch-deps.sh clean)"
		exit 1
	fi
	log "cloning $name $tag"
	git -c advice.detachedHead=false clone -q --depth 1 --branch "$tag" "$url" "$dir"
	if [ "$(git -C "$dir" rev-parse HEAD)" != "$commit" ]; then
		log "$name $tag is not the pinned commit $commit (tag moved?)"
		exit 1
	fi
}

# The stamp holds what a library was built from: pin, recipe and compiler.
stamp_value()
{
	echo "$1 $RECIPE_REV $(emcc -dumpversion)"
}

built()
{
	[ -f "$PREFIX/.stamps/$1" ] && [ "$(cat "$PREFIX/.stamps/$1")" = "$(stamp_value "$2")" ]
}

mark_built()
{
	stamp_value "$2" > "$PREFIX/.stamps/$1"
}

cmake_dep()
{
	local name="$1"; shift
	rm -rf "${OBJ_DIR:?}/$name"
	emcmake cmake -S "$SRC_DIR/$name" -B "$OBJ_DIR/$name" \
		-DCMAKE_BUILD_TYPE=Release \
		-DCMAKE_C_FLAGS_RELEASE="${CFLAGS_DEPS[*]}" \
		-DCMAKE_INSTALL_PREFIX="$PREFIX" \
		-DCMAKE_PREFIX_PATH="$PREFIX" \
		-DCMAKE_FIND_ROOT_PATH="$PREFIX" \
		-DBUILD_SHARED_LIBS=OFF \
		"$@" >"$OBJ_DIR/$name.configure.log" 2>&1 ||
		{ tail -n 30 "$OBJ_DIR/$name.configure.log"; log "$name: configure failed"; exit 1; }
	cmake --build "$OBJ_DIR/$name" -j "$JOBS" >"$OBJ_DIR/$name.build.log" 2>&1 ||
		{ tail -n 30 "$OBJ_DIR/$name.build.log"; log "$name: build failed"; exit 1; }
	cmake --install "$OBJ_DIR/$name" >"$OBJ_DIR/$name.install.log" 2>&1 ||
		{ tail -n 30 "$OBJ_DIR/$name.install.log"; log "$name: install failed"; exit 1; }
}

build_zlib()
{
	cmake_dep zlib -DZLIB_BUILD_SHARED=OFF -DZLIB_BUILD_TESTING=OFF -DZLIB_BUILD_MINIZIP=OFF
}

build_libpng()
{
	cmake_dep libpng -DPNG_SHARED=OFF -DPNG_STATIC=ON -DPNG_TESTS=OFF -DPNG_TOOLS=OFF \
		-DPNG_FRAMEWORK=OFF -DZLIB_ROOT="$PREFIX"
}

build_libxmp()
{
	cmake_dep libxmp -DBUILD_SHARED=OFF -DBUILD_STATIC=ON -DLIBXMP_DOCS=OFF
}

# SDL2_mixer's own build wants an SDL2 package Emscripten's port does not
# install, and OpenOMF uses it only to mix (sdl_backend.c builds its own
# Mix_Chunks and hooks music), so its core is compiled directly with no
# MUSIC_* codec enabled.
build_SDL2_mixer()
{
	local src="$SRC_DIR/SDL2_mixer" obj="$OBJ_DIR/SDL2_mixer" f
	rm -rf "$obj"; mkdir -p "$obj"
	for f in "$src"/src/*.c "$src"/src/codecs/*.c; do
		emcc "${CFLAGS_DEPS[@]}" -sUSE_SDL=2 -I"$src/include" -I"$src/src" -I"$src/src/codecs" \
			-c "$f" -o "$obj/$(basename "$f" .c).o" 2>>"$obj/build.log" ||
			{ tail -n 30 "$obj/build.log"; log "SDL2_mixer: compiling $f failed"; exit 1; }
	done
	rm -f "$PREFIX/lib/libSDL2_mixer.a"
	mkdir -p "$PREFIX/lib" "$PREFIX/include/SDL2"
	emar rcs "$PREFIX/lib/libSDL2_mixer.a" "$obj"/*.o
	cp "$src/include/SDL_mixer.h" "$PREFIX/include/SDL2/"
}

# libconfuse's autotools build needs gettext's autopoint; its two files
# need nothing but the lexer generated by flex, so they are compiled directly.
build_libconfuse()
{
	local src="$SRC_DIR/libconfuse/src" obj="$OBJ_DIR/libconfuse" version
	command -v flex >/dev/null || { log "libconfuse needs flex (Arch: pacman -S flex; Debian/Ubuntu: apt install flex)"; exit 1; }
	version="${CONFUSE_TAG#v}"
	rm -rf "$obj"; mkdir -p "$obj"
	flex -Pcfg_yy -o"$obj/lexer.c" "$src/lexer.l"
	# confuse.c declares the flex function cfg_yylex_destroy as returning
	# void, flex defines it returning int. Natively harmless; wasm-ld turns
	# the mismatched call into a trap, so the copy compiled here says int.
	sed 's/^extern void cfg_yylex_destroy(void);$/extern int cfg_yylex_destroy(void);/' \
		"$src/confuse.c" > "$obj/confuse.c"
	grep -q '^extern int cfg_yylex_destroy(void);$' "$obj/confuse.c" ||
		{ log "libconfuse: the cfg_yylex_destroy declaration was not found to fix"; exit 1; }
	local defs=(
		-D_GNU_SOURCE -DPACKAGE=\"confuse\" -DPACKAGE_VERSION=\""$version"\"
		-DPACKAGE_STRING=\""libConfuse $version"\" -DLOCALEDIR=\"/usr/share/locale\"
		-DHAVE_UNISTD_H -DHAVE_STRING_H -DHAVE_STRINGS_H -DHAVE_SYS_STAT_H
		-DHAVE_FMEMOPEN -DHAVE_REALLOCARRAY -DHAVE_STRCASECMP -DHAVE_STRDUP
		-DHAVE_STRNDUP -DHAVE_SETENV -DHAVE_UNSETENV
	)
	if ! { emcc "${CFLAGS_DEPS[@]}" "${defs[@]}" -I"$src" -c "$obj/confuse.c" -o "$obj/confuse.o" 2>"$obj/build.log" &&
		emcc "${CFLAGS_DEPS[@]}" "${defs[@]}" -I"$src" -c "$obj/lexer.c" -o "$obj/lexer.o" 2>>"$obj/build.log"; }; then
		tail -n 30 "$obj/build.log"; log "libconfuse: build failed"; exit 1
	fi
	rm -f "$PREFIX/lib/libconfuse.a"
	mkdir -p "$PREFIX/lib" "$PREFIX/include"
	emar rcs "$PREFIX/lib/libconfuse.a" "$obj/confuse.o" "$obj/lexer.o"
	cp "$src/confuse.h" "$PREFIX/include/"
}

# The SDL 2 checkout Emscripten's sdl2 port is built from (env.sh)
sdl2_version=unknown
if [ -n "${EMCC_LOCAL_PORTS:-}" ]; then
	sdl2_version="$(git -C "${EMCC_LOCAL_PORTS#sdl2=}" describe --tags --exact-match 2>/dev/null || echo unknown)"
fi

for pin in "${PINS[@]}"; do
	# shellcheck disable=SC2086
	set -- $pin
	name="$1" url="$2" tag="$3" commit="$4"
	[ "$name" = libconfuse ] && CONFUSE_TAG="$tag"
	what="$tag $commit"
	# libpng is built against zlib, SDL2_mixer against SDL 2: a new one rebuilds it
	[ "$name" = libpng ] && what="$what zlib=$(cat "$PREFIX/.stamps/zlib")"
	[ "$name" = SDL2_mixer ] && what="$what sdl2=$sdl2_version"
	fetch "$name" "$url" "$tag" "$commit"
	if built "$name" "$what"; then
		log "$name $tag is built"
	else
		log "building $name $tag"
		"build_$name"
		mark_built "$name" "$what"
	fi
done

log "done; the libraries are in $PREFIX"
