#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# One-shot runner for every test of the browser port: the native unit tests (with and without vnet), the rectests,
# the determinism check between the browser and native builds, the native network fights, the browser suites in
# tests/web and the deployment test tests/deploy (once per web server). Prints one line per step and a summary; exits
# 0 only if every step that ran passed, 1 if any failed, 2 for a bad command line or set-up, 77 if every step was
# skipped (nothing ran). Each step's output goes
# to build/test-all/NAME.log (the end of a failed step's log is printed).
#
#   scripts/test-all.sh                   # build what is needed, then everything (about 25 minutes on 4 cores, once built)
#   scripts/test-all.sh --skip-slow       # leave out the network fights (net-room, net-ip, web-netplay: about 10 minutes)
#   scripts/test-all.sh --skip-browser    # no Chromium: leaves out web-* and deploy-* (the native steps and determinism run)
#   scripts/test-all.sh --no-build        # use the existing builds (otherwise the build scripts run first; they are
#                                         # incremental, and need the toolchains: building.md, setup-emsdk.sh)
#   scripts/test-all.sh --only REGEX      # only the steps whose name matches (grep -E), e.g. --only 'unit|deploy'
#   scripts/test-all.sh --list            # the step names, with their kind and command
#   scripts/test-all.sh --fail-fast       # stop at the first failed step (default: run them all)
#   scripts/test-all.sh --verbose         # also show every step's output as it runs
#
# Steps: unit, unit-novnet: openomf_test_main of build/ (USE_VNET=ON) and build-novnet/ (upstream's ENet);
# rectests: run_rectests.sh (70 RECs, native); determinism: tests/determinism/run.sh (the same RECs under node, the
# headless wasm, against native); net-room, net-ip: tests/net/test-fight.sh (two native games fight through a local
# relay, and by IP); web-NAME: node tests/web/NAME.js (web-fullscreen under xvfb-run, with xdotool; web-lighthouse:
# tests/web/lighthouse.sh, which fetches Lighthouse with npx); deploy-SERVER: tests/deploy/check-deploy.sh --server
# SERVER (the deployment guide followed with the packaged site and native game; static is Python's http.server,
# apache, nginx and caddy run the guide's own configuration). A step that cannot run here (no Apache, nginx or Caddy
# installed, no xvfb-run or xdotool, no npm access for Lighthouse) exits with 77 and counts as SKIP, never as PASS.
# The browser steps need Playwright's Chromium (tests/package.json; `npm ci` there, then the browser from
# PLAYWRIGHT_BROWSERS_PATH or `npx playwright install chromium`).
#
# Nothing is left running: every step runs in its own process group, which is stopped when the step ends, and at the
# end a process that carries this run's marker (OMF_TEST_ALL, see below) is stopped and counted as a failure of its
# own ("leftover"); other processes are never touched, whatever their name.
#
# Adapted from yquake2-browser scripts/test-all.sh.
set -uo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
logdir="$root/build/test-all"

skip_slow=0 skip_browser=0 build=1 only="" fail_fast=0 verbose=0 list=0
while [ $# -gt 0 ]; do
	case "$1" in
		--skip-slow) skip_slow=1 ;;
		--skip-browser) skip_browser=1 ;;
		--no-build) build=0 ;;
		--only) only="${2:?--only needs a regular expression}"; shift ;;
		--list) list=1 ;;
		--fail-fast) fail_fast=1 ;;
		--verbose) verbose=1 ;;
		-h|--help) sed -n '4,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
		*) echo "test-all.sh: unknown option $1 (see --help)" >&2; exit 2 ;;
	esac
	shift
done

