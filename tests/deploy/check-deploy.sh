#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Follows doc/browser-port/deploy.md end to end, so that the guide cannot rot: the commands and files it shows are the
# ones this test runs (each fenced block after a "<!-- check-deploy: NAME -->" marker is taken from the guide by
# tests/deploy/block.py; only the placeholders, the paths, the ports and "sudo" are replaced).
#
#   tests/deploy/check-deploy.sh                    # --server static: Python's http.server, the relay's WebSocket direct
#   tests/deploy/check-deploy.sh --server apache    # the guide's Apache files, over HTTPS (Apache as nobody)
#   tests/deploy/check-deploy.sh --server nginx     # the guide's nginx site block, over HTTPS
#   tests/deploy/check-deploy.sh --server caddy     # the guide's Caddyfile, over HTTPS
#   tests/deploy/check-deploy.sh --keep             # keep the work directory (printed at the end)
#
# What it does: packs the release with the guide's line (scripts/package-release.sh: the site and the native game),
# checks both packages (the files, the pinned game data, the checksums, reproducible), unpacks the site as the guide
# does into a scratch directory, builds the relay with the guide's lines and runs it with the flags of the guide's
# systemd unit (the page's host:port as -origins), sets the relay in the served copy of config.js with the guide's sed
# line, serves the site (below), runs the guide's curl checks (the relay answers 101 for the page's origin and 403 for
# another), unpacks the native package as the guide does, then tests/deploy/deploy.js opens the page in Chromium
# under the host name game.example.org (not loopback, so ?test=1 does nothing): the game data downloads through the
# page, one page hosts a room, a second joins by the invite link and both fight far enough to show the ping, and the
# guide's native join line joins a third page's room.
#
# With apache, nginx or caddy, the server runs unprivileged on high ports of 127.0.0.1 with a self-signed certificate
# for game.example.org in Let's Encrypt's layout, from a small main configuration of the test's that includes the
# guide's blocks (Apache: in Arch's layout, as nobody); the page is served over https, the relay's WebSocket is
# proxied by the server (wss://), and the relay also runs the guide's WebTransport flags with the same certificate files
# on the page's port number (UDP), which Chromium accepts through --ignore-certificate-errors-spki-list: the pages
# must fight over WebTransport. It also checks the headers, the redirect from the plain port, that the server holds
# no UDP socket, that there is no directory listing, and the server's error log.
#
# Needs scripts/build-wasm.sh and scripts/build-native.sh --release (the packages), Go, Python 3, node, curl, unzip,
# Playwright (tests/package.json), and for the native join Xvfb; for the servers apache2/httpd, nginx or caddy and
# openssl. Exit status: 0 pass, 1 fail, 2 bad set-up, 77 skipped (that server is not installed: a skip is never a
# pass). DEPLOY_MD=FILE runs another copy of the guide.
#
# Adapted from yquake2-browser tests/deploy/check-deploy.sh.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../net/lib.sh"	# $root, $t_tmp, t_check, t_pids, clean-up of every process

server=static
while [ $# -gt 0 ]; do
	case "$1" in
		--keep) T_KEEP=1 ;;
		--server) server="${2:-}"; shift; case "$server" in static|apache|nginx|caddy) ;; *) echo "check-deploy.sh: --server is static, apache, nginx or caddy" >&2; exit 2 ;; esac ;;
		-h|--help) sed -n '4,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
		*) echo "check-deploy.sh: unknown option $1 (see --help)" >&2; exit 2 ;;
	esac
	shift
done

guide="${DEPLOY_MD:-$root/doc/browser-port/deploy.md}"
export PATH="$PATH:/usr/local/go/bin:/usr/sbin:/sbin"
cd "$root"
tls=0
[ "$server" = static ] || tls=1
httpd=""
case "$server" in
	apache)
		for b in apache2 httpd; do command -v "$b" > /dev/null 2>&1 && { httpd="$(command -v "$b")"; break; }; done
		[ -n "$httpd" ] || { echo "SKIPPED: no Apache here (apache2 or httpd not installed; apt-get install apache2, or pacman -S apache), so the guide's Apache section was NOT tested"; exit 77; }
		id nobody > /dev/null 2>&1 && command -v setpriv > /dev/null || { echo "check-deploy.sh: --server apache needs the user nobody and setpriv" >&2; exit 2; } ;;
	nginx)
		command -v nginx > /dev/null || { echo "SKIPPED: no nginx here (apt-get install nginx, or pacman -S nginx), so the guide's nginx section was NOT tested"; exit 77; } ;;
	caddy)
		command -v caddy > /dev/null || { echo "SKIPPED: no Caddy here (apt-get install caddy, or pacman -S caddy), so the guide's Caddy section was NOT tested"; exit 77; } ;;
esac
blk() { python3 -I "$root/tests/deploy/block.py" "$guide" "$1"; }
need() { [ -e "$1" ] || { echo "check-deploy.sh: $1 not found ($2)" >&2; exit 2; }; }
need build-web/site/openomf.wasm "scripts/build-wasm.sh"
need build-release/openomf "scripts/build-native.sh --release"
for c in go python3 node curl unzip; do command -v "$c" > /dev/null || { echo "check-deploy.sh: $c not found" >&2; exit 2; }; done
[ "$tls" = 0 ] || command -v openssl > /dev/null || { echo "check-deploy.sh: openssl not found" >&2; exit 2; }
for n in package unpack local-trial config relay-build relay-trial relay-unit relay-wt native-unpack native-join curl-checks caddyfile nginx-site apache-modules apache-site apache-site-ssl; do
	blk "$n" > /dev/null || { echo "check-deploy.sh: the guide has no block '$n'" >&2; exit 2; }
done

