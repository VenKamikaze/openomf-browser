#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Packs the release: the static site of the browser game, ready to be unpacked into a web server's directory, and the
# native Linux game with vnet, for players who join rooms from a desktop (doc/browser-port/deploy.md):
#
#   scripts/package-release.sh                     # both, into build/dist/ (each with a .sha256)
#   scripts/package-release.sh --site              # only openomf-browser-site-VERSION.tar.gz
#   scripts/package-release.sh --native            # only openomf-browser-linux-ARCH-VERSION.tar.gz
#   scripts/package-release.sh --out DIR           # another output directory
#   scripts/package-release.sh --version NAME      # the name in the file and directory names
#   scripts/package-release.sh --site-dir DIR      # another browser build (default build-web/site)
#   scripts/package-release.sh --native-dir DIR    # another native build (default build-release)
#
# Needs scripts/build-wasm.sh first (for the site) and scripts/build-native.sh --release (for the native game), and
# node (to read web/config.js). Each tarball holds one directory and nothing else:
#
#   the site, openomf-browser-site-VERSION/:
#     index.html page.css page.js data.js ticker.js favicon.svg fonts/   the page (from web/: a fixed list)
#     config.js                     the template: relay '' (no online play), testMode false; the deployed copy is
#                                   edited (deploy.md, section 3)
#     openomf.js openomf.wasm openomf.data   the game; openomf.data holds openomf.bk, gamecontrollerdb.txt, the
#                                   language files and the shaders
#     openomf-assets.zip            One Must Fall 2097's data (freeware), unmodified: the pinned size and SHA-256
#     LICENSE licenses/ MANIFEST.txt SHA256SUMS   OpenOMF's licence, those of everything compiled in, what this is,
#                                   a checksum of every file
#
#   the native game, openomf-browser-linux-ARCH-VERSION/:
#     openomf                       the game (Release, USE_VNET=ON); it finds resources/ and shaders/ beside itself
#     resources/                    openomf.bk, gamecontrollerdb.txt, the language files, and the game data
#                                   (OMF2097/* of the same pinned openomf-assets.zip, unmodified)
#     shaders/                      the OpenGL 3 renderer's shaders
#     README.txt LICENSE licenses/ MANIFEST.txt SHA256SUMS   how to run it and join a room, the licences, what
#                                   this is (with the system libraries it needs), a checksum of every file
#
# The page files are a fixed list, the same as CMakeLists.txt's OMF_PAGE_FILES (checked): another file in web/ stops
# the script, as does a page file of the build that differs from web/ (a stale build), a config.js that names a relay
# or turns test mode on (it is run, not grepped), a game data archive that is not the pinned one, a native build that
# is not Release with USE_VNET=ON, and any symlink. The packages are reproducible: files sorted, owner root, every
# time stamp SOURCE_DATE_EPOCH (default: the time of the git commit; 1 outside git), no gzip name or time, so the
# same builds give the same bytes. VERSION defaults to `git describe --tags --always`, with "-dirty" added when the
# working tree differs from the commit. The last lines printed are the paths of the tarballs.
#
# Adapted from yquake2-browser scripts/package-release.sh.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
site_build="${WASM_DIR:-$root/build-web/site}"
native_build="$root/build-release"
deps="${DEPS_DIR:-$root/build-deps}"
out="$root/build/dist"
version=""
want_site=1 want_native=1
abs() { case "$1" in /*) echo "$1" ;; *) echo "$PWD/$1" ;; esac; }
while [ $# -gt 0 ]; do
	case "$1" in
		--site) want_site=1; want_native=0; shift ;;
		--native) want_site=0; want_native=1; shift ;;
		--out) out="$(abs "${2:?--out needs a directory}")"; shift 2 ;;
		--version) version="${2:?--version needs a name}"; shift 2 ;;
		--site-dir) site_build="$(abs "${2:?--site-dir needs a directory}")"; shift 2 ;;
		--native-dir) native_build="$(abs "${2:?--native-dir needs a directory}")"; shift 2 ;;
		-h|--help) sed -n '4,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
		*) echo "package-release.sh: unknown option $1 (see --help)" >&2; exit 2 ;;
	esac
done

die() { echo "package-release.sh: $*" >&2; exit 1; }
# not_stale FILE HOW: the build FILE must be as new as every source it is built from (a stale build would pack old
# code under the current commit's name). -print -quit: no pipe, so no SIGPIPE under pipefail.
not_stale() {
	local newer
	# only what goes into the build: a newer file the build does not use (vnet's Go relay, a README) would otherwise
	# ask for a rebuild that never touches FILE
	newer="$(cd "$root" && find src ext/enet/*.c ext/enet/include ext/enet-vnet ext/vnet/src ext/vnet/include \
		cmake-scripts CMakeLists.txt shaders resources/openomf.bk resources/*.TXT resources/gamecontrollerdb/gamecontrollerdb.txt \
		-type f -newer "$1" -print -quit)"
	[ -z "$newer" ] || die "$newer is newer than $1: run $2 again"
}
for tool in tar gzip sha256sum find sort install unzip node cmp od; do command -v "$tool" > /dev/null || die "$tool not found"; done
tar --version 2> /dev/null | grep -q 'GNU tar' || die "GNU tar is needed (--sort, --mtime, --owner)"

commit="unknown"
if git -C "$root" rev-parse --git-dir > /dev/null 2>&1; then
	commit="$(git -C "$root" rev-parse HEAD 2> /dev/null || echo unknown)"
	if [ -z "$version" ]; then
		version="$(git -C "$root" describe --tags --always 2> /dev/null || echo "${commit:0:12}")"
		[ -z "$(git -C "$root" status --porcelain 2> /dev/null)" ] || version="$version-dirty"
	fi
fi
version="${version:-unknown}"
case "$version" in *[!A-Za-z0-9._+-]*|"") die "the version name may hold only letters, digits and . _ + -" ;; esac
if [ -z "${SOURCE_DATE_EPOCH:-}" ]; then
	SOURCE_DATE_EPOCH="$(git -C "$root" log -1 --format=%ct 2> /dev/null || echo 1)"
fi
export SOURCE_DATE_EPOCH

stage="$(mktemp -d "${TMPDIR:-/tmp}/omf-package.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$out"

# ---- shared ---------------------------------------------------------------------------------------------------------

# The pinned game data, as web/config.js declares it (the page checks the same two values).
config_check() {	# FILE: run config.js; it must ship with no relay, test mode off, and the pinned data
	node -e '
const vm = require("vm"), fs = require("fs");
const win = {};
vm.runInNewContext(fs.readFileSync(process.argv[1], "utf8"), { window: win }, { timeout: 2000 });
const c = win.OMF_CONFIG;
const fail = (m) => { console.error("web/config.js " + m); process.exit(1); };
if (!c) fail("defines no window.OMF_CONFIG");
if (c.relay !== "") fail("must ship with relay: \x27\x27 (no relay is ever built in); it sets " + JSON.stringify(c.relay));
if (c.testMode !== false) fail("must ship with testMode: false; it sets " + JSON.stringify(c.testMode));
const a = c.data && c.data.assets;
if (!a || a.url !== "openomf-assets.zip" || !/^[0-9a-f]{64}$/.test(a.sha256 || "") || !(a.size > 0)) fail("must declare data.assets (openomf-assets.zip, size, sha256)");
console.log(a.size + " " + a.sha256);
' "$1"
}
pin="$(config_check "$root/web/config.js")" || exit 1
pin_size="${pin% *}" pin_sha="${pin#* }"
grep -q "^ASSETS_SHA256=$pin_sha$" "$root/scripts/fetch-assets.sh" || die "web/config.js and scripts/fetch-assets.sh pin different game data"
assets_ok() {	# FILE: the pinned openomf-assets.zip?
	[ -f "$1" ] && [ ! -L "$1" ] && [ "$(wc -c < "$1")" = "$pin_size" ] && [ "$(sha256sum < "$1" | cut -d' ' -f1)" = "$pin_sha" ]
}

licence() {	# DEST FILE...: the first FILE that exists, copied to DEST (a missing licence stops the script)
	local dest="$1" f
	shift
	for f in "$@"; do
		if [ -f "$f" ]; then install -m 644 "$f" "$dest"; return 0; fi
	done
	die "no licence file for $(basename "$dest") (looked for: $*)"
}
vendored_licences() {	# DIR: what both packages compile in from this repository
	install -d -m 755 "$1"
	licence "$1/vnet.txt" "$root/ext/vnet/LICENSE"
	licence "$1/enet.txt" "$root/ext/enet/LICENSE"
	licence "$1/argtable3.txt" "$root/src/vendored/argtable/LICENSE.argtable3"
	licence "$1/zip.txt" "$root/src/vendored/zip/LICENSE.zip"
	licence "$1/fixedptc.txt" "$root/src/vendored/fixedptc/LICENSE.fixedptc"
	licence "$1/gamecontrollerdb.txt" "$root/resources/gamecontrollerdb/LICENSE.gamecontrollerdb"
}

finish_dir() {	# DIR TITLE MANIFEST-LINES...: MANIFEST.txt and SHA256SUMS, modes
	local d="$1" title="$2"
	shift 2
	[ -z "$(find "$d" -type l)" ] || die "a symlink in the package: $(find "$d" -type l | head -1)"
	{
		echo "$title, version $version"
		echo "source: commit $commit"
		for l in "$@"; do echo "$l"; done
		echo
		echo "files (bytes, path); SHA256SUMS has the checksums:"
		( cd "$d" && find . -type f ! -name MANIFEST.txt ! -name SHA256SUMS | LC_ALL=C sort | sed 's#^\./##' |
			while IFS= read -r f; do printf '%10d  %s\n' "$(wc -c < "$f")" "$f"; done )
	} > "$d/MANIFEST.txt"
	( cd "$d" && find . -type f ! -name SHA256SUMS | LC_ALL=C sort | sed 's#^\./##' | xargs -d '\n' sha256sum > SHA256SUMS )
	find "$d" -type d -exec chmod 755 {} +
	find "$d" -type f -exec chmod 644 {} +
}
tarball() {	# NAME [EXECUTABLE...]: $stage/NAME into $out/NAME.tar.gz (+ .sha256); prints its path
	local name="$1" f
	shift
	for f in "$@"; do chmod 755 "$stage/$name/$f"; done
	( cd "$stage" && find "$name" | LC_ALL=C sort | tar --no-recursion --owner=0 --group=0 --numeric-owner \
		--mtime="@$SOURCE_DATE_EPOCH" --format=gnu -cf - -T - ) | gzip -9n > "$out/$name.tar.gz.tmp"
	mv "$out/$name.tar.gz.tmp" "$out/$name.tar.gz"
	( cd "$out" && sha256sum "$name.tar.gz" > "$name.tar.gz.sha256" )
	echo "package-release.sh: $name.tar.gz: $(wc -l < "$stage/$name/SHA256SUMS") files, $(wc -c < "$out/$name.tar.gz") bytes" >&2
	results+=("$out/$name.tar.gz")
}
results=()

# ---- the site ---------------------------------------------------------------------------------------------------------

if [ "$want_site" = 1 ]; then
	[ -f "$site_build/openomf.wasm" ] && [ -f "$site_build/openomf.js" ] && [ -f "$site_build/openomf.data" ] ||
		die "$site_build/openomf.{js,wasm,data} not found: run scripts/build-wasm.sh"
	page_files="index.html page.css config.js data.js page.js ticker.js favicon.svg
		fonts/big-shoulders-display.woff2 fonts/chakra-petch-regular.woff2 fonts/chakra-petch-semibold.woff2
		fonts/chakra-petch-bold.woff2 fonts/OFL-BigShouldersDisplay.txt fonts/OFL-ChakraPetch.txt"
	not_page="fonts/README.md"	# in web/, never served
	page_files="$(echo $page_files)"
	# the same list as the build's
	cmake_list="$(sed -n '/set(OMF_PAGE_FILES/,/)/p' "$root/CMakeLists.txt" | sed 's/set(OMF_PAGE_FILES//;s/)//' | tr -s ' \n\t' '\n' | grep -v '^$' | LC_ALL=C sort | tr '\n' ' ')"
	[ "$cmake_list" = "$(echo $page_files | tr ' ' '\n' | LC_ALL=C sort | tr '\n' ' ')" ] ||
		die "the page files here and CMakeLists.txt's OMF_PAGE_FILES differ: change both"
	# web/ holds those files and nothing else (a stray file would otherwise be put on a public site)
	while IFS= read -r f; do
		rel="${f#"$root"/web/}"
		case " $page_files $not_page " in *" $rel "*) ;; *) die "web/$rel is not a page file (the list is in this script): refusing to pack it" ;; esac
		[ -f "$f" ] && [ ! -L "$f" ] || die "web/$rel is a symlink or not a plain file"
	done < <(find "$root/web" -mindepth 1 \( -type f -o -type l \) | LC_ALL=C sort)
	[ -z "$(find "$root/web" -mindepth 1 -type d ! -name fonts)" ] || die "web/ has a directory other than fonts/"

	name="openomf-browser-site-$version"
	site="$stage/$name"
	mkdir -p "$site/fonts"
	for f in $page_files; do
		[ -f "$root/web/$f" ] || die "web/$f is missing"
		install -m 644 "$root/web/$f" "$site/$f"
		cmp -s "$root/web/$f" "$site_build/$f" || die "$site_build/$f differs from web/$f (or is missing): run scripts/build-wasm.sh again"
	done
	config_check "$site/config.js" > /dev/null || exit 1
	# the build's folder holds the page, the game and the data, nothing else
	while IFS= read -r f; do
		rel="${f#"$site_build"/}"
		case " $page_files openomf.js openomf.wasm openomf.data openomf-assets.zip " in
			*" $rel "*) ;;
			*) die "$site_build/$rel is not part of the site (a file left there by hand?): remove it or rebuild" ;;
		esac
	done < <(find "$site_build" -mindepth 1 ! -type d | LC_ALL=C sort)
	for f in openomf.js openomf.wasm openomf.data; do not_stale "$site_build/$f" scripts/build-wasm.sh; done
	install -m 644 "$site_build/openomf.js" "$site_build/openomf.wasm" "$site_build/openomf.data" "$site/"
	assets_ok "$site_build/openomf-assets.zip" || die "$site_build/openomf-assets.zip is not the pinned game data: run scripts/fetch-assets.sh"
	install -m 644 "$site_build/openomf-assets.zip" "$site/"

	install -m 644 "$root/LICENSE" "$site/LICENSE"
	vendored_licences "$site/licenses"
	# compiled into openomf.wasm from build-deps (scripts/fetch-deps.sh, setup-emsdk.sh)
	# emsdk and SDL 2 may live elsewhere (EMSDK_DIR, SDL2_DIR of setup-emsdk.sh): env.sh says where
	local_emsdk="$deps/emsdk"; local_sdl2="$deps/SDL2"
	if [ -f "$deps/env.sh" ]; then
		local_emsdk="$(set +u; . "$deps/env.sh" > /dev/null 2>&1; echo "${EMSDK:-$deps/emsdk}")"
		local_sdl2="$(set +u; . "$deps/env.sh" > /dev/null 2>&1; p="${EMCC_LOCAL_PORTS:-}"; p="${p#*sdl2=}"; echo "${p%%,*}")"
		[ -n "$local_sdl2" ] || local_sdl2="$deps/SDL2"
	fi
	licence "$site/licenses/SDL2.txt" "$local_sdl2/LICENSE.txt"
	licence "$site/licenses/SDL2_mixer.txt" "$deps/src/SDL2_mixer/LICENSE.txt"
	licence "$site/licenses/libxmp.txt" "$deps/src/libxmp/docs/COPYING"
	licence "$site/licenses/libpng.txt" "$deps/src/libpng/LICENSE"
	licence "$site/licenses/zlib.txt" "$deps/src/zlib/LICENSE"
	licence "$site/licenses/libconfuse.txt" "$deps/src/libconfuse/LICENSE"
	licence "$site/licenses/emscripten.txt" "$local_emsdk/upstream/emscripten/LICENSE"
	licence "$site/licenses/musl.txt" "$local_emsdk/upstream/emscripten/system/lib/libc/musl/COPYRIGHT"

	finish_dir "$site" "OpenOMF, browser port: static site" \
		"built by: scripts/build-wasm.sh (Emscripten, CMake)" \
		"game data: openomf-assets.zip, One Must Fall 2097 (freeware), unmodified: $pin_size bytes, SHA-256 $pin_sha" \
		"config.js: template with relay '' and testMode false; doc/browser-port/deploy.md says what to set" \
		"licences: LICENSE (OpenOMF, MIT), licenses/ (the libraries compiled in), fonts/OFL-*.txt (the fonts)"
	tarball "$name"
fi

# ---- the native game ------------------------------------------------------------------------------------------------

if [ "$want_native" = 1 ]; then
	cache="$native_build/CMakeCache.txt"
	[ -x "$native_build/openomf" ] && [ -f "$cache" ] || die "$native_build/openomf not found: run scripts/build-native.sh --release"
	grep -q '^CMAKE_TOOLCHAIN_FILE:.*Emscripten' "$cache" && die "$native_build is a browser build"
	grep -q '^CMAKE_BUILD_TYPE:STRING=Release$' "$cache" || die "$native_build is not a Release build (scripts/build-native.sh --release)"
	grep -q '^USE_VNET:BOOL=ON$' "$cache" || die "$native_build is built without USE_VNET: it could not join rooms"
	[ "$(grep '^CMAKE_HOME_DIRECTORY:' "$cache" | cut -d= -f2)" = "$root" ] || die "$native_build was configured from another source tree"
	case "$(od -An -tx1 -j18 -N2 "$native_build/openomf" | tr -d ' \n')" in
		3e00) arch=x86_64 ;;
		b700) arch=aarch64 ;;
		*) die "$native_build/openomf: not an x86_64 or aarch64 executable" ;;
	esac
	[ "$(head -c 4 "$native_build/openomf" | od -An -tx1 | tr -d ' \n')" = 7f454c46 ] || die "$native_build/openomf is not a Linux (ELF) executable"
	not_stale "$native_build/openomf" "scripts/build-native.sh --release"

	assets="$deps/assets/openomf-assets.zip"
	assets_ok "$assets" || assets="$site_build/openomf-assets.zip"
	assets_ok "$assets" || die "the pinned openomf-assets.zip is not in $deps/assets or $site_build: run scripts/fetch-assets.sh"

	name="openomf-browser-linux-$arch-$version"
	nat="$stage/$name"
	install -d -m 755 "$nat/resources" "$nat/shaders"
	install -m 755 "$native_build/openomf" "$nat/openomf"
	for f in openomf.bk gamecontrollerdb.txt ENGLISH.DAT2 GERMAN.DAT2 DANISH.LNG DANISH.LNG2; do
		[ -f "$native_build/resources/$f" ] || die "$native_build/resources/$f is missing (the build makes it)"
		install -m 644 "$native_build/resources/$f" "$nat/resources/$f"
	done
	cp -r "$root/shaders/." "$nat/shaders/"
	# the game data: OMF2097/* of the pinned archive, unmodified
	mkdir -p "$stage/unzip"
	unzip -q "$assets" 'OMF2097/*' -d "$stage/unzip"
	while IFS= read -r f; do
		b="$(basename "$f")"
		[ -e "$nat/resources/$b" ] && die "the game data's $b would replace a file of the build"
		install -m 644 "$f" "$nat/resources/$b"
	done < <(find "$stage/unzip/OMF2097" -type f | LC_ALL=C sort)
	[ "$(find "$stage/unzip/OMF2097" -type f | wc -l)" -ge 50 ] || die "the game data archive holds fewer files than expected"
	install -m 644 "$root/LICENSE" "$nat/LICENSE"
	vendored_licences "$nat/licenses"

	# the system libraries it needs (dynamically linked), for the manifest and README
	needed() { if command -v readelf > /dev/null; then LC_ALL=C readelf -d "$1"; else LC_ALL=C objdump -p "$1"; fi |
		sed -n 's/.*NEEDED.*[[ ]\(lib[^] ]*\).*/\1/p'; }
	libs="$(needed "$native_build/openomf" | grep -Ev '^lib(c|m|dl|pthread|rt|gcc_s)\.so' | LC_ALL=C sort | tr '\n' ' ' | sed 's/ $//' || true)"
	[ -n "$libs" ] || die "could not list the libraries $native_build/openomf needs (readelf or objdump, binutils)"
	cat > "$nat/README.txt" <<EOF
OpenOMF with vnet: the native game of the OpenOMF browser port (commit $commit)

This is OpenOMF built with ENet over vnet: it plays by IP and in the lobby as OpenOMF does,
and it also joins the rooms of browser players on a vnet relay. The game data of
One Must Fall 2097 (freeware) is included in resources/.

Run it from this directory (it finds resources/ and shaders/ beside itself):

    ./openomf

Settings, saves and recordings go to ~/.local/share/OpenOMF/ (as any OpenOMF; XDG_CONFIG_HOME and
XDG_STATE_HOME, when set, are used instead).

Join a room on the relay of a site (the site's operator gives you the relay's host:port,
the host of the game gives you the room code):

    ./openomf --relay RELAYHOST:7777 --connect room:CODE

Host a room (the room code is shown in the game; give it to your opponent):

    ./openomf --relay RELAYHOST:7777 --listen

Or set net_relay_udp=RELAYHOST:7777 in ~/.local/share/OpenOMF/openomf.conf once, then use
NETWORK PLAY > HOST A ROOM and CONNECT TO SERVER (type the code) in the game.
Both sides should run the same version: a browser page and this game play each other
reliably only when built from the same commit (MANIFEST.txt says which).

It needs these system libraries (MANIFEST.txt's "needs:" line has the exact list) (Arch: sdl2 sdl2_mixer libxmp libepoxy libpng libconfuse
opusfile; Debian/Ubuntu: libsdl2-2.0-0 libsdl2-mixer-2.0-0 libxmp4 libepoxy0 libpng16-16
libconfuse2 libopusfile0):

    $libs

Licences: LICENSE (OpenOMF, MIT) and licenses/ (vnet, ENet and the code compiled in).
More: doc/browser-port/ in the source repository.
EOF
	finish_dir "$nat" "OpenOMF with vnet, native Linux $arch" \
		"built by: scripts/build-native.sh --release (CMake, USE_VNET=ON)" \
		"game data: OMF2097/* of openomf-assets.zip, One Must Fall 2097 (freeware), unmodified: $pin_size bytes, SHA-256 $pin_sha" \
		"needs: $libs" \
		"licences: LICENSE (OpenOMF, MIT), licenses/ (vnet, ENet and the code compiled in)"
	tarball "$name" openomf
fi

printf '%s\n' "${results[@]}"
