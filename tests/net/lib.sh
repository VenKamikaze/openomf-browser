#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Shared helpers for the network tests (source this file). Adapted from
# yquake2-browser tests/net/lib.sh.
#
#   * the relay is built by scripts/build-relay.sh (once) and started on a
#     port it chooses itself (-udp 127.0.0.1:0, read from its LISTEN line);
#   * each game runs in a directory of its own under the test's directory
#     (resources, config, state), on an X server of its own (Xvfb), so that
#     xdotool can press its keys;
#   * every process a test starts is recorded and stopped on exit, however
#     the test ends; t_result fails the test if any had to be killed.
#
# Environment: NATIVE_BUILD (a native build directory with openomf and
# rectool; default build/), ASSETS_ZIP (the game's data; default
# build-web/site/openomf-assets.zip), RELAY_BIN, T_KEEP=1 keeps the test's
# directory.

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
t_pids=()
t_tmp="$(mktemp -d "${TMPDIR:-/tmp}/omf-net-test.XXXXXX")" || exit 2
t_fail=0
t_stopped=""
t_orphans=0
relay_bin="${RELAY_BIN:-$root/build/relay/vnet-relay}"
native_build="${NATIVE_BUILD:-$root/build}"
assets_zip="${ASSETS_ZIP:-$root/build-web/site/openomf-assets.zip}"

t_descendants() {	# PID: PID and everything below it
	local c
	echo "$1"
	for c in $(pgrep -P "$1" 2>/dev/null); do t_descendants "$c"; done
}

# Stop everything this test started: TERM, wait up to 8 s, then KILL what is
# still alive and count it in t_orphans.
t_stop_all() {
	[ -n "$t_stopped" ] && return
	t_stopped=1
	local p i alive all=()
	for p in "${t_pids[@]:-}"; do
		[ -n "$p" ] && all+=($(t_descendants "$p"))
	done
	for p in "${all[@]:-}"; do
		[ -n "$p" ] && kill -TERM "$p" 2>/dev/null
	done
	for i in $(seq 1 80); do
		alive=0
		for p in "${all[@]:-}"; do
			[ -n "$p" ] && kill -0 "$p" 2>/dev/null && alive=1
		done
		[ "$alive" = 0 ] && break
		sleep 0.1
	done
	for p in "${all[@]:-}"; do
		if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then
			echo "orphan: process $p ($(tr '\0' ' ' < /proc/$p/cmdline 2>/dev/null | cut -c1-80)) outlived its test" >&2
			t_orphans=$((t_orphans + 1))
			kill -KILL "$p" 2>/dev/null
		fi
	done
}

t_cleanup() {
	t_stop_all
	if [ -z "${T_KEEP:-}" ]; then rm -rf "${t_tmp:?}"; else echo "kept: $t_tmp" >&2; fi
}
trap t_cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

t_note() { echo "== $*"; }
t_ok()   { echo "  ok   $*"; }
t_bad()  { echo "  FAIL $*"; t_fail=$((t_fail + 1)); }

# t_check DESCRIPTION COMMAND...: ok if the command succeeds
t_check() {
	local what="$1"; shift
	if "$@"; then t_ok "$what"; else t_bad "$what"; fi
}

# t_needs [relay]: the game, rectool, the data, Xvfb and xdotool (and the
# relay, built if missing); exit 2 if something is missing
t_needs() {
	local f
	for f in "$native_build/openomf" "$native_build/rectool" "$native_build/resources" "$native_build/shaders"; do
		[ -e "$f" ] || { echo "no $f (a native build with -DUSE_TOOLS=ON; NATIVE_BUILD names it)" >&2; exit 2; }
	done
	[ -f "$assets_zip" ] || { echo "no $assets_zip (scripts/fetch-assets.sh; ASSETS_ZIP names another)" >&2; exit 2; }
	for f in Xvfb xdotool unzip; do
		command -v "$f" >/dev/null || { echo "$f is not installed" >&2; exit 2; }
	done
	if [ "${1:-}" = relay ]; then
		if [ ! -x "$relay_bin" ] && [ "$relay_bin" = "$root/build/relay/vnet-relay" ]; then
			"$root/scripts/build-relay.sh" >&2 || exit 2
		fi
		[ -x "$relay_bin" ] || { echo "no relay at $relay_bin (scripts/build-relay.sh)" >&2; exit 2; }
	fi
}

# t_start_relay [relay flags...]: sets relay_pid, relay_port and relay_log
t_start_relay() {
	local i
	relay_log="$t_tmp/relay.log"
	"$relay_bin" -udp "127.0.0.1:0" -http "" -v "$@" > "$relay_log" 2>&1 &
	relay_pid=$!
	t_pids+=("$relay_pid")
	for i in $(seq 1 50); do
		relay_port="$(sed -n 's/^LISTEN udp=[^ ]*:\([0-9][0-9]*\) .*/\1/p' "$relay_log" 2>/dev/null | head -1)"
		[ -n "$relay_port" ] && return 0
		kill -0 "$relay_pid" 2>/dev/null || break
		sleep 0.1
	done
	echo "the relay did not start:" >&2; cat "$relay_log" >&2
	exit 2
}