chmod 755 "$t_tmp"	# the servers run as nobody (Apache, nginx's workers) and read the site from here
work="$t_tmp/deploy"
site="$work/var-www-openomf"
mkdir -p "$work"
run_block() {	# NAME [sed expressions...]: the block, with the substitutions, run with bash -e
	local name="$1"; shift
	local text args=()
	text="$(blk "$name")" || return 1
	for e in "$@"; do args+=(-e "$e"); done
	[ ${#args[@]} -gt 0 ] && text="$(printf '%s\n' "$text" | sed "${args[@]}")"
	printf '%s\n' "$text" > "$work/block-$name.sh"
	bash -e "$work/block-$name.sh"
}
free_tcp() { python3 -I -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])'; }
free_both() {	# a port number free on 127.0.0.1 for TCP and for UDP (the page's HTTPS and the relay's WebTransport)
	python3 -I -c '
import socket
while True:
    t = socket.socket(); t.bind(("127.0.0.1", 0)); p = t.getsockname()[1]
    u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        u.bind(("127.0.0.1", p)); print(p); break
    except OSError:
        pass
'
}
sockets_of() {	# PID...: "udp=N tcp_listen=M", the sockets those processes hold
	python3 -I - "$@" <<'PY'
import os, sys
def inodes(files, state=None):
    s = set()
    for f in files:
        if not os.path.exists(f): continue
        for line in open(f).read().split("\n")[1:]:
            c = line.split()
            if len(c) > 9 and (state is None or c[3] == state): s.add(c[9])
    return s
udp = inodes(("/proc/net/udp", "/proc/net/udp6"))
tcp = inodes(("/proc/net/tcp", "/proc/net/tcp6"), "0A")
u = t = 0
for pid in sys.argv[1:]:
    try: fds = os.listdir("/proc/%s/fd" % pid)
    except OSError: continue
    for fd in fds:
        try: l = os.readlink("/proc/%s/fd/%s" % (pid, fd))
        except OSError: continue
        if l.startswith("socket:["):
            i = l[8:-1]; u += i in udp; t += i in tcp
print("udp=%d tcp_listen=%d" % (u, t))
PY
}

# ---- 1. package -------------------------------------------------------------------------------------------------------
t_note "package"
pkg_out="$(run_block package "s#scripts/package-release\.sh#& --out $work/dist#" 2> "$work/package.err")"
pkg_rc=$?
t_check "the guide's package command succeeds" test "$pkg_rc" -eq 0
site_tar="$(printf '%s\n' "$pkg_out" | grep -- '-site-' | tail -1)"
native_tar="$(printf '%s\n' "$pkg_out" | grep -- '-linux-' | tail -1)"
t_check "it printed both tarballs' paths, and the files and their .sha256 are there" test -f "$site_tar" -a -f "$site_tar.sha256" -a -f "$native_tar" -a -f "$native_tar.sha256"
[ -f "$site_tar" ] && [ -f "$native_tar" ] || { cat "$work/package.err" >&2; t_result; }
for f in "$site_tar" "$native_tar"; do
	(cd "$(dirname "$f")" && sha256sum -c "$(basename "$f").sha256" > /dev/null 2>&1)
	t_check "$(basename "$f") matches its .sha256" test $? -eq 0
done
version="$(basename "$site_tar" .tar.gz)"; version="${version#openomf-browser-site-}"
native_name="$(basename "$native_tar" .tar.gz)"
list="$(tar -tzf "$site_tar" | sed "s#^openomf-browser-site-$version/##" | grep -v '^$' | grep -v '/$' | LC_ALL=C sort)"
expect="$(printf '%s\n' index.html page.css page.js data.js ticker.js config.js favicon.svg openomf.js openomf.wasm openomf.data \
	openomf-assets.zip LICENSE MANIFEST.txt SHA256SUMS fonts/big-shoulders-display.woff2 fonts/chakra-petch-regular.woff2 \
	fonts/chakra-petch-semibold.woff2 fonts/chakra-petch-bold.woff2 fonts/OFL-BigShouldersDisplay.txt fonts/OFL-ChakraPetch.txt \
	licenses/vnet.txt licenses/enet.txt licenses/argtable3.txt licenses/zip.txt licenses/fixedptc.txt licenses/gamecontrollerdb.txt \
	licenses/SDL2.txt licenses/SDL2_mixer.txt licenses/libxmp.txt licenses/libpng.txt licenses/zlib.txt licenses/libconfuse.txt \
	licenses/emscripten.txt licenses/musl.txt | LC_ALL=C sort)"
t_check "the site package holds exactly the site's files (the page, the game, the data, the licences)" test "$list" = "$expect"
[ "$list" = "$expect" ] || diff <(echo "$expect") <(echo "$list") | sed 's/^/    /'
t_check "every file of the site package is under its one top directory" bash -c '! tar -tzf "$1" | grep -vq "^openomf-browser-site-$2/"' _ "$site_tar" "$version"
pin_sha="$(sed -n "s/^ *sha256: '\([0-9a-f]*\)'.*/\1/p" web/config.js)"
t_check "the game data in the site package is the pinned archive" bash -c '[ "$(tar -xzOf "$1" "openomf-browser-site-$2/openomf-assets.zip" | sha256sum | cut -d" " -f1)" = "$3" ]' _ "$site_tar" "$version" "$pin_sha"
nlist="$(tar -tzvf "$native_tar")"
for f in openomf resources/openomf.bk resources/gamecontrollerdb.txt resources/ENGLISH.DAT2 resources/ARENA0.PSM resources/FIGHTR0.AF resources/ENGLISH.DAT shaders/palette.frag README.txt LICENSE licenses/vnet.txt MANIFEST.txt SHA256SUMS; do
	t_check "the native package has $f" grep -q " $native_name/$f\$" <<<"$nlist"
done
t_check "the native package's openomf is executable" grep -q "^-rwxr-xr-x .* $native_name/openomf\$" <<<"$nlist"
scripts/package-release.sh --version "$version" --out "$work/again" > /dev/null 2>&1
t_check "packaging the same builds again gives the same bytes (both tarballs)" bash -c 'cmp -s "$1" "$3/$(basename "$1")" && cmp -s "$2" "$3/$(basename "$2")"' _ "$site_tar" "$native_tar" "$work/again"

# ---- 2. unpack --------------------------------------------------------------------------------------------------------
t_note "unpack"
( cd "$work" && run_block unpack "s#/var/www/openomf#$site#g" "s#sudo ##g" "s#/tmp/openomf-browser-site-VERSION\.tar\.gz#$site_tar#g" ) > "$work/unpack.out" 2>&1
t_check "the guide's unpack commands succeed and sha256sum -c accepts every file" test $? -eq 0
t_check "the site directory has the page, the game and the data" test -f "$site/index.html" -a -f "$site/openomf.wasm" -a -f "$site/openomf.data" -a -f "$site/openomf-assets.zip"
t_check "the packaged config.js is the repository's template (relay '' and testMode false)" bash -c 'cmp -s "$1" "$2/web/config.js" && grep -Eq "^ *relay: '\'''\''," "$1" && grep -Eq "testMode: *false" "$1"' _ "$site/config.js" "$root"

# ---- 3. the relay, with the flags of the guide's unit -----------------------------------------------------------------
t_note "relay"
site_port="$(free_both)"	# the page's port; with TLS also the relay's WebTransport port (UDP), as on a real site (443)
run_block relay-build 's#\$PWD/build/relay/#'"$work"'/relay/#g' 's#--out build/relay/#--out '"$work"'/relay/#' > "$work/relay-build.out" 2>&1
t_check "the guide's relay build lines succeed" test $? -eq 0
t_check "the cross-compiled relay is a Linux executable" bash -c 'head -c 4 "$1" | grep -q ELF' _ "$work/relay/vnet-relay-linux-amd64"
run_block relay-trial "s#^vnet-relay #timeout 3 $work/relay/vnet-relay #" > "$work/relay-trial.out" 2>&1
t_check "the guide's trial line starts the relay: it prints a LISTEN line" grep -q "^LISTEN " "$work/relay-trial.out"
unit="$(blk relay-unit)"
execline="$(printf '%s\n' "$unit" | sed -n '/^ExecStart=/,/[^\\]$/p' | sed 's/\\$//' | tr '\n' ' ' | sed 's/^ExecStart=//')"
t_check "the unit runs the relay with -origins, not *, and its HTTP and stats listeners on 127.0.0.1" \
	bash -c 'grep -Eq -- "-origins [A-Za-z]" <<<"$1" && ! grep -Eq -- "-origins \*" <<<"$1" && grep -Eq -- "-http 127\.0\.0\.1:" <<<"$1" && grep -Eq -- "-stats 127\.0\.0\.1:" <<<"$1"' _ "$execline"
t_check "the unit runs as its own user, with Restart= and NoNewPrivileges=" bash -c 'grep -q "^User=vnet-relay" <<<"$1" && grep -q "^Restart=" <<<"$1" && grep -q "^NoNewPrivileges=yes" <<<"$1"' _ "$unit"
t_check "the unit has the hardening lines (no capabilities, private devices, kernel protection, address families, syscall filter)" bash -c 'for k in "CapabilityBoundingSet=$" PrivateDevices=yes ProtectKernelTunables=yes ProtectKernelModules=yes ProtectControlGroups=yes "RestrictAddressFamilies=AF_INET AF_INET6$" LockPersonality=yes SystemCallFilter=@system-service; do grep -q "^$k" <<<"$1" || { echo "missing $k"; exit 1; }; done' _ "$unit"
cmd="$(printf '%s\n' "$execline" | sed -e "s#/usr/local/bin/vnet-relay#$work/relay/vnet-relay#" -e 's#-udp :7777#-udp 127.0.0.1:0#' -e 's#-http 127\.0\.0\.1:8080#-http 127.0.0.1:0#' \
	-e 's#-stats 127\.0\.0\.1:8081#-stats 127.0.0.1:0#' -e "s#-origins game\.example\.org#-origins game.example.org:$site_port#")"
t_check "the guide's relay command line (with the test's ports and the page's origin) is what runs" bash -c '[ "$(grep -o "127.0.0.1:0" <<<"$1" | wc -l)" = 3 ] && grep -q -- "-origins game.example.org:$2" <<<"$1"' _ "$cmd" "$site_port"
le="$work/letsencrypt/live/game.example.org"
if [ "$tls" = 1 ]; then
	# the site's certificate, in Let's Encrypt's layout; the relay's copy (deploy.md's renewal hook) is the same files
	mkdir -p "$le" "$work/vnet-relay-certs"
	openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=game.example.org \
		-addext subjectAltName=DNS:game.example.org -keyout "$le/privkey.pem" -out "$le/fullchain.pem" > /dev/null 2>&1
	chmod 644 "$le"/*.pem
	install -m 644 "$le/fullchain.pem" "$le/privkey.pem" "$work/vnet-relay-certs/"
	spki="$(openssl x509 -in "$le/fullchain.pem" -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64)"
	wt="$(blk relay-wt | sed -e "s#-wt :443#-wt 127.0.0.1:$site_port#" -e "s#/etc/vnet-relay/certs/#$work/vnet-relay-certs/#g")"
	t_check "the guide's WebTransport flags name the certificate's copy and port 443" bash -c 'grep -q -- "-wt :443 " <<<"$1" && grep -q -- "-wt-cert /etc/vnet-relay/certs/fullchain.pem" <<<"$1" && grep -q -- "-wt-key /etc/vnet-relay/certs/privkey.pem" <<<"$1"' _ "$(blk relay-wt)"
	cmd="$cmd $wt"
fi
bash -c "exec $cmd" > "$work/relay.log" 2>&1 &
t_pids+=($!)
relay_log="$work/relay.log"
t_wait_for "$relay_log" '^LISTEN ' 10
line="$(grep '^LISTEN ' "$relay_log" | head -1)"
relay_udp="$(sed -n 's/^LISTEN udp=[^ ]*:\([0-9][0-9]*\) .*/\1/p' <<<"$line")"
relay_http="$(sed -n 's/.* http=[^ ]*:\([0-9][0-9]*\).*/\1/p' <<<"$line")"
relay_stats="$(sed -n 's/.* stats=[^ ]*:\([0-9][0-9]*\).*/\1/p' <<<"$line")"
t_check "the relay is up (UDP $relay_udp, HTTP $relay_http, stats $relay_stats)" test -n "$relay_udp" -a -n "$relay_http" -a -n "$relay_stats"
[ "$tls" = 1 ] && t_check "the relay serves WebTransport on UDP $site_port with the certificate files" grep -q " wt=127.0.0.1:$site_port" <<<"$line"
[ -n "$relay_http" ] || { cat "$relay_log" >&2; t_result; }

# ---- 4. config.js of the deployed copy ----------------------------------------------------------------------------------
t_note "config.js"
relay_url="ws://game.example.org:$relay_http/vnet"	# the page's relay: the relay itself, or the server's /vnet (wss)
[ "$tls" = 1 ] && relay_url="wss://game.example.org:$site_port/vnet"
run_block config "s#/var/www/openomf#$site#g" "s#sudo ##g" "s#wss://game\.example\.org/vnet#$relay_url#g" > "$work/config.out" 2>&1
t_check "the guide's config.js edit succeeds" test $? -eq 0
t_check "the served copy now names the relay" grep -q "^ *relay: '$relay_url'," "$site/config.js"
t_check "testMode is still false in the served copy" grep -Eq 'testMode: *false' "$site/config.js"
cp "$site/config.js" "$work/config.js.before"
run_block config "s#/var/www/openomf#$site#g" "s#sudo ##g" "s#wss://game\.example\.org/vnet#$relay_url#g" > "$work/config2.out" 2>&1
t_check "the guide's config.js edit run a second time changes nothing (idempotent)" cmp -s "$site/config.js" "$work/config.js.before"
t_check "the repository's template is untouched (relay: '')" grep -Eq "^ *relay: ''" "$root/web/config.js"

# ---- 5. the web server --------------------------------------------------------------------------------------------------
http_port="$(free_tcp)"	# the plain-HTTP port (redirects, the CA's challenge files) of the TLS servers
mkdir -p "$site/.well-known/acme-challenge"; echo "token-$RANDOM.thumbprint" > "$site/.well-known/acme-challenge/tok"
acme_ok() { [ "$(curl -s --noproxy '*' -H 'Host: game.example.org' "http://127.0.0.1:$http_port/.well-known/acme-challenge/tok")" = "$(cat "$site/.well-known/acme-challenge/tok")" ]; }
server_pid=""
errlog=""
up() { for i in $(seq 1 100); do curl -sk --noproxy '*' -o /dev/null "$@" && return 0; sleep 0.1; done; return 1; }
case "$server" in
static)
	t_note "static server (the guide's local trial)"
	text="$(blk local-trial | sed -e "s#/var/www/openomf#$site#g" -e "s#8000#$site_port#g")"
	bash -c "$text" > "$work/static.log" 2>&1 &
	server_pid=$!; t_pids+=($server_pid)
	up "http://127.0.0.1:$site_port/index.html"
	t_check "the plain static server serves the site" curl -sf --noproxy '*' -o /dev/null "http://127.0.0.1:$site_port/index.html" ;;
apache)
	t_note "Apache ($("$httpd" -v | head -1 | sed 's/^Server version: //'))"
	a="$work/httpd"		# ServerRoot, in Arch's layout: conf/, conf/extra/, modules/, logs/, run/
	mkdir -p "$a/conf/extra" "$a/logs" "$a/run" "$a/srv-http"
	for m in /usr/lib/apache2/modules /usr/lib/httpd/modules /usr/lib64/httpd/modules; do [ -d "$m" ] && { ln -s "$m" "$a/modules"; break; }; done
	[ -e "$a/modules" ] || { echo "check-deploy.sh: no Apache modules directory found" >&2; exit 2; }
	printf 'text/html\t\t\thtml htm\napplication/javascript\tjs\ntext/css\t\t\tcss\ntext/plain\t\t\ttxt\napplication/zip\t\t\tzip\n' > "$a/conf/mime.types"	# no wasm, woff2 or svg: the guide must say them
	echo "<html>the server's default root</html>" > "$a/srv-http/index.html"
	mkconf() {	# FILE with-ssl(0/1): the test's httpd.conf, with the HTTPS file included or not
	{
		echo "# The test's small httpd.conf in Arch's layout (not Arch's full default file)."
		echo "ServerRoot \"$a\""
		echo "Listen 127.0.0.1:$http_port"
		builtin="$("$httpd" -l)"	# Arch's httpd loads these as shared modules; Debian's has some built in
		for m in mpm_event authz_core log_config dir autoindex; do grep -q "mod_$m.c" <<<"$builtin" || echo "LoadModule ${m}_module modules/mod_$m.so"; done
		blk apache-modules
		echo "PidFile \"$a/run/httpd-$2.pid\""
		echo "DefaultRuntimeDir \"$a/run\""
		echo "ErrorLog \"$a/logs/error_log\""
		echo "LogLevel warn"
		echo "TypesConfig \"$a/conf/mime.types\""
		echo "ServerName game.example.org"
		echo "<Directory />"
		echo "    AllowOverride none"
		echo "    Require all denied"
		echo "</Directory>"
		echo "DocumentRoot \"$a/srv-http\""
		echo "# as Arch's default: only /srv/http (here srv-http) is granted, with listings on"
		echo "<Directory \"$a/srv-http\">"
		echo "    Options Indexes FollowSymLinks"
		echo "    AllowOverride none"
		echo "    Require all granted"
		echo "</Directory>"
		echo "# an admin's broad Options (no Require: access to the site must come from the guide), which the guide must keep off listings"
		echo "<Directory \"$work\">"
		echo "    Options Indexes FollowSymLinks"
		echo "</Directory>"
		echo "DirectoryIndex index.html"
		echo "Include conf/extra/openomf.conf"
		[ "$2" = 1 ] && echo "Include conf/extra/openomf-ssl.conf"
	} > "$1"
	}
	# the guide's blocks: only the ports, the paths and the relay's port are replaced
	blk apache-site | sed -e "s#\*:80>#127.0.0.1:$http_port>#" -e "s#/var/www/openomf#$site#g" \
		-e "s#https://game\.example\.org%#https://game.example.org:$site_port%#" > "$a/conf/extra/openomf.conf"
	blk apache-site-ssl | sed -e "s#^Listen 443#Listen 127.0.0.1:$site_port#" -e "s#\*:443>#127.0.0.1:$site_port>#" -e "s#/var/www/openomf#$site#g" \
		-e "s#/etc/letsencrypt/live/game\.example\.org/#$le/#g" -e "s#/run/httpd/#$a/run/#g" \
		-e "s#127\.0\.0\.1:8080/vnet#127.0.0.1:$relay_http/vnet#g" > "$a/conf/extra/openomf-ssl.conf"
	t_check "the substitutions changed only what they should (ports, paths, the relay's port)" \
		bash -c 'grep -q "<VirtualHost 127.0.0.1:$1>" "$3" && grep -q "https://game.example.org:$2%{REQUEST_URI}" "$3" && grep -q "ProxyPass  *\/vnet http://127.0.0.1:$4/vnet upgrade=websocket" "$5"' _ "$http_port" "$site_port" "$a/conf/extra/openomf.conf" "$relay_http" "$a/conf/extra/openomf-ssl.conf"
	mkconf "$a/conf/httpd-80.conf" 0; mkconf "$a/conf/httpd.conf" 1
	chown -R nobody "$a/run" "$a/logs"
	nobody_gid="$(id -g nobody)"
	apache_run() { local c="$1"; shift; setpriv --reuid=nobody --regid="$nobody_gid" --clear-groups "$httpd" -f "$a/conf/$c" "$@"; }
	# the guide's order: Apache first runs with the port-80 file alone (no certificate yet), where certbot gets one
	apache_run httpd-80.conf -DFOREGROUND > "$work/apache80.out" 2>&1 &
	a80=$!; t_pids+=($a80)
	for i in $(seq 1 100); do [ -f "$a/run/httpd-0.pid" ] && break; sleep 0.1; done
	t_check "with the port-80 file alone, the CA's challenge file is served (200, its exact content: certbot's webroot step)" acme_ok
	kill "$(cat "$a/run/httpd-0.pid")"; wait "$a80" 2> /dev/null; for i in $(seq 1 100); do curl -s --noproxy '*' -o /dev/null "http://127.0.0.1:$http_port/" || break; sleep 0.1; done
	t="$(apache_run httpd.conf -t 2>&1)"
	echo "$t" | sed 's/^/    /'
	t_check "configtest of the guide's modules and both site files: Syntax OK" grep -q "Syntax OK" <<<"$t"
	apache_run httpd.conf -DFOREGROUND > "$work/apache.out" 2>&1 &
	server_pid=$!; t_pids+=($server_pid)
	errlog="$a/logs/error_log" ;;
nginx)
	t_note "nginx ($(nginx -v 2>&1 | sed 's/^nginx version: //'))"
	n="$work/nginx"
	mkdir -p "$n/tmp"
	# (the guide's IPv6 lines go: the test listens on 127.0.0.1 only)
	blk nginx-site | sed -e '/listen \[::\]/d' -e "s#listen 80;#listen 127.0.0.1:$http_port;#" -e "s#listen 443 ssl;#listen 127.0.0.1:$site_port ssl;#" \
		-e "s#/var/www/openomf#$site#g" -e "s#/etc/letsencrypt/live/game\.example\.org/#$le/#g" \
		-e "s#https://game\.example\.org\$request_uri#https://game.example.org:$site_port\$request_uri#" \
		-e "s#proxy_pass http://127\.0\.0\.1:8080;#proxy_pass http://127.0.0.1:$relay_http;#" > "$n/openomf.conf"
	t_check "the substitutions changed only what they should (ports, paths, the relay's port)" \
		bash -c 'grep -q "listen 127.0.0.1:$1;" "$3" && grep -q "listen 127.0.0.1:$2 ssl;" "$3" && grep -q "proxy_pass http://127.0.0.1:$4;" "$3" && grep -q "return 301 https://game.example.org:$2\$request_uri" "$3"' _ "$http_port" "$site_port" "$n/openomf.conf" "$relay_http"
	mime=/etc/nginx/mime.types
	[ -f "$mime" ] || mime="$(dirname "$(nginx -V 2>&1 | sed -n 's/.*--conf-path=\([^ ]*\).*/\1/p')")/mime.types"
	cat > "$n/nginx.conf" <<-EOF
		# The test's small nginx.conf: a stock one's http block (mime.types, sendfile), the guide's site included.
		daemon off;
		worker_processes 1;
		user nobody $(id -gn nobody);
		pid $n/nginx.pid;
		error_log $n/error.log warn;
		events { worker_connections 256; }
		http {
		    include $mime;
		    default_type application/octet-stream;
		    sendfile on;
		    access_log off;
		    client_body_temp_path $n/tmp/body;
		    proxy_temp_path $n/tmp/proxy;
		    fastcgi_temp_path $n/tmp/fastcgi;
		    uwsgi_temp_path $n/tmp/uwsgi;
		    scgi_temp_path $n/tmp/scgi;
		    include $n/openomf.conf;
		}
	EOF
	t="$(nginx -t -c "$n/nginx.conf" 2>&1)"
	echo "$t" | sed 's/^/    /'
	t_check "nginx -t accepts the guide's site block" grep -q "test is successful" <<<"$t"
	nginx -c "$n/nginx.conf" > "$work/nginx.out" 2>&1 &
	server_pid=$!; t_pids+=($server_pid)
	errlog="$n/error.log" ;;
caddy)
	t_note "Caddy ($(caddy version | cut -d' ' -f1))"
	c="$work/caddy"
	mkdir -p "$c/home"
	# the guide's Caddyfile; added only: the test's ports, no admin endpoint, 127.0.0.1, and the certificate's files
	# instead of Let's Encrypt (the one line after the site's address)
	blk caddyfile | sed -e "1s#^{#{\n    admin off\n    http_port $http_port\n    https_port $site_port\n    default_bind 127.0.0.1#" \
		-e "s#^game\.example\.org {#game.example.org {\n    tls $le/fullchain.pem $le/privkey.pem#" \
		-e "s#/var/www/openomf#$site#g" -e "s#127\.0\.0\.1:8080#127.0.0.1:$relay_http#" > "$c/Caddyfile"
	t_check "the substitutions changed only what they should (ports, paths, the certificate, the relay's port)" \
		bash -c 'grep -q "https_port $1" "$2" && grep -q "tls $3/fullchain.pem" "$2" && grep -q "reverse_proxy /vnet 127.0.0.1:$4" "$2" && grep -q "protocols h1 h2" "$2"' _ "$site_port" "$c/Caddyfile" "$le" "$relay_http"
	t="$(HOME="$c/home" XDG_DATA_HOME="$c/home" XDG_CONFIG_HOME="$c/home" caddy validate --config "$c/Caddyfile" --adapter caddyfile 2>&1)"
	echo "$t" | grep -v '^{' | sed 's/^/    /'
	t_check "caddy validate accepts the guide's Caddyfile" grep -q "Valid configuration" <<<"$t"
	HOME="$c/home" XDG_DATA_HOME="$c/home" XDG_CONFIG_HOME="$c/home" caddy run --config "$c/Caddyfile" --adapter caddyfile > "$work/caddy.log" 2>&1 &
	server_pid=$!; t_pids+=($server_pid)
	errlog="$work/caddy.log" ;;
esac
if [ "$tls" = 1 ]; then
	# by its name (SNI and Host): Caddy has a certificate for game.example.org only, and answers nothing for 127.0.0.1
	up "https://game.example.org:$site_port/index.html" --resolve "game.example.org:$site_port:127.0.0.1"
	t_check "$server is up (https on 127.0.0.1:$site_port, http on $http_port)" curl -skf --noproxy '*' --resolve "game.example.org:$site_port:127.0.0.1" -o /dev/null "https://game.example.org:$site_port/index.html"
	curl -skf --noproxy '*' --resolve "game.example.org:$site_port:127.0.0.1" -o /dev/null "https://game.example.org:$site_port/index.html" || { cat "$work"/*.out "$errlog" 2> /dev/null | tail -30 >&2; t_result; }
fi

# ---- 6. the guide's checks ----------------------------------------------------------------------------------------------
t_note "curl checks"
site_url() { if [ "$tls" = 1 ]; then echo "https://$1:$site_port/"; else echo "http://$1:$site_port/"; fi; }
if [ "$tls" = 1 ]; then
	# through the server: the guide's own URLs with the test's port; curl maps the host name and accepts the test's certificate
	run_block curl-checks "s#Origin: https://game\.example\.org#Origin: https://game.example.org:$site_port#g" "s#https://game\.example\.org/#https://game.example.org:$site_port/#g" \
		"s#^curl #curl -k --noproxy '*' --resolve game.example.org:$site_port:127.0.0.1 #" > "$work/curl.out" 2>&1
else
	run_block curl-checks "s#https://game\.example\.org/vnet#http://127.0.0.1:$relay_http/vnet#g" "s#Origin: https://game\.example\.org#Origin: http://game.example.org:$site_port#g" \
		"s#https://game\.example\.org/#http://127.0.0.1:$site_port/#g" "s#^curl #curl --noproxy '*' #" > "$work/curl.out" 2>&1
fi
t_check "the guide's curl checks run" test $? -eq 0
t_check "openomf.wasm is served as application/wasm" grep -qi '^content-type: application/wasm' "$work/curl.out"
t_check "config.js shows the relay and testMode false" bash -c "grep -q \"relay: '$relay_url'\" \"\$1\" && grep -q 'testMode: false' \"\$1\"" _ "$work/curl.out"
t_check "MANIFEST.txt is served and names the version" grep -q "^OpenOMF, browser port: static site, version $version" "$work/curl.out"
t_check "the relay accepts the page's origin (101 Switching Protocols)" grep -q '^HTTP/1.1 101 ' "$work/curl.out"
t_check "the relay refuses another site's origin (403)" grep -q '^HTTP/1.1 403 ' "$work/curl.out"
t_check "the relay's /healthz answers ok" bash -c '[ "$(curl -s --noproxy "*" "http://127.0.0.1:$1/healthz")" = ok ]' _ "$relay_http"
t_check "the relay's /stats answers on its own private port, not on the public one" bash -c 'curl -sf --noproxy "*" "http://127.0.0.1:$1/stats" | grep -q "\"rooms\"" && ! curl -sf --noproxy "*" "http://127.0.0.1:$2/stats" | grep -q "\"rooms\""' _ "$relay_stats" "$relay_http"

if [ "$tls" = 1 ]; then
	t_note "$server: headers, redirect, listings, UDP"
	base="$(site_url game.example.org)"
	hc() { curl -sk --noproxy "*" --resolve "game.example.org:$site_port:127.0.0.1" "$@"; }
	hdr() { hc -sI -H 'Accept-Encoding: gzip' "$base$1" | tr -d '\r'; }
	declare -A H
	for f in openomf.wasm openomf.js openomf.data index.html config.js page.css openomf-assets.zip fonts/chakra-petch-regular.woff2 favicon.svg; do H[$f]="$(hdr "$f")"; done
	ct() { grep -i '^content-type:' <<<"${H[$1]}" | head -1 | sed 's/^[^:]*: *//;s/;.*//'; }
	enc() { grep -qi '^content-encoding: \(gzip\|zstd\|br\)' <<<"${H[$1]}"; }
	cc() { grep -i '^cache-control:' <<<"${H[$1]}" | head -1 | sed 's/^[^:]*: *//'; }
	t_check "openomf.wasm: application/wasm, compressed, no-cache" bash -c '[ "$1" = application/wasm ] && [ "$2" = 0 ] && [ "$3" = no-cache ]' _ "$(ct openomf.wasm)" "$(enc openomf.wasm; echo $?)" "$(cc openomf.wasm)"
	t_check "openomf.js ($(ct openomf.js)): JavaScript, compressed, no-cache" bash -c 'grep -Eq "^(text|application)/javascript$" <<<"$1" && [ "$2" = 0 ] && [ "$3" = no-cache ]' _ "$(ct openomf.js)" "$(enc openomf.js; echo $?)" "$(cc openomf.js)"
	t_check "index.html, config.js and page.css: compressed and no-cache" bash -c '[ "$1$2$3" = 000 ] && [ "$4" = no-cache ] && [ "$5" = no-cache ] && [ "$6" = no-cache ]' _ \
		"$(enc index.html; echo $?)" "$(enc config.js; echo $?)" "$(enc page.css; echo $?)" "$(cc index.html)" "$(cc config.js)" "$(cc page.css)"
	t_check "openomf.data ($(ct openomf.data)): compressed, no-cache" bash -c '[ "$1" = no-cache ] && [ "$2" = 0 ]' _ "$(cc openomf.data)" "$(enc openomf.data; echo $?)"
	t_check "the fonts are font/woff2 and the icon image/svg+xml" bash -c '[ "$1" = font/woff2 ] && [ "$2" = image/svg+xml ]' _ "$(ct fonts/chakra-petch-regular.woff2)" "$(ct favicon.svg)"
	if [ "$server" = caddy ]; then
		t_check "the game data: not compressed, no-cache (the Caddyfile's one header)" bash -c '[ "$1" = 1 ] && [ "$2" = no-cache ]' _ "$(enc openomf-assets.zip; echo $?)" "$(cc openomf-assets.zip)"
	else
		t_check "the game data: max-age=86400 (not no-cache), not compressed" bash -c '[ "$1" = "public, max-age=86400" ] && [ "$2" = 1 ]' _ "$(cc openomf-assets.zip)" "$(enc openomf-assets.zip; echo $?)"
	fi
	t_check "no Cross-Origin-Opener-Policy or Cross-Origin-Embedder-Policy on any file" bash -c '! grep -qi "^cross-origin-" <<<"$1"' _ "$(printf '%s\n' "${H[@]}")"
	t_check "the compressed openomf.wasm is the whole file (decompressed: the site's bytes)" bash -c '[ "$(curl -sk --noproxy "*" --compressed --resolve "game.example.org:$1:127.0.0.1" "https://game.example.org:$1/openomf.wasm" | cmp - "$2/openomf.wasm" && echo same)" = same ]' _ "$site_port" "$site"
	code="$(hc -o "$work/listing.out" -w '%{http_code}' "${base}fonts/")"
	t_check "no directory listing: /fonts/ (a directory without an index) answers $code, not a listing" bash -c '{ [ "$1" = 403 ] || [ "$1" = 404 ]; } && ! grep -qiE "index of|chakra-petch" "$2"' _ "$code" "$work/listing.out"
	R_http="$(curl -s --noproxy "*" -o /dev/null -D - -H 'Host: game.example.org' "http://127.0.0.1:$http_port/index.html?x=1" | tr -d '\r')"
	# Caddy's automatic redirect always names the standard port (443), whatever https_port says: right on a real
	# server, so here it may leave the test's port out
	rport=":$site_port"; [ "$server" = caddy ] && rport="(:$site_port)?"
	t_check "the plain port redirects to https (30x, Location with the page's host name and path)" bash -c 'grep -Eq "^HTTP/1.1 30[18]" <<<"$1" && grep -Eqi "^location: https://game\.example\.org$2/index\.html\?x=1" <<<"$1"' _ "$R_http" "$rport"
	if [ "$server" != caddy ]; then	# Caddy redirects only names it serves, and gets its certificates itself
		R_evil="$(curl -s --noproxy "*" -o /dev/null -D - -H 'Host: evil.example.net' "http://127.0.0.1:$http_port/p" | tr -d '\r')"
		t_check "the redirect ignores a foreign Host header (it goes to the page's own host name)" grep -qi "^location: https://game.example.org:$site_port/p" <<<"$R_evil"
		t_check "the plain port serves the CA's challenge file as 200 with its exact content, not redirected (renewals)" acme_ok
	fi
	t_check "a request that brings its own X-Forwarded-For still reaches the relay (101)" bash -c 'curl -sik --noproxy "*" --resolve "game.example.org:$1:127.0.0.1" --http1.1 -N --max-time 3 "https://game.example.org:$1/vnet" -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" -H "Origin: https://game.example.org:$1" -H "X-Forwarded-For: 203.0.113.9" | head -1 | grep -q "^HTTP/1.1 101"' _ "$site_port"
	# The proxy must replace (or append to) a client's X-Forwarded-For, never pass it through as the last entry: the
	# relay counts players by that entry. 32 WebSockets that never enter a room, each with its own forged address,
	# then a 33rd: if the proxy did its job they all count as 127.0.0.1, and the 33rd is over the relay's cap of
	# pending WebSockets per address (-max-pending-ws-per-ip, 32) and refused with 503. A proxy that passed the
	# forged addresses on would get 101 for all 33.
	xff_try() { curl -sik --noproxy "*" --resolve "game.example.org:$site_port:127.0.0.1" --http1.1 -N --max-time "$2" \
		"https://game.example.org:$site_port/vnet" -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" \
		-H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" -H "Origin: https://game.example.org:$site_port" -H "X-Forwarded-For: $1" | head -1 | tr -d '\r'; }
	xff_pids=()
	for i in $(seq 1 32); do xff_try "198.51.100.$i" 6 > "$work/xff-$i.out" & xff_pids+=($!); done
	sleep 2
	xff_last="$(xff_try 198.51.100.200 3)"
	wait "${xff_pids[@]}" 2> /dev/null || true	# (curl writes what it got when it ends, at --max-time)
	xff_open="$(cat "$work"/xff-*.out 2> /dev/null | grep -c '^HTTP/1.1 101' || true)"
	t_check "a forged X-Forwarded-For does not get through the proxy (32 held open: $xff_open answered 101; the 33rd: ${xff_last:-nothing})" \
		bash -c '[ "$1" = 32 ] && grep -q "^HTTP/1.1 503" <<<"$2"' _ "$xff_open" "$xff_last"
	# the relay lets go of them (the next checks and the pages need their own pending slots)
	t_check "the relay closed those WebSockets again" bash -c 'for i in $(seq 1 100); do curl -s --noproxy "*" "http://127.0.0.1:$1/stats" | grep -q "\"websockets\":0," && exit 0; sleep 0.2; done; exit 1' _ "$relay_stats"
	# no UDP socket in any of the server's processes: no HTTP/3, so the page's port (443 on a real site) stays free for the relay's -wt
	held="$(sockets_of $(t_descendants "$server_pid"))"
	echo "    $server's sockets: $held"
	t_check "$server holds no UDP socket (no HTTP/3: UDP 443 is free for the relay's -wt), and does listen on TCP" bash -c '[ "$(sed "s/ .*//" <<<"$1")" = udp=0 ] && ! grep -q "tcp_listen=0" <<<"$1"' _ "$held"
fi

# ---- 7. the native package, as section 5 unpacks it -----------------------------------------------------------------------
t_note "native package"
mkdir -p "$work/native"
( cd "$work/native" && run_block native-unpack "s#openomf-browser-linux-x86_64-VERSION\.tar\.gz#$native_tar#" "s#cd openomf-browser-linux-x86_64-VERSION#cd $native_name#" ) > "$work/native-unpack.out" 2>&1
t_check "the guide's native unpack lines succeed (sha256sum -c accepts every file)" test $? -eq 0
"$work/native/$native_name/openomf" --version > "$work/native-version.out" 2>&1
t_check "the unpacked game runs and prints its version ($(head -1 "$work/native-version.out"))" grep -q "^OpenOMF v" "$work/native-version.out"
nline="$(blk native-join | head -1 | sed -e 's/ *#.*$//')"
t_check "the guide's native join line is ./openomf --relay HOST:7777 --connect room:CODE" grep -Eq '^\./openomf --relay game\.example\.org:7777 --connect room:CODE$' <<<"$nline"
nargs="$(sed -e 's#^\./openomf ##' -e "s#game\.example\.org:7777#127.0.0.1:$relay_udp#" -e 's#room:CODE#room:@CODE@#' <<<"$nline" | tr ' ' '\n' | grep -v '^$' |
	node -e 'console.log(JSON.stringify(require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean)))')"

# ---- 8. the pages: host, join by the invite link, fight; a native player joins ---------------------------------------
t_note "browser: host and join through the deployed site"
via="Over WebSocket"; [ "$tls" = 1 ] && via="Over WebTransport"
RELAY_STATS="http://127.0.0.1:$relay_stats/stats" SITE="$(site_url game.example.org)" SPKI="${spki:-}" EXPECT_VIA="$via" NATIVE_DIR="$work/native/$native_name" NATIVE_ARGS="$nargs" \
	node "$root/tests/deploy/deploy.js" > "$work/deploy-js.out" 2>&1 < /dev/null
rc=$?
cat "$work/deploy-js.out"
t_check "the browser checks (tests/deploy/deploy.js) pass" test "$rc" -eq 0
t_check "the relay saw rooms made, and every one closed again (its log, -v: \"room CODE created\", \"room CODE closed\")" \
	bash -c 'grep -Eq "room [A-Z0-9]{6} created" "$1" || exit 1
		# a room closes once its last member is gone: the native game was stopped without leaving, so its session
		# times out first (15 s)
		for i in $(seq 1 150); do [ "$(grep -Ec "room [A-Z0-9]{6} closed" "$1")" -ge "$(grep -Ec "room [A-Z0-9]{6} created" "$1")" ] && exit 0; sleep 0.2; done
		exit 1' _ "$relay_log"
stats="$(curl -s --noproxy '*' "http://127.0.0.1:$relay_stats/stats")"
# (the drops during the fight are deploy.js's check; after the pages closed, datagrams still on their way to them may
# count as WebTransport drops, so only the limits and the WebSocket queues are checked here)
t_check "the relay forwarded the games' data and refused nothing by its limits over the whole run (/stats: data_forwarded > 0; rate_limited and ws_queue_drops 0)" \
	node -e 'const s = JSON.parse(process.argv[1]); process.exit(s.data_forwarded > 0 && s.rate_limited === 0 && s.ws_queue_drops === 0 ? 0 : 1)' "$stats"
node -e 'const s = JSON.parse(process.argv[1]); console.log("    /stats: " + Object.keys(s).filter((k) => /drop|rate_limited|forwarded|refused|rooms_|sessions_/.test(k)).map((k) => k + "=" + s[k]).join(" "))' "$stats"
t_check "the relay's WebSocket and WebTransport counts returned to zero after the pages closed" bash -c 'for i in $(seq 1 100); do curl -s --noproxy "*" "http://127.0.0.1:$1/stats" | grep -q "\"websockets\":0,\"webtransports\":0" && exit 0; sleep 0.2; done; exit 1' _ "$relay_stats"
if [ -n "$errlog" ]; then
	case "$server" in
		caddy) bad="$(grep -E '"level":"(error|fatal|panic)"' "$errlog" | head -5)" ;;
		# the test's own probe of /fonts/ (no listing) is logged as an error by nginx and Apache; nothing else may be
		*) bad="$(grep -E '\[(error|crit|alert|emerg)\]' "$errlog" | grep -vE '(directory index of "[^"]*/fonts/" is forbidden|Cannot serve directory [^ ]*/fonts/)' | head -5)" ;;
	esac
	t_check "$server's error log has no error-level lines" test -z "$bad"
	[ -z "$bad" ] || echo "$bad" | sed 's/^/    /'
fi

t_result
