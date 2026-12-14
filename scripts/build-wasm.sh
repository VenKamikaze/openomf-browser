#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Builds the browser version of OpenOMF into build-web/:
#
#   openomf.{html,js,wasm}   the game (with Emscripten's default page until
#                            the port's own page comes, PLAN.md C2)
#   openomf.data             packaged files: resources/ (openomf.bk,
#                            gamecontrollerdb.txt, the language files) at
#                            /omf/resources and shaders/ at /omf/shaders
#
#   scripts/build-wasm.sh [extra CMake configure arguments]
#   scripts/build-wasm.sh clean        # remove the build directory
#
# Run scripts/setup-emsdk.sh once before; this script runs
# scripts/fetch-deps.sh, which only checks once the libraries are built.
# Environment:
#   DEPS_DIR    as for setup-emsdk.sh (default: <repo>/build-deps)
#   BUILD_DIR   build directory (default: <repo>/build-web)
#   BUILD_TYPE  CMake build type (default: Release)
#   JOBS        parallel jobs (default: the number of CPUs)
#
# Adapted from yquake2-browser scripts/build-wasm.sh.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPS_DIR="${DEPS_DIR:-$root/build-deps}"
BUILD_DIR="${BUILD_DIR:-$root/build-web}"
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)}"

case "${1:-}" in
	-h|--help) sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
	clean) rm -rf "$BUILD_DIR"; echo "build-wasm.sh: removed $BUILD_DIR"; exit 0 ;;
esac

if [ ! -f "$DEPS_DIR/env.sh" ]; then
	echo "build-wasm.sh: $DEPS_DIR/env.sh not found, run scripts/setup-emsdk.sh first" >&2
	exit 1
fi
if [ ! -f "$root/ext/enet/include/enet/enet.h" ] || [ ! -f "$root/ext/vnet/CMakeLists.txt" ]; then
	echo "build-wasm.sh: the ext/enet and ext/vnet submodules are missing: git submodule update --init" >&2
	exit 1
fi

DEPS_DIR="$DEPS_DIR" JOBS="$JOBS" "$root/scripts/fetch-deps.sh"

# shellcheck source=/dev/null
source "$DEPS_DIR/env.sh"

emcmake cmake -S "$root" -B "$BUILD_DIR" \
	-DCMAKE_BUILD_TYPE="${BUILD_TYPE:-Release}" \
	-DOMF_WASM_PREFIX="$DEPS_DIR/wasm-prefix" \
	-DOMF_VIDEO_RENDERERS=opengl3 \
	-DOMF_AUDIO_BACKENDS=sdl \
	-DUSE_VNET=ON \
	-DUSE_LIBPNG=ON \
	-DUSE_CONFUSE=ON \
	-DUSE_MINIUPNPC=OFF \
	-DUSE_NATPMP=OFF \
	-DUSE_OPUSFILE=OFF \
	-DUSE_TOOLS=OFF \
	-DUSE_TESTS=OFF \
	-DENABLE_MODMANAGER=OFF \
	"$@"
cmake --build "$BUILD_DIR" -j "$JOBS"

echo "build-wasm.sh: built $BUILD_DIR/openomf.{html,js,wasm,data}"
