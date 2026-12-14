#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Installs the pinned toolchain for the browser (Emscripten) build:
#
#  - emsdk (git, pinned revision) with Emscripten 7.0.5,
#  - SDL 2 sources (git, pinned tag), used as Emscripten's sdl2 port,
#  - CMake >= 3.31 (from PyPI into a venv, only if the system one is older).
#
# Afterwards it writes $DEPS_DIR/env.sh, which scripts/fetch-deps.sh and
# scripts/build-wasm.sh source. Host tools it does not install: git,
# python3 (with venv), flex (libconfuse's lexer, see fetch-deps.sh) and
# node comes with emsdk.
#
#   scripts/setup-emsdk.sh
#   EMSDK_DIR=/opt/emsdk SDL2_DIR=/src/SDL2 scripts/setup-emsdk.sh
#
# Environment:
#   DEPS_DIR   where everything goes (default: <repo>/build-deps)
#   EMSDK_DIR  emsdk checkout (default: $DEPS_DIR/emsdk); an existing
#              emsdk with the pinned version active is reused as is, one
#              without it is refused unless this script created it
#   SDL2_DIR   SDL 2 checkout (default: $DEPS_DIR/SDL2); an existing
#              checkout of the pinned tag is reused as is
#
# Only git, PyPI and storage.googleapis.com (Emscripten's binaries) are
# contacted, never GitHub archive downloads. Running the script a second
# time does nothing but check.
#
# Adapted from yquake2-browser scripts/setup-emsdk.sh (itself from vnet's
# scripts/setup-emsdk.sh): SDL 2 instead of SDL 3, Emscripten 7.0.5.
set -euo pipefail

case "${1:-}" in
	-h|--help) sed -n '4,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
	"") ;;
	*) echo "setup-emsdk.sh: unknown option $1 (see --help)" >&2; exit 2 ;;
esac

EMSDK_COMMIT="5ae2b4675db7bf3f066f9b2c74f6e45837e2c0dd"  # emscripten-core/emsdk, 2026-12-10
EMSDK_VERSION="7.0.5"
SDL2_TAG="release-2.32.10"  # must match Emscripten's tools/ports/sdl2.py
CMAKE_MIN="3.31"
CMAKE_PIP_VERSION="3.31.10"

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPS_DIR="${DEPS_DIR:-$root/build-deps}"
EMSDK_DIR="${EMSDK_DIR:-$DEPS_DIR/emsdk}"
SDL2_DIR="${SDL2_DIR:-$DEPS_DIR/SDL2}"

mkdir -p "$DEPS_DIR"
DEPS_DIR="$(cd "$DEPS_DIR" && pwd)"

log()
{
	echo "setup-emsdk.sh: $*"
}

# --- emsdk ---------------------------------------------------------------

emsdk_installed()
{
	[ -f "$EMSDK_DIR/emsdk_env.sh" ] &&
	[ -f "$EMSDK_DIR/.emscripten" ] &&
	[ -x "$EMSDK_DIR/upstream/emscripten/emcc" ] &&
	grep -q "\"$EMSDK_VERSION\"" "$EMSDK_DIR/upstream/emscripten/emscripten-version.txt" 2>/dev/null
}

# An emsdk this script did not create (no marker file; an empty directory
# is fine) is only used if it already has the pinned version active; it is
# never modified.
emsdk_marker="$EMSDK_DIR/.git/openomf-setup-managed"

if emsdk_installed; then
	log "emsdk $EMSDK_VERSION found in $EMSDK_DIR"
elif [ -n "$(ls -A "$EMSDK_DIR" 2>/dev/null)" ] && [ ! -f "$emsdk_marker" ]; then
	log "$EMSDK_DIR exists but has no active Emscripten $EMSDK_VERSION, and it was not"
	log "created by this script, so it is left alone. Either run there:"
	log "  ./emsdk install $EMSDK_VERSION && ./emsdk activate $EMSDK_VERSION"
	log "or set EMSDK_DIR to a new directory."
	exit 1
else
	log "installing emsdk $EMSDK_VERSION into $EMSDK_DIR"
	if [ ! -d "$EMSDK_DIR/.git" ]; then
		git init -q "$EMSDK_DIR"
		touch "$emsdk_marker"
		git -C "$EMSDK_DIR" remote add origin https://github.com/emscripten-core/emsdk.git
	fi
	if [ "$(git -C "$EMSDK_DIR" rev-parse -q --verify HEAD 2>/dev/null || true)" != "$EMSDK_COMMIT" ]; then
		git -C "$EMSDK_DIR" fetch -q --depth 1 origin "$EMSDK_COMMIT"
		git -C "$EMSDK_DIR" checkout -q --force "$EMSDK_COMMIT"
	fi
	(cd "$EMSDK_DIR" && ./emsdk install "$EMSDK_VERSION" && ./emsdk activate "$EMSDK_VERSION")
	emsdk_installed || { log "emsdk installation failed"; exit 1; }