# name|kind|command     kind: native, wasm (node, no browser), browser; slow marks the long ones
steps=(
	"unit|native|unit_run build"
	"unit-novnet|native|unit_run build-novnet"
	"rectests|native|rectests_run"
	"determinism|wasm|tests/determinism/run.sh"
	"net-room|native slow|tests/net/test-fight.sh room"
	"net-ip|native slow|tests/net/test-fight.sh ip"
	"web-singleplayer|browser|node tests/web/singleplayer.js"
	"web-page|browser|node tests/web/page.js"
	"web-gamepad|browser|node tests/web/gamepad.js"
	"web-render|browser|node tests/web/render.js"
	"web-fullscreen|browser|fullscreen_run"
	"web-lighthouse|browser|tests/web/lighthouse.sh"
	"web-netplay|browser slow|node tests/web/netplay.js"
	"deploy-static|browser|tests/deploy/check-deploy.sh --server static"
	"deploy-apache|browser|tests/deploy/check-deploy.sh --server apache"
	"deploy-nginx|browser|tests/deploy/check-deploy.sh --server nginx"
	"deploy-caddy|browser|tests/deploy/check-deploy.sh --server caddy"
)

# ---- what some steps run (handed to the step's shell with declare -f) ------------------------------------------------
unit_run() {	# DIR: the unit tests of a native build, run in that directory (they write files there)
	[ -x "$1/openomf_test_main" ] || { echo "no $1/openomf_test_main: scripts/build-native.sh"; return 1; }
	(cd "$1" && ./openomf_test_main)
}
rectests_run() {	# upstream's run_rectests.sh, with the game data unpacked next to the build's resources
	local res="build/test-all/rectests-resources"
	rm -rf "$res" && mkdir -p "$res/resources" || return 1
	cp -r build/resources/. "$res/resources/" &&
		unzip -q -j -o build-web/site/openomf-assets.zip 'OMF2097/*' -d "$res/resources" || return 1
	# run_rectests.sh fails only on "REC Assertion Failed": a job whose game crashes or cannot start prints
	# "job N : FAILED" and the script still exits 0, so every job must say PASS here
	local out="build/test-all/rectests-output.txt" rc
	OPENOMF_RESOURCE_PATH="$root/$res" ./run_rectests.sh build 2>&1 | tee "$out"; rc=${PIPESTATUS[0]}
	[ "$rc" = 0 ] || return "$rc"
	local pass fail
	pass="$(grep -c '^job [0-9]* : PASS$' "$out" || true)"; fail="$(grep -c ': FAILED' "$out" || true)"
	if [ "$fail" != 0 ] || [ "$pass" = 0 ]; then echo "rectests: $pass job(s) passed, $fail failed"; return 1; fi
	echo "rectests: all $pass jobs passed"
}
fullscreen_run() {	# a headed Chromium on Xvfb, keys from xdotool (the test explains why)
	for c in xvfb-run xdotool; do
		command -v "$c" > /dev/null || { echo "SKIPPED: $c is not installed (Ubuntu: apt-get install xvfb xdotool; Arch: pacman -S xorg-server-xvfb xdotool)"; return 77; }
	done
	xvfb-run -a -s "-screen 0 1280x800x24" node tests/web/fullscreen.js
}

if [ "$list" = 1 ]; then
	for s in "${steps[@]}"; do IFS='|' read -r n k c <<<"$s"; printf '%-20s %-14s %s\n' "$n" "$k" "$c"; done
	exit 0
fi
if [ -n "$only" ]; then
	echo | grep -Eq -e "$only" 2> /dev/null
	[ $? -le 1 ] || { echo "test-all.sh: bad regular expression for --only" >&2; exit 2; }
	nsel=0
	for s in "${steps[@]}"; do IFS='|' read -r n k c <<<"$s"; echo "$n" | grep -Eq -e "$only" && nsel=$((nsel + 1)); done
	[ "$nsel" -gt 0 ] || { echo "test-all.sh: --only '$only' matches no step (see --list)" >&2; exit 2; }
fi

