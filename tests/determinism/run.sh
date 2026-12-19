#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Do the browser build and the native build play the game the same way?
# (doc/browser-port/PLAN.md, D12 and C5.)
#
# Plays every rectests/*.REC with a native Debug build and with the headless
# wasm build under node (OMF_WASM_HEADLESS: the same C code, compiled by
# Emscripten, with the null renderer and audio), one REC per run, each from a
# fresh config and the same random seed, and compares for each REC:
#   - the exit status and whether a REC assertion failed (what
#     run_rectests.sh checks: SHOULDFAIL.REC must fail, the others pass);
#   - the arena's state hash every 10 ticks and the REC controller's other
#     trace lines (--log-trace rec): positions, velocities, health,
#     endurance, states, moves, animations and the random seed of both
#     robots.
#
#   tests/determinism/run.sh            # builds build-headless/ if needed
#
# Environment:
#   NATIVE_BUILD    a native Debug build directory (openomf, resources/;
#                   default build/). Debug: the null renderer is Debug only.
#   HEADLESS_BUILD  the headless wasm build (default build-headless/; brought
#                   up to date with scripts/build-wasm.sh at every run)
#   ASSETS_ZIP      the game data (default build-web/site/openomf-assets.zip,
#                   scripts/fetch-assets.sh)
#   JOBS            runs at once (default: the number of CPUs)
#   KEEP=1          keep the work directory (the traces of every run)
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NATIVE_BUILD="$(cd "${NATIVE_BUILD:-$root/build}" && pwd)"
HEADLESS_BUILD="${HEADLESS_BUILD:-$root/build-headless}"
ASSETS_ZIP="${ASSETS_ZIP:-$root/build-web/site/openomf-assets.zip}"
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)}"

case "${1:-}" in
	-h|--help) sed -n '4,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
esac

die() { echo "determinism: $*" >&2; exit 2; }
[ -x "$NATIVE_BUILD/openomf" ] || die "no $NATIVE_BUILD/openomf (NATIVE_BUILD: a native Debug build)"
grep -q '^CMAKE_BUILD_TYPE:STRING=Debug' "$NATIVE_BUILD/CMakeCache.txt" 2>/dev/null ||
	die "$NATIVE_BUILD is not a Debug build (the null renderer and audio are Debug only)"
[ -f "$ASSETS_ZIP" ] || die "no $ASSETS_ZIP (scripts/fetch-assets.sh)"
command -v node > /dev/null || die "node is needed"
# Always brought up to date (incremental), so a stale wasm is never compared.
echo "determinism: building the headless wasm in $HEADLESS_BUILD"
buildlog="$(mktemp "${TMPDIR:-/tmp}/omf-determinism-build.XXXXXX")"
if ! BUILD_DIR="$HEADLESS_BUILD" BUILD_TYPE=Debug "$root/scripts/build-wasm.sh" \
	-DOMF_WASM_HEADLESS=ON -DOMF_VIDEO_RENDERERS=null -DOMF_AUDIO_BACKENDS=null > "$buildlog" 2>&1; then
	tail -n 30 "$buildlog" >&2
	die "the headless build failed (log: $buildlog)"
fi
rm -f "$buildlog"
HEADLESS_BUILD="$(cd "$HEADLESS_BUILD" && pwd)"

work="$(mktemp -d "${TMPDIR:-/tmp}/omf-determinism.XXXXXX")"
if [ -z "${KEEP:-}" ]; then trap 'rm -rf "$work"' EXIT; else echo "determinism: keeping $work"; fi

# The resources both builds read: the engine's own (openomf.bk, the language
# files) and the game data.
mkdir -p "$work/res/resources"
cp -r "$NATIVE_BUILD/resources/." "$work/res/resources/"
unzip -q -j -o "$ASSETS_ZIP" 'OMF2097/*' -d "$work/res/resources"

# play WHICH REC: one run; writes $work/WHICH/NAME.{out,status}
play() {
	local which="$1" rec="$2" name dir status
	name="$(basename "$rec" .REC)"
	dir="$work/$which/$name"
	mkdir -p "$dir"
	local cmd=("$NATIVE_BUILD/openomf")
	[ "$which" = wasm ] && cmd=(node "$HEADLESS_BUILD/openomf.js")
	set +e
	( cd "$dir" && OPENOMF_RESOURCE_PATH="$work/res" OPENOMF_CONFIG_PATH="$dir/" OPENOMF_STATE_PATH="$dir/" \
		timeout 300 "${cmd[@]}" --force-audio-backend=NULL --force-renderer=NULL --log-level=WARN \
		--log-trace rec --seed 1 --warp --play "$rec" ) > "$dir/log" 2>&1
	status=$?
	set -e
	echo "$status" > "$work/$which/$name.status"
	# The comparable lines: the trace and the verdicts, without the clock and
	# the colours, up to the end of the REC (its controllers close, or its
	# match ends: "REC finished"); the game then runs on until it quits, for as
	# long as the wall clock decides, and an idle tick more or less there once
	# showed as a difference.
	sed 's/\x1b\[[0-9;]*m//g' "$dir/log" |
		grep -E '\[rec\]|RECTEST|REC Assertion' |
		sed -E 's/^[0-9]{2}:[0-9]{2}:[0-9]{2} +//' |
		sed -E '/closing controller|REC finished/q' > "$work/$which/$name.out" || true
}
export -f play
export work NATIVE_BUILD HEADLESS_BUILD

recs=("$root"/rectests/*.REC)
echo "determinism: ${#recs[@]} RECs, native ($NATIVE_BUILD) and wasm under node ($HEADLESS_BUILD), $JOBS at once"
start=$SECONDS
for which in native wasm; do
	printf '%s\n' "${recs[@]}" | xargs -P "$JOBS" -I{} bash -c 'play "$0" "$1"' "$which" {}
done

equal=0; differ=0; expect_bad=0
for rec in "${recs[@]}"; do
	name="$(basename "$rec" .REC)"
	ns="$(cat "$work/native/$name.status")"; ws="$(cat "$work/wasm/$name.status")"
	hashes="$(grep -c 'state hash' "$work/native/$name.out" || true)"
	verdict=ok
	if [ "$name" = SHOULDFAIL ]; then
		[ "$ns" != 0 ] || verdict="native passed SHOULDFAIL"
	else
		[ "$ns" = 0 ] || verdict="native failed (status $ns)"
	fi
	if [ "$verdict" != ok ]; then
		expect_bad=$((expect_bad + 1))
		echo "  BAD   $name: $verdict"
	fi
	if [ "$ns" = "$ws" ] && [ "$hashes" -gt 0 ] && cmp -s "$work/native/$name.out" "$work/wasm/$name.out"; then
		equal=$((equal + 1))
	else
		differ=$((differ + 1))
		echo "  DIFF  $name: status native $ns, wasm $ws; $hashes state hashes natively; first difference:"
		diff "$work/native/$name.out" "$work/wasm/$name.out" | head -n 6 | sed 's/^/          /' || true
	fi
done
echo "determinism: $equal of ${#recs[@]} equal, $differ different ($((SECONDS - start)) s)"
[ "$expect_bad" -eq 0 ] || echo "determinism: $expect_bad REC(s) did not give the expected verdict natively"
[ "$differ" -eq 0 ] && [ "$expect_bad" -eq 0 ]
