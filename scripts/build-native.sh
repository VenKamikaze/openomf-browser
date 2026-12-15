#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Builds the native (desktop) game with CMake, with ENet over vnet (USE_VNET=ON: direct IP play, the lobby and relay
# rooms, so native players join browser players' rooms; doc/browser-port/PLAN.md, D2):
#
#   scripts/build-native.sh              # build/: Debug, with the unit tests and the tools (what the tests use)
#   scripts/build-native.sh --release    # build-release/: Release, no tests or tools (what scripts/package-release.sh packs)
#   scripts/build-native.sh --no-vnet    # build-novnet/: Debug, USE_VNET=OFF, upstream's own ENet (the system's)
#   scripts/build-native.sh [...] -DNAME=VALUE ...   # more CMake configure arguments
#
# Environment:
#   BUILD_DIR   another build directory
#   JOBS        parallel jobs (default: the number of CPUs)
#   CC          the C compiler, as CMake reads it (only when a build directory is first configured)
#
# Needs a C compiler, CMake 3.16 or later, and the libraries of BUILD.md (Arch: sdl2 sdl2_mixer libxmp libepoxy libpng
# libconfuse opusfile, cunit for the tests, enet for --no-vnet, optionally miniupnpc and libnatpmp; Ubuntu: the -dev packages of doc/browser-port/building.md),
# and the submodules (git submodule update --init) for USE_VNET. A second run only rebuilds what changed. The game
# is BUILD_DIR/openomf; it finds resources/ and shaders/ in the build directory, the game data with
# OPENOMF_RESOURCE_PATH (doc/browser-port/building.md, "Running the native game").
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)}"
kind=test
extra=()
while [ $# -gt 0 ]; do
	case "$1" in
		--release) kind=release ;;
		--no-vnet) kind=novnet ;;
		-D*) extra+=("$1") ;;
		-h|--help) sed -n '4,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
		*) echo "build-native.sh: unknown option $1 (see --help)" >&2; exit 2 ;;
	esac
	shift
done

case "$kind" in
	test)    dir="$root/build";         args=(-DCMAKE_BUILD_TYPE=Debug -DUSE_VNET=ON -DUSE_TESTS=ON -DUSE_TOOLS=ON) ;;
	release) dir="$root/build-release"; args=(-DCMAKE_BUILD_TYPE=Release -DUSE_VNET=ON -DUSE_TESTS=OFF -DUSE_TOOLS=OFF) ;;
	novnet)  dir="$root/build-novnet";  args=(-DCMAKE_BUILD_TYPE=Debug -DUSE_VNET=OFF -DUSE_TESTS=ON -DUSE_TOOLS=ON) ;;
esac
dir="${BUILD_DIR:-$dir}"
# UPnP and NAT-PMP port mapping (direct IP hosting behind a router; rooms need neither): on when the library is
# installed (Arch: miniupnpc, libnatpmp), as upstream's default, off otherwise instead of failing the configure.
have() { for d in /usr/include /usr/local/include; do [ -f "$d/$1" ] && return 0; done; return 1; }
# UPnP and NAT-PMP (port mapping for direct-IP hosting) where their headers are installed; never in the release
# build, so the package needs the same libraries on every machine it is built on (rooms need neither)
if [ "$kind" != release ] && have miniupnpc/miniupnpc.h; then args+=(-DUSE_MINIUPNPC=ON); else args+=(-DUSE_MINIUPNPC=OFF); fi
if [ "$kind" != release ] && have natpmp.h; then args+=(-DUSE_NATPMP=ON); else args+=(-DUSE_NATPMP=OFF); fi

command -v cmake > /dev/null || { echo "build-native.sh: cmake not found" >&2; exit 2; }
if [ "$kind" != novnet ] && { [ ! -f "$root/ext/enet/include/enet/enet.h" ] || [ ! -f "$root/ext/vnet/CMakeLists.txt" ]; }; then
	echo "build-native.sh: the ext/enet and ext/vnet submodules are missing: git submodule update --init" >&2
	exit 2
fi
# A directory configured by Emscripten is not a native one.
if grep -q '^CMAKE_TOOLCHAIN_FILE:.*Emscripten' "$dir/CMakeCache.txt" 2> /dev/null; then
	echo "build-native.sh: $dir is a browser build directory; give another BUILD_DIR" >&2
	exit 2
fi

echo "build-native.sh: $kind build in $dir"
cmake -S "$root" -B "$dir" "${args[@]}" "${extra[@]}"
cmake --build "$dir" -j "$JOBS"
echo "build-native.sh: $dir/openomf"