mkdir -p "$logdir"
rm -f "$logdir"/*.log

# ---- processes -----------------------------------------------------------------------------------------------------
# Every step runs with this variable in its environment, which its children inherit (Playwright passes it to the
# browser, the tests to the relay, the servers and the games, also those started in sessions of their own). The
# end-of-run sweep looks only for processes that carry this run's value, so it can never touch a process that
# merely has the same name (a developer's own browser, say).
OMF_TEST_ALL="$$.$RANDOM$RANDOM.$(date +%s)"
export OMF_TEST_ALL
marked() {	# the pids of live processes with this run's marker, other than this script and what it runs right now
	local d p st anc
	for d in /proc/[0-9]*; do
		p="${d#/proc/}"
		[ "$p" = "$$" ] && continue
		{ tr '\0' '\n' < "$d/environ"; } 2> /dev/null | grep -qxF "OMF_TEST_ALL=$OMF_TEST_ALL" || continue
		st="$(sed 's/^[^)]*) //' "$d/stat" 2> /dev/null)"
		case "${st:0:1}" in Z|X|"") continue ;; esac
		# not one of our own subshells (those have this script as an ancestor)
		anc="$(echo "$st" | cut -d' ' -f2)"
		while [ -n "$anc" ] && [ "$anc" -gt 1 ]; do
			[ "$anc" = "$$" ] && continue 2
			anc="$(sed 's/^[^)]*) //' "/proc/$anc/stat" 2> /dev/null | cut -d' ' -f2)"
		done
		echo "$p"
	done
}
stop_group() {	# PGID: TERM, a moment, then KILL
	local g="$1" i
	kill -TERM -- "-$g" 2> /dev/null || return 0
	for i in 1 2 3 4 5 6 7 8 9 10; do kill -0 -- "-$g" 2> /dev/null || return 0; sleep 0.2; done
	kill -KILL -- "-$g" 2> /dev/null
}
cur_pgid=""
on_exit() {
	[ -n "$cur_pgid" ] && stop_group "$cur_pgid"
	cur_pgid=""
}
trap on_exit EXIT
trap 'echo; echo "test-all.sh: interrupted" >&2; exit 130' INT TERM

# ---- running a step ------------------------------------------------------------------------------------------------
results=()	# "name|status|seconds"
nfail=0
run_step() {	# NAME COMMAND...
	local name="$1"; shift
	local log="$logdir/$name.log" t0 rc
	t0=$SECONDS
	printf '%-22s ' "$name"
	# A process group of its own (setsid), so that everything the step started can be stopped as one.
	if [ "$verbose" = 1 ]; then
		echo
		setsid bash -c "$*" > >(tee "$log") 2>&1 < /dev/null &
	else
		setsid bash -c "$*" > "$log" 2>&1 < /dev/null &
	fi
	local pid=$!
	cur_pgid="$pid"
	wait "$pid"; rc=$?
	[ "$verbose" = 1 ] && sleep 0.2
	stop_group "$pid"; cur_pgid=""
	if [ "$rc" = 0 ]; then
		echo "PASS  ($((SECONDS - t0)) s)"
		results+=("$name|PASS|$((SECONDS - t0))")
	elif [ "$rc" = 77 ]; then	# the step says it could not run here: a skip, never a pass
		printf 'SKIP  (%s)\n' "$(grep -m1 '^SKIPPED' "$log" | cut -c1-150)"
		results+=("$name|SKIP|0")
	else
		echo "FAIL  ($((SECONDS - t0)) s, status $rc, log $log)"
		results+=("$name|FAIL|$((SECONDS - t0))")
		nfail=$((nfail + 1))
		[ "$verbose" = 1 ] || { echo "    ---- end of $name.log ----"; tail -n 15 "$log" | sed 's/^/    /'; echo "    ----"; }
	fi
	[ "$rc" = 0 ] || [ "$rc" = 77 ] || [ "$fail_fast" = 0 ] || finish
}
skip_step() {
	printf '%-22s SKIP  (%s)\n' "$1" "$2"
	results+=("$1|SKIP|0")
}

finish() {
	# leftovers: a process that carries this run's marker and is still alive (a zombie is not; one that is only just
	# exiting gets a few seconds). Only those are stopped.
	local p left="" i desc=""
	for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
		left="$(marked)"
		[ -z "$left" ] && break
		sleep 0.5
	done
	if [ -n "$left" ]; then
		for p in $left; do
			desc="$desc $p($(tr '\0' ' ' < /proc/$p/cmdline 2> /dev/null | cut -c1-50))"
			kill -KILL "$p" 2> /dev/null
		done
		echo "leftover processes, stopped:$desc"
		results+=("leftover|FAIL|0"); nfail=$((nfail + 1))
	fi
	echo
	echo "==== summary ===="
	local r n s t npass=0 nskip=0
	for r in "${results[@]}"; do
		IFS='|' read -r n s t <<<"$r"
		printf '  %-22s %-5s %s\n' "$n" "$s" "$([ "$s" = SKIP ] && echo - || echo "${t} s")"
		[ "$s" = PASS ] && npass=$((npass + 1)); [ "$s" = SKIP ] && nskip=$((nskip + 1))
	done
	echo "$npass passed, $nfail failed, $nskip skipped, $((SECONDS)) s in all"
	if [ "$nfail" = 0 ] && [ "$npass" = 0 ]; then echo "RESULT: NOTHING RUN ($nskip skipped)"; exit 77; fi
	if [ "$nfail" = 0 ]; then echo "RESULT: PASS$([ "$nskip" -gt 0 ] && echo " ($nskip skipped)")"; exit 0; fi
	echo "RESULT: FAIL"; exit 1
}

# ---- the builds, then the tests --------------------------------------------------------------------------------------
want() { [ -z "$only" ] || echo "$1" | grep -Eq -e "$only"; }
runs() {	# NAME KIND: will this step run?
	want "$1" || return 1
	[[ "$2" == *slow* && "$skip_slow" = 1 ]] && return 1
	[[ "$2" == browser* && "$skip_browser" = 1 ]] && return 1
	return 0
}

if [ "$build" = 1 ]; then
	# (each build only when a step that is going to run needs it)
	need_native=0 need_novnet=0 need_release=0 need_relay=0 need_wasm=0 need_npm=0
	for s in "${steps[@]}"; do
		IFS='|' read -r n k c <<<"$s"
		runs "$n" "$k" || continue
		case "$n" in
			unit-novnet) need_novnet=1 ;;
			unit) need_native=1 ;;
			rectests) need_native=1 need_wasm=1 ;;	# the game data comes with the browser build
			determinism|web-render|net-*) need_native=1 need_wasm=1 ;;
			web-netplay) need_native=1 need_wasm=1 need_relay=1 ;;
			web-page) need_wasm=1 need_relay=1 ;;
			deploy-*) need_release=1 need_wasm=1 need_native=1 ;;
			*) need_wasm=1 ;;
		esac
		[[ "$n" == net-room ]] && need_relay=1
		[[ "$k" == browser* ]] && need_npm=1
	done
	[ "$need_native" = 1 ] && run_step build-native "scripts/build-native.sh"
	[ "$need_novnet" = 1 ] && run_step build-novnet "scripts/build-native.sh --no-vnet"
	[ "$need_release" = 1 ] && run_step build-release "scripts/build-native.sh --release"
	[ "$need_relay" = 1 ] && run_step build-relay "scripts/build-relay.sh"
	[ "$need_wasm" = 1 ] && run_step build-wasm "scripts/build-wasm.sh"
	if [ "$need_npm" = 1 ] && ! (cd tests && node -e 'require.resolve("playwright")' 2> /dev/null); then
		run_step build-npm "cd tests && npm ci --ignore-scripts"
	fi
	[ "$nfail" = 0 ] || { echo "test-all.sh: a build step failed; the tests were not run"; finish; }
fi

for s in "${steps[@]}"; do
	IFS='|' read -r n k c <<<"$s"
	want "$n" || continue
	if [[ "$k" == *slow* && "$skip_slow" = 1 ]]; then skip_step "$n" "--skip-slow"; continue; fi
	if [[ "$k" == browser* && "$skip_browser" = 1 ]]; then skip_step "$n" "--skip-browser"; continue; fi
	run_step "$n" "root='$root'; $(declare -f unit_run rectests_run fullscreen_run); $c"
done
finish