fi

# --- SDL 2 ---------------------------------------------------------------

sdl2_checked_out()
{
	[ -f "$SDL2_DIR/include/SDL.h" ] &&
	[ "$(git -C "$SDL2_DIR" describe --tags --exact-match 2>/dev/null || true)" = "$SDL2_TAG" ]
}

if sdl2_checked_out; then
	log "SDL $SDL2_TAG found in $SDL2_DIR"
else
	if [ -e "$SDL2_DIR" ]; then
		log "$SDL2_DIR exists but is not an SDL checkout of $SDL2_TAG; remove it or set SDL2_DIR"
		exit 1
	fi
	log "cloning SDL $SDL2_TAG into $SDL2_DIR"
	git -c advice.detachedHead=false clone -q --depth 1 --branch "$SDL2_TAG" \
		https://github.com/libsdl-org/SDL.git "$SDL2_DIR"
	sdl2_new=1
fi

# --- CMake ---------------------------------------------------------------

cmake_ok()
{
	local v
	v="$("$1" --version 2>/dev/null | head -n 1 | sed -n 's/^cmake version \([0-9][0-9.]*\).*/\1/p')"
	[ -n "$v" ] && [ "$(printf '%s\n%s\n' "$CMAKE_MIN" "$v" | sort -V | head -n 1)" = "$CMAKE_MIN" ]
}

CMAKE_BIN_DIR=""
if command -v cmake >/dev/null && cmake_ok "$(command -v cmake)"; then
	log "system cmake is recent enough"
elif cmake_ok "$DEPS_DIR/cmake-venv/bin/cmake"; then
	log "cmake found in $DEPS_DIR/cmake-venv"
	CMAKE_BIN_DIR="$DEPS_DIR/cmake-venv/bin"
else
	log "installing cmake $CMAKE_PIP_VERSION from PyPI into $DEPS_DIR/cmake-venv"
	python3 -m venv "$DEPS_DIR/cmake-venv"
	"$DEPS_DIR/cmake-venv/bin/pip" install -q --disable-pip-version-check "cmake==$CMAKE_PIP_VERSION"
	CMAKE_BIN_DIR="$DEPS_DIR/cmake-venv/bin"
	cmake_ok "$CMAKE_BIN_DIR/cmake" || { log "cmake installation failed"; exit 1; }
fi

# --- env.sh --------------------------------------------------------------

env_file="$DEPS_DIR/env.sh"
env_new="$(
	echo "# Generated by scripts/setup-emsdk.sh. Source it before building."
	echo "source \"$EMSDK_DIR/emsdk_env.sh\" >/dev/null 2>&1"
	echo "export EMCC_LOCAL_PORTS=\"sdl2=$SDL2_DIR\""
	if [ -n "$CMAKE_BIN_DIR" ]; then
		echo "export PATH=\"$CMAKE_BIN_DIR:\$PATH\""
	fi
)"

if [ -f "$env_file" ] && [ "$(cat "$env_file")" = "$env_new" ]; then
	log "$env_file is up to date"
else
	printf '%s\n' "$env_new" > "$env_file"
	log "wrote $env_file"
	sdl2_new=1
fi

# Emscripten copies a local port into its cache once and then keeps that
# copy (7.0.5's early-out compares the dates the wrong way round, so a newer
# checkout is never picked up), so a new SDL 2 checkout needs the old copy
# and the library built from it cleared. Only the sdl2 port is touched.
if [ "${sdl2_new:-0}" = 1 ]; then
	if [ -f "$emsdk_marker" ]; then
		log "clearing Emscripten's cached sdl2 port for the new SDL 2 checkout"
		# shellcheck source=/dev/null
		(source "$env_file" &&
			rm -rf "$(em-config CACHE)/ports/sdl2" &&
			embuilder clear sdl2 >/dev/null 2>&1)
	else
		log "note: if this emsdk built the sdl2 port from another SDL 2 checkout before, run there:"
		log "  rm -rf \"\$(em-config CACHE)/ports/sdl2\" && embuilder clear sdl2"
	fi
fi

if ! command -v flex >/dev/null; then
	log "note: flex is not installed; scripts/fetch-deps.sh needs it for libconfuse"
fi

log "done; next: scripts/fetch-deps.sh, then scripts/build-wasm.sh"