# t_wait_for FILE REGEX SECONDS [COUNT]: 0 when REGEX appears in FILE (COUNT
# times, default 1)
t_wait_for() {
	local f="$1" re="$2" secs="$3" count="${4:-1}" i
	for i in $(seq 1 $((secs * 10))); do
		[ "$(grep -Ec -- "$re" "$f" 2>/dev/null)" -ge "$count" ] && return 0
		sleep 0.1
	done
	return 1
}

# t_wait_for_file FILE SECONDS: 0 when FILE exists and is not empty
t_wait_for_file() {
	local i
	for i in $(seq 1 $(($2 * 10))); do
		[ -s "$1" ] && return 0
		sleep 0.1
	done
	return 1
}

# t_wait_pid PID SECONDS: wait for a child of this shell to end; sets t_status
# to its exit status, or 999 if it did not end in time (it is then stopped).
t_wait_pid() {
	local pid="$1" secs="$2" i
	for i in $(seq 1 $((secs * 10))); do
		if ! kill -0 "$pid" 2>/dev/null; then
			wait "$pid" 2>/dev/null; t_status=$?
			return 0
		fi
		sleep 0.1
	done
	kill -TERM "$pid" 2>/dev/null; sleep 1; kill -KILL "$pid" 2>/dev/null
	wait "$pid" 2>/dev/null
	t_status=999
	return 1
}

# t_free_display: the number of an X display nobody uses
t_free_display() {
	local n
	for n in $(seq 90 199); do
		[ -e "/tmp/.X$n-lock" ] || [ -e "/tmp/.X11-unix/X$n" ] || { echo "$n"; return; }
	done
	return 1
}

# t_game NAME [openomf arguments...]: starts openomf in $t_tmp/NAME (its own
# resources, config and state) on an X server of its own. Sets game_pid,
# game_dir and game_display; its output is $t_tmp/NAME.log. $T_ENV (VAR=value
# words) is added to its environment.
t_game() {
	local name="$1" n i xpid bin; shift
	eval "bin=\${OPENOMF_BIN_$name:-\$native_build/openomf}"
	game_dir="$t_tmp/$name"
	mkdir -p "$game_dir/res/resources" "$game_dir/config" "$game_dir/state"
	cp -r "$native_build/resources/." "$game_dir/res/resources/"
	unzip -q -j -o "$assets_zip" 'OMF2097/*' -d "$game_dir/res/resources"
	ln -s "$native_build/shaders" "$game_dir/res/shaders"
	printf '%s\n' screen_w=640 screen_h=480 fs_mode=0 vsync=false > "$game_dir/config/openomf.conf"
	n="$(t_free_display)" || { echo "no free X display" >&2; exit 2; }
	# No key auto-repeat (-ardelay: an hour): a held key is one press.
	Xvfb ":$n" -screen 0 800x600x24 -nolisten tcp -ardelay 3600000 > "$t_tmp/$name-xvfb.log" 2>&1 &
	xpid=$!
	t_pids+=("$xpid")
	for i in $(seq 1 50); do
		[ -e "/tmp/.X11-unix/X$n" ] && break
		sleep 0.1
	done
	game_display=":$n"
	eval "display_$name=:$n"
	( cd "$game_dir" && exec env DISPLAY=":$n" OPENOMF_RESOURCE_PATH="$game_dir/res" \
		OPENOMF_CONFIG_PATH="$game_dir/config" OPENOMF_STATE_PATH="$game_dir/state" \
		SDL_AUDIODRIVER=dummy LIBGL_ALWAYS_SOFTWARE=1 ${T_ENV:-} "$bin" "$@" ) \
		> "$t_tmp/$name.log" 2>&1 &
	game_pid=$!
	t_pids+=("$game_pid")
	eval "pid_$name=$game_pid"
}

# t_key DISPLAY KEY [SECONDS]: press KEY (xdotool's name) on DISPLAY and hold
# it for SECONDS (default 0.12: the game polls key states once a frame)
t_key() {
	DISPLAY="$1" xdotool keydown "$2"
	sleep "${3:-0.12}"
	DISPLAY="$1" xdotool keyup "$2"
}

# t_room_code FILE SECONDS: prints the room code the game in FILE announced
# ("Room code: XXXXXX"); status 1 if none in time
t_room_code() {
	t_wait_for "$1" 'Room code: [A-Z2-9]{6}' "$2" || return 1
	sed -n 's/.*Room code: \([A-Z2-9]\{6\}\).*/\1/p' "$1" | head -1
}

t_result() {
	t_stop_all
	t_check "no process this test started had to be killed" test "$t_orphans" -eq 0
	if [ "$t_fail" -eq 0 ]; then echo "PASS"; exit 0; fi
	echo "FAILED: $t_fail check(s)"; exit 1
}
