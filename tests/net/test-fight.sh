#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Two native games fight a whole match over the network, and the test checks
# that both saw the same match. (doc/browser-port/PLAN.md, C4.)
#
#   tests/net/test-fight.sh room   # through a local vnet relay, by room code
#   tests/net/test-fight.sh ip     # directly, by IP address and port
#
# The host is started with --listen (and --relay: a room), the joiner with
# --connect (room:CODE, or 127.0.0.1 and the host's port). Both record the
# match (--rec). xdotool picks a pilot and a robot on both sides, then the
# host walks right and punches until the joiner's robot is beaten. Checks:
#   * the joiner connected (in the room first, for a room);
#   * both sides logged "Match over" with the same winner and scores;
#   * both RECs have the same header (rectool's dump, but for the lines
#     that say which side was local) and the same moves, up to where the
#     first side left the arena after the match was decided;
#   * no game-state hash or setup mismatch was logged.
#
# OPENOMF_BIN_host or OPENOMF_BIN_join runs another binary on that side: an
# older build (ENet's own sockets, say), to check that the two play together;
# the checks of that side's log are left out then.
#
# T_FIGHT_SECS (default 300) bounds the fight. T_IMPAIR="lat=40,jit=10,loss=2" impairs every vnet context of both games
# (VNET_IMPAIR): the relay's, or the direct UDP one.
#
# Needs a native USE_VNET=ON build with tools (NATIVE_BUILD, default build/;
# -DUSE_TOOLS=ON for rectool), the game data (ASSETS_ZIP), Xvfb, xdotool and,
# for a room, Go (scripts/build-relay.sh). Takes about two minutes.
set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

mode="${1:-room}"
case "$mode" in
	room) t_needs relay ;;
	ip) t_needs ;;
	*) echo "usage: $0 room|ip" >&2; exit 2 ;;
esac
T_ENV=""
[ -n "${T_IMPAIR:-}" ] && T_ENV="VNET_IMPAIR=$T_IMPAIR"
fight_secs="${T_FIGHT_SECS:-300}"

# A side that runs another binary (OPENOMF_BIN_host, OPENOMF_BIN_join: an
# older build) may not log the outcome; the RECs are compared all the same.
outcome_sides=""
[ -z "${OPENOMF_BIN_host:-}" ] && outcome_sides="host"
[ -z "${OPENOMF_BIN_join:-}" ] && outcome_sides="$outcome_sides join"
[ -n "$outcome_sides" ] || { echo "one side must be this build" >&2; exit 2; }

host_rec="$t_tmp/host.rec"
join_rec="$t_tmp/join.rec"

if [ "$mode" = room ]; then
	t_note "a room on a local relay${T_IMPAIR:+ (impaired: $T_IMPAIR)}"
	t_start_relay
	t_game host --listen --relay "127.0.0.1:$relay_port" --rec "$host_rec"
	code="$(t_room_code "$t_tmp/host.log" 20)"
	t_check "the host made a room" test -n "$code"
	[ -n "$code" ] || t_result
	t_ok "room code $code"
	t_game join --connect "room:$code" --relay "127.0.0.1:$relay_port" --rec "$join_rec"
	t_check "the joiner entered the room" t_wait_for "$t_tmp/join.log" "room: in room $code" 20
else
	t_note "direct IP${T_IMPAIR:+ (impaired: $T_IMPAIR)}"
	port=$((20000 + RANDOM % 20000))
	t_game host --listen --port "$port" --rec "$host_rec"
	t_check "the host listens" t_wait_for "$t_tmp/host.log" "bound to port $port" 20
	t_game join --connect 127.0.0.1 --port "$port" --rec "$join_rec"
fi
host_x="$display_host"
join_x="$display_join"

t_check "the host saw the joiner connect" t_wait_for "$t_tmp/host.log" "client connected" 30
t_check "the joiner connected to the host" t_wait_for "$t_tmp/join.log" "connected to server" 30
t_check "both sides are ready" t_wait_for "$t_tmp/host.log" "network peer is ready" 30
t_check "the joiner is ready" t_wait_for "$t_tmp/join.log" "network peer is ready" 30

# The keyboard goes to the window under the pointer (no window manager).
DISPLAY="$host_x" xdotool mousemove 320 240
DISPLAY="$join_x" xdotool mousemove 320 240
sleep 2
# A pilot, then a robot, on both sides (Return is punch, which selects).
for i in 1 2; do
	t_key "$host_x" Return; t_key "$join_x" Return
	sleep 1.5
done

