#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Native snapshots for the browser renderer comparison (tests/web/render.js, doc/browser-port/PLAN.md C3): runs a
# native build under Xvfb with Mesa's software renderer (llvmpipe), in a 640x480 window, and saves the frames given with
# --snapshot as OUT_DIR/snapshot_<frame>.png.
#
#   tests/render/native-snapshots.sh NATIVE_BUILD OUT_DIR SCALING_MODE [game arguments ...]
#
#   NATIVE_BUILD   a native build directory (its openomf, resources/ and shaders/)
#   OUT_DIR        made afresh; the run's config, state and log are kept in it. It must not exist yet, or be one this
#                  script made before (it holds .native-snapshots), so that a wrong path is never deleted
#   SCALING_MODE   0 none, 1 bilinear, 2 CRT
#   ASSETS_ZIP     the game data (default: build-web/site/openomf-assets.zip, which scripts/build-wasm.sh puts there)
#   TIMEOUT        seconds the game may run (default 150)
#
# Needs xvfb-run and unzip.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [ $# -lt 3 ]; then sed -n '4,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//' >&2; exit 2; fi
build="$(cd "$1" && pwd)"; out="$2"; scaling="$3"; shift 3
zip="${ASSETS_ZIP:-$root/build-web/site/openomf-assets.zip}"
for f in "$build/openomf" "$build/resources" "$build/shaders" "$zip"; do
	[ -e "$f" ] || { echo "native-snapshots.sh: $f not found" >&2; exit 1; }
done

if [ -z "$out" ]; then echo "native-snapshots.sh: OUT_DIR is empty" >&2; exit 2; fi
if [ -e "$out" ]; then
	[ -f "$out/.native-snapshots" ] || { echo "native-snapshots.sh: $out exists and was not made by this script" >&2; exit 2; }
	rm -rf "$out"
fi
mkdir -p "$out/res/resources" "$out/config" "$out/state"
touch "$out/.native-snapshots"
# the resources the build packages (openomf.bk, languages, gamecontrollerdb.txt), the game data, the build's shaders
cp -r "$build/resources/." "$out/res/resources/"
unzip -q -j -o "$zip" 'OMF2097/*' -d "$out/res/resources"
ln -s "$build/shaders" "$out/res/shaders"
printf '%s\n' screen_w=640 screen_h=480 fs_mode=0 vsync=false aspect=0 fb_scale=1 "scaling_mode=$scaling" \
	> "$out/config/openomf.conf"

status=0
OPENOMF_RESOURCE_PATH="$out/res" OPENOMF_CONFIG_PATH="$out/config" OPENOMF_STATE_PATH="$out/state" \
	SDL_AUDIODRIVER=dummy LIBGL_ALWAYS_SOFTWARE=1 \
	xvfb-run -a -s "-screen 0 1024x768x24" timeout "${TIMEOUT:-150}" "$build/openomf" "$@" > "$out/run.log" 2>&1 || status=$?
if [ "$status" != 0 ]; then
	echo "native-snapshots.sh: openomf exited with status $status (log: $out/run.log)" >&2
	exit 1
fi
mv "$out"/state/snapshot_*.png "$out/" 2>/dev/null || true
ls "$out"/snapshot_*.png > /dev/null 2>&1 || { echo "native-snapshots.sh: no snapshots (log: $out/run.log)" >&2; exit 1; }