# The fight: the host walks for a second and punches twice, three times
# over, until the match is over. (Not a direction held while punching: that
# is a forward punch, which does not advance.) The robots always face each
# other and can cross, so a fixed pattern can leave the host backing into a
# wall, punching air. The pattern alternates instead: right, right, left,
# then left, left, right. Whichever side the joiner is on, every second
# round walks the host towards it for two seconds out of three.
t_note "fighting (at most $fight_secs s)"
end=$((SECONDS + fight_secs))
rounds=0
while [ $SECONDS -lt $end ]; do
	over=0
	for side in $outcome_sides; do grep -q "Match over" "$t_tmp/$side.log" && over=1; done
	[ "$over" = 1 ] && break
	kill -0 "$pid_host" 2>/dev/null && kill -0 "$pid_join" 2>/dev/null || break
	if [ $((rounds % 2)) = 0 ]; then dirs="Right Right Left"; else dirs="Left Left Right"; fi
	rounds=$((rounds + 1))
	for dir in $dirs; do
		t_key "$host_x" "$dir" 1
		t_key "$host_x" Return; sleep 0.3
		t_key "$host_x" Return; sleep 0.3
	done
done
# No verdict: keep what shows why (the screens, the logs).
if ! grep -q "Match over" "$t_tmp/host.log" "$t_tmp/join.log" 2>/dev/null && command -v import > /dev/null; then
	for side in host join; do
		eval "d=\$display_$side"
		DISPLAY="$d" import -window root "$t_tmp/$side-stuck.png" 2>/dev/null
	done
	T_KEEP=1
	echo "no match end: screens in $t_tmp/*-stuck.png" >&2
fi
# The other side's verdict comes a moment later.
for side in $outcome_sides; do t_wait_for "$t_tmp/$side.log" "Match over" 20; done

outcomes=()
for side in $outcome_sides; do
	o="$(grep -o 'Match over: .*' "$t_tmp/$side.log" | sed 's/\x1b\[[0-9;]*m//g' | head -1)"
	t_check "$side saw the match end ($o)" test -n "$o"
	outcomes+=("$o")
done
[ "${#outcomes[@]}" = 2 ] && [ -n "${outcomes[0]}" ] &&
	t_check "both saw the same winner and scores" test "${outcomes[0]}" = "${outcomes[1]}"

# Leaving the arena writes the RECs (both go back to the pilot selection).
# An older binary on one side records nothing (--rec was for local games).
for side in $outcome_sides; do
	t_check "$side wrote its REC" t_wait_for_file "$t_tmp/$side.rec" 20
done
if [ -s "$host_rec" ] && [ -s "$join_rec" ]; then
	# The header (but for which side was local) and the moves. Each side
	# stops recording when it leaves the arena, a few ticks apart after the
	# match is decided, so one list of moves must begin with the other.
	for side in host join; do
		"$native_build/rectool" -f "$t_tmp/$side.rec" > "$t_tmp/$side-rec.txt"
		sed -n '1,/^## Parsed data/p' "$t_tmp/$side-rec.txt" | grep -v 'Control:' > "$t_tmp/$side-head.txt"
		sed -n '/^## Parsed data/,$p' "$t_tmp/$side-rec.txt" | sed '1,2d' > "$t_tmp/$side-moves.txt"
	done
	t_check "both RECs have the same header" diff -u "$t_tmp/host-head.txt" "$t_tmp/join-head.txt"
	hn="$(wc -l < "$t_tmp/host-moves.txt")"; jn="$(wc -l < "$t_tmp/join-moves.txt")"
	n=$((hn < jn ? hn : jn))
	moves="$(head -n "$n" "$t_tmp/host-moves.txt" | grep -c 'PUNCH')"
	t_check "the RECs have the host's punches ($moves)" test "$moves" -gt 10
	t_check "both RECs have the same moves ($hn and $jn recorded, the first $n compared)" \
		diff -u <(head -n "$n" "$t_tmp/host-moves.txt") <(head -n "$n" "$t_tmp/join-moves.txt")
	t_check "they differ only in the last few moves" test $((hn > jn ? hn - jn : jn - hn)) -le 10
fi

for side in $outcome_sides; do
	t_check "$side: the game states agreed" t_wait_for "$t_tmp/$side.log" "arena hashes agree" 1
	t_check "$side: no hash or setup mismatch" \
		bash -c "! grep -E 'hash mismatch|mismatch, we had' '$t_tmp/$side.log'"
	t_check "$side: no datagram refused" bash -c "! grep -q 'enet-vnet: refused' '$t_tmp/$side.log'"
done
if [ -n "${T_IMPAIR:-}" ]; then
	t_check "vnet took the impairment" t_wait_for "$t_tmp/host.log" "impairment from" 1
fi

# Quitting (SDL turns TERM into a quit) runs the whole shutdown: the network
# controllers, the rooms, ENet and vnet. Both games must end cleanly.
for side in host join; do
	eval "pid=\$pid_$side"
	kill -TERM "$pid" 2>/dev/null
	t_wait_pid "$pid" 15
	t_check "$side quit cleanly (exit status $t_status)" test "$t_status" -eq 0
done

t_result
