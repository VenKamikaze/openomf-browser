# Deploying the browser game and the relay

This guide puts the browser build of OpenOMF on a web server, connects it to a vnet relay for online fights, and
gives native players a build that joins the same rooms. It is followed end to end by
`tests/deploy/check-deploy.sh`, once with each web server below (what that does, and what it could not check, is at
the [end](#what-was-checked-where)). Commands are for a Linux server; nothing in the site itself depends on the web
server, the operating system or a directory name.

Placeholders used throughout (replace them with your own):

| Placeholder | Meaning |
|---|---|
| `game.example.org` | the public host name of the site (and, in the layout below, of the relay too) |
| `/var/www/openomf` | the directory the site is served from |
| `relay.example.org` | the relay's host name, when the relay is on another machine (the shared relay, say) |
| `VERSION` | the release's version, in the package names (section 1) |

No relay address, host name or domain is built into the game or the page: **the relay comes only from the deployed
`config.js`** (section 3), and for native players from their own `--relay` or `net_relay_udp`. A site with no relay in
`config.js` offers single player and nothing online.

## The layout

```
browser ──HTTPS (TCP 443)──▶ web server ──▶ /var/www/openomf   the page, the game, the game data
        ──WSS   (TCP 443)──▶ web server ──▶ /vnet ──▶ relay 127.0.0.1:8080   (WebSocket)
        ──QUIC  (UDP 443)───────────────────────────▶ relay :443             (WebTransport, optional: see below)
native  ──UDP 7777──────────────────────────────────▶ relay :7777
```

The web server serves static files and forwards `/vnet` to the relay (it holds the TLS certificate: a page served
over HTTPS may only open `wss://` connections). Everything else happens in the visitor's browser: the game data is
kept there, nothing is uploaded, no cookie is set.

**One relay can serve several games.** OpenOMF uses the same relay as the other browser ports (the decision is in
`PLAN.md`, section 0): if you already run one, skip to [An existing relay](#an-existing-relay) and only add this
site to its `-origins` list. Rooms of different games never mix (each room has its own code, and a game only joins
rooms by code).

### Ports to open

| Port | Protocol | For | Needed |
|---|---|---|---|
| 443 | TCP | the web server: the page, the data and the browsers' WebSocket (`/vnet`) | yes |
| 80 | TCP | the web server: the certificate's HTTP challenge and the redirect to HTTPS | if your CA needs it |
| 7777 | UDP | the relay: native players | only if native players are to join |
| 443 | UDP | the relay: WebTransport (HTTP/3) for browsers; **the web server must not use UDP 443 on that address** | no (see [WebTransport](#webtransport-optional)) |

Never open the relay's own HTTP (8080) or stats (8081) ports to the world: they stay on `127.0.0.1`.

## 1. Build the release

On your own computer (the browser build is WebAssembly and JavaScript, which runs the same everywhere; the native
build is for Linux on the machine's architecture). From a clone of the port's branch with its submodules (vnet and
ENet are `ext/vnet` and `ext/enet`; the repository's default branch is upstream's code, without the port):

```bash
git clone --recurse-submodules -b claudeai https://github.com/VenKamikaze/openomf-browser.git
cd openomf-browser
```

```bash
scripts/setup-emsdk.sh             # once: Emscripten 7.0.5 and CMake into build-deps/
scripts/build-wasm.sh              # the browser build, into build-web/site/ (it fetches the game data too)
scripts/build-native.sh --release  # the native game with vnet, into build-release/ (packages: building.md)
```

`doc/browser-port/building.md` has the details, the other builds and the tests. Then pack both:

<!-- check-deploy: package -->
```bash
scripts/package-release.sh
```

This writes two tarballs into `build/dist/`, each with a `.sha256` (the last two lines printed are their paths):

- `openomf-browser-site-VERSION.tar.gz`: the static site, for your web server;
- `openomf-browser-linux-x86_64-VERSION.tar.gz`: the native game, for native players ([section 5](#5-native-players)).

`VERSION` is `git describe --tags --always`, with `-dirty` when the working tree differs from the commit; `--version
NAME` sets it. `--site` or `--native` packs only one; `--out DIR`, `--site-dir DIR` and `--native-dir DIR` choose other
directories. The packages are reproducible: the same builds give the same bytes (`SOURCE_DATE_EPOCH` is the commit's
time unless you set it).

The site's tarball holds one directory with exactly what the site serves, and nothing else:

| File | About |
|---|---|
| `index.html`, `page.css`, `favicon.svg`, `fonts/` | the page, its two fonts (OFL, with their licences) |
| `page.js`, `data.js`, `ticker.js` | its scripts: start-up, host and join, the room console; the game data cache; the hidden-tab worker |
| `config.js` | the site's settings: the **template** with `relay: ''` and `testMode: false`; section 3 edits the deployed copy |
| `openomf.js`, `openomf.wasm`, `openomf.data` | the game (about 1.6 MB of wasm, 0.6 MB gzipped), and its packaged files: `openomf.bk`, the controller database, the language files, the shaders |
| `openomf-assets.zip` | One Must Fall 2097's game data (freeware, 6 MB), **unmodified**: [section 7](#7-game-data) |
| `LICENSE`, `licenses/`, `MANIFEST.txt`, `SHA256SUMS` | OpenOMF's licence (MIT), the licences of everything compiled in (vnet, ENet, SDL2, SDL2_mixer, libxmp, libpng, zlib, libconfuse, Emscripten, musl and the vendored code), what the package is (version, source commit) and a checksum of every file |

The script packs only a fixed list of page files from `web/` (the same list as the build's, checked) and refuses
anything else there; it refuses a page file that differs from the build's copy (a stale build), a `config.js` that,
when it is run, names a relay or has `testMode` on (it is evaluated, not searched for text), a game data archive
that is not the pinned one, and any symlink.

## 2. Put the files on the server

```bash
scp build/dist/openomf-browser-site-VERSION.tar.gz you@game.example.org:/tmp/       # then, on the server (this line is not run by the test):
```

<!-- check-deploy: unpack -->
```bash
sudo install -d /var/www/openomf
sudo tar -xzf /tmp/openomf-browser-site-VERSION.tar.gz --strip-components=1 --touch -C /var/www/openomf
cd /var/www/openomf && sha256sum -c SHA256SUMS
```

`sha256sum -c` prints `OK` for every file. `--touch` gives the files the time of the unpacking: the package's own
times are the commit's (so that it is reproducible), and two builds of the same commit would otherwise have equal
times, so a changed file of the same size could get the same `ETag` and a browser a `304` for it. To update later, unpack the new version over the old one (or into a fresh
directory and switch a symlink): the files must change together, because `openomf.js`, `openomf.wasm` and
`openomf.data` of different builds do not start together (the page says "The game files could not be loaded" or
"The game stopped", and a reload fixes it once all are new). Keep **your own `config.js`**: unpack to a scratch
directory and copy over everything but that file, or re-apply the edit of section 3 (the `sed` line is idempotent;
`diff` the new template against yours in case a field was added).

Nothing in the page needs to know its own URL path: it loads its files relatively, so any directory or sub-path
works (`https://game.example.org/games/openomf/`). The invite links it makes are its own address with `?room=CODE`.
The examples below serve it at the root.

### What the web server must do

- **Serve the files as they are**, from one directory, at the same relative paths. The page uses plain `fetch` for
  everything and sends no unusual request headers, so no CORS headers are needed for files on the same origin.
- **`Content-Type: application/wasm` for `.wasm`.** `openomf.wasm` is compiled while it downloads, which needs that
  type; with another one the browser falls back to a slower compile and logs "wasm streaming compile failed".
  JavaScript as `text/javascript`, CSS and HTML as usual, `.woff2` as `font/woff2`, `.svg` as `image/svg+xml`,
  `.data` and `.zip` as anything (`application/octet-stream` and `application/zip` are what servers guess).
- **No special headers.** The build uses no threads: no `Cross-Origin-Opener-Policy`, no
  `Cross-Origin-Embedder-Policy`, no `SharedArrayBuffer`.
- **Caching: `Cache-Control: no-cache` on the page's files.** The page, its scripts and the game's three files belong
  to one build and must never be mixed with an older copy; `no-cache` still lets the browser keep them and ask the
  server whether they changed (a `304` costs a few hundred bytes). The game data needs nothing: the page downloads
  `openomf-assets.zip` once, checks its size and SHA-256, and keeps it in the browser's own storage (IndexedDB)
  without the HTTP cache (`cache: 'no-store'`), so a returning visitor makes no request for it at all. Optionally
  `Cache-Control: public, max-age=86400` on it for other clients.
- **Compression** (gzip, or brotli/zstd where the server has them) for `.js`, `.wasm`, `.html`, `.css`, `.data`: it
  saves about two thirds of the game's transfer. Not for the zip, which is deflated already. The page takes the
  data's size from `config.js`, so its progress bar is right with or without `Content-Encoding`.
- **HTTPS** for a public site (the relay's `wss://`, WebTransport, the storage API, the clipboard and players' trust all
  need it). A plain `http://` site works for a LAN: [Without TLS](#without-tls).
- If you set a **Content-Security-Policy**: the page starts a worker from `ticker.js` (`worker-src 'self'`), loads its
  fonts from `fonts/` (`font-src 'self'`) and draws the arena backdrop on a canvas; WebAssembly needs
  `'wasm-unsafe-eval'` in `script-src`; and the relay must be in `connect-src` (`wss://HOST` and, for WebTransport,
  `https://HOST`, when it is not the page's own host). A full policy has not been tried: test yours.

### Any static server will do: a local trial

To see the page work before you set up a real server, with nothing but Python (this serves the plain files, on the
local machine only; `?test=1` works on it because it is a loopback address, as the test suite uses):

<!-- check-deploy: local-trial -->
```bash
cd /var/www/openomf && python3 -m http.server 8000 --bind 127.0.0.1
```

Python's server sends `application/wasm` for `.wasm`, no compression and no cache headers: fine for a trial, not for
a site. `tests/deploy/check-deploy.sh --server static` serves the package with exactly this.

### Caddy (TLS and certificates included)

`/etc/caddy/Caddyfile`; Caddy gets and renews the certificate by itself, serves `.wasm` as `application/wasm`, and
forwards `/vnet`. The `match` list is needed: the default list of types to compress of Caddy 2.6 (Ubuntu 24.04's) leaves out
`application/wasm` and `application/octet-stream` (the game and `openomf.data`); newer versions may compress `.wasm`
anyway, and the list does no harm there. Caddy names no type for `.data`, so the `@data` lines give it one, and
the `match` list then compresses it too. The first block turns **HTTP/3 off**: Caddy 2.6 and later serve HTTP/3 on UDP 443 by default, which
is the port the relay's WebTransport needs on the same address (a relay started with `-wt :443` then fails with
"address already in use", and the unit's `Restart=on-failure` loops). Leave that block out if the relay has no `-wt`
or its own address (see [WebTransport](#webtransport-optional)); browsers lose nothing by the page coming over HTTP/2:

<!-- check-deploy: caddyfile -->
```
{
    servers {
        protocols h1 h2
    }
}

game.example.org {
    root * /var/www/openomf
    encode zstd gzip {
        match {
            header Content-Type text/*
            header Content-Type application/javascript*
            header Content-Type application/wasm*
            header Content-Type application/octet-stream*
            header Content-Type image/svg+xml*
        }
    }
    header Cache-Control "no-cache"
    @data path *.data
    header @data Content-Type application/octet-stream
    reverse_proxy /vnet 127.0.0.1:8080
    file_server
}
```

Caddy sets `X-Forwarded-For` to the address it saw and ignores one the client sent (unless you configure
`trusted_proxies`), so the relay (`-trust-forwarded-for`) counts players correctly. `sudo systemctl reload caddy`
after an edit.

### nginx

With a certificate from your CA (the `ssl_certificate` lines), in `/etc/nginx/sites-available/openomf` (Debian,
Ubuntu; enable it with a link in `sites-enabled/`) or in `/etc/nginx/nginx.conf`'s `http` block (Arch). nginx refuses
the whole file while the certificate files do not exist yet, so the first time put in only the first `server` block,
reload, get the certificate (`sudo certbot certonly --webroot -w /var/www/openomf -d game.example.org`), then add the
second block and reload again:

<!-- check-deploy: nginx-site -->
```nginx
server {
    listen 80;
    listen [::]:80;
    server_name game.example.org;
    location /.well-known/acme-challenge/ { root /var/www/openomf; }
    location / { return 301 https://game.example.org$request_uri; }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name game.example.org;
    ssl_certificate     /etc/letsencrypt/live/game.example.org/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/game.example.org/privkey.pem;
    root /var/www/openomf;
    autoindex off;

    gzip on;
    gzip_types text/javascript application/javascript text/css application/wasm application/octet-stream;
    add_header Cache-Control "no-cache" always;
    location = /openomf-assets.zip { add_header Cache-Control "public, max-age=86400" always; }

    location /vnet {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header X-Forwarded-For $remote_addr;   # set, not appended: nothing the client sent gets through
        proxy_read_timeout 1h;
    }
}
```

Notes:

- The types come from the `include mime.types;` in the `http` block of a stock `nginx.conf`: nginx's own `mime.types`
  has `application/wasm` since 1.19.4 (check yours: `grep wasm /etc/nginx/mime.types`; add
  `application/wasm wasm;` there if it is missing).
- The redirect writes the host name out: a request's own `Host` header must not decide where it goes.
- Do not add `listen 443 quic` (HTTP/3) to this server if the relay serves WebTransport on the same address: both want
  UDP 443.
- `sudo nginx -t && sudo systemctl reload nginx` after an edit.

### Apache (Arch Linux)

The same things with Apache 2.4.58 or later (the WebSocket proxying needs 2.4.47, `DeflateAlterETag` 2.4.58), written for
Arch Linux: the `apache` package (`sudo pacman -S apache`), its configuration in `/etc/httpd/conf/`, the service
`httpd`, and Let's Encrypt's `certbot` for the certificate. On Debian and Ubuntu the package is `apache2`, the
configuration is in `/etc/apache2/` (a site file in `sites-available/`, enabled with `a2ensite`), the service is
`apache2`, and the modules below are switched on with `a2enmod mime filter deflate headers rewrite proxy proxy_http ssl
socache_shmcb` instead of the `LoadModule` lines. There, `a2enmod ssl` already gives you `Listen 443` (`ports.conf`) and
the TLS session cache (`ssl.conf`): leave `Listen 443` and `SSLSessionCache` out of the HTTPS block below, or Apache
will not start (`/run/httpd` does not exist there either).

**1. Modules.** In `/etc/httpd/conf/httpd.conf` make sure these are loaded (uncomment the lines; some are already,
and `mod_authz_core` and `mod_dir` are in Arch's default file). `mod_proxy_wstunnel` is not needed: `upgrade=websocket`
on `ProxyPass` does its job.

<!-- check-deploy: apache-modules -->
```apache
LoadModule mime_module modules/mod_mime.so
LoadModule filter_module modules/mod_filter.so
LoadModule deflate_module modules/mod_deflate.so
LoadModule headers_module modules/mod_headers.so
LoadModule rewrite_module modules/mod_rewrite.so
LoadModule proxy_module modules/mod_proxy.so
LoadModule proxy_http_module modules/mod_proxy_http.so
LoadModule ssl_module modules/mod_ssl.so
LoadModule socache_shmcb_module modules/mod_socache_shmcb.so
```

Then add `Include conf/extra/openomf.conf` and `Include conf/extra/openomf-ssl.conf` at the end of `httpd.conf`.
There are two files because the certificate has to be fetched while Apache already answers on port 80, and the
HTTPS virtual host cannot start before the certificate exists. The site's directory must be readable by the user
Apache runs as (`http` on Arch, `www-data` on Debian; the modes of the unpack step are enough).

**2. The port-80 virtual host**, `/etc/httpd/conf/extra/openomf.conf`: the redirect to HTTPS, except for the CA's
challenge files (if you have a `:80` virtual host already, put the three rewrite lines in it; the `<Directory>` below
stays as it is):

<!-- check-deploy: apache-site -->
```apache
<VirtualHost *:80>
    ServerName game.example.org
    DocumentRoot "/var/www/openomf"
    # Everything to HTTPS, except Let's Encrypt's challenge files. (The host name is written out:
    # a request's own Host header must not decide where the redirect goes.)
    RewriteEngine on
    RewriteCond %{REQUEST_URI} !^/\.well-known/acme-challenge/
    RewriteRule ^ https://game.example.org%{REQUEST_URI} [R=301,L]
</VirtualHost>

# The site's directory, for every virtual host: Arch's default file denies everything outside /srv/http, and a
# <Directory> inside a virtual host applies to that host only, so without this the challenge files of step 3
# (and of every renewal) get 403 on port 80.
<Directory "/var/www/openomf">
    Require all granted
    Options -Indexes
</Directory>
```

Start Apache with that file alone: `sudo apachectl configtest && sudo systemctl enable --now httpd` (do not include
`openomf-ssl.conf` yet).

**3. The certificate.** For a host that the internet can reach on TCP 80, certbot's webroot method gets a Let's Encrypt
certificate through the running Apache (`sudo pacman -S certbot`; with TCP 80 closed use certbot's DNS challenge):

```bash
sudo certbot certonly --webroot -w /var/www/openomf -d game.example.org      # not run by the test
sudo systemctl enable --now certbot-renew.timer      # the timer Arch's certbot package ships (`systemctl list-unit-files 'certbot*'`)
printf '#!/bin/sh\nsystemctl reload httpd\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/httpd.sh && sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/httpd.sh
```

(`certbot --apache`, with the `certbot-apache` package, also works and writes its own HTTPS virtual host; then take
the `<Directory>`, header and proxy lines of the next block into that one instead of including the file.) With the
certificate in place, the relay's WebTransport can use the same files; see [WebTransport](#webtransport-optional).

**4. The HTTPS virtual host**, `/etc/httpd/conf/extra/openomf-ssl.conf`, then `sudo apachectl configtest && sudo systemctl reload httpd`:

<!-- check-deploy: apache-site-ssl -->
```apache
Listen 443
# TLS session resumption, as Arch's conf/extra/httpd-ssl.conf sets it (leave it out if you include that file, and then
# also leave out "Listen 443")
SSLSessionCache "shmcb:/run/httpd/ssl_scache(512000)"

<VirtualHost *:443>
    ServerName game.example.org
    DocumentRoot "/var/www/openomf"
    SSLEngine on
    SSLCertificateFile    /etc/letsencrypt/live/game.example.org/fullchain.pem
    SSLCertificateKeyFile /etc/letsencrypt/live/game.example.org/privkey.pem

    # Keep the ETag of a compressed answer as it is, so that a browser revalidating a file gets "304 Not Modified"
    # instead of the whole file again (Apache 2.4.58 or later; allowed here, not in <Directory>).
    DeflateAlterETag NoChange

    <Directory "/var/www/openomf">
        Require all granted
        # No directory listings (a broader <Directory> of yours may turn them on).
        Options -Indexes
        AddType application/wasm .wasm
        AddType text/javascript .js
        AddType font/woff2 .woff2
        AddType image/svg+xml .svg
        AddType application/octet-stream .data
        AddOutputFilterByType DEFLATE text/html text/css text/javascript application/javascript application/wasm application/octet-stream
        # Revalidate on every load: the page, its scripts and the game's files are one build (unchanged files come
        # back as 304). No Cross-Origin-Opener/Embedder-Policy: the build needs none.
        Header set Cache-Control "no-cache"
        <Files "openomf-assets.zip">
            Header set Cache-Control "public, max-age=86400"
        </Files>
    </Directory>

    # The relay's WebSocket endpoint. mod_proxy adds the client's address to X-Forwarded-For after whatever the
    # client sent, and the relay (-trust-forwarded-for) reads the last entry, the one Apache wrote.
    ProxyRequests off
    ProxyPass        /vnet http://127.0.0.1:8080/vnet upgrade=websocket
    ProxyPassReverse /vnet http://127.0.0.1:8080/vnet
</VirtualHost>
```

Notes:

- Every file but the game data is `no-cache`, the `.wasm` included: a long `max-age` on `openomf.wasm` lets a browser
  keep an old game next to a new `openomf.js` after an update. (The `AddType` lines state the types that matter
  instead of trusting the distribution's `mime.types`, which has no `.data`; the zip is not compressed, it is deflated already.)
- `curl --http1.1` in [Check it](#6-check-it) matters when your Apache also speaks HTTP/2 (`Protocols h2 http/1.1`):
  a WebSocket upgrade is an HTTP/1.1 request, which browsers send for it.
- **UDP 443 and WebTransport.** Apache 2.4 has no HTTP/3, and `mod_http2` is TCP only, so Apache binds TCP 443 and
  nothing on UDP: the relay's `-wt :443` does not clash with it (the test checks that no Apache process holds a UDP
  socket). Do not put an HTTP/3-capable proxy or CDN agent on the same address.
- No `timeout=` is needed on `ProxyPass`: the relay pings every 5 seconds, so an idle connection stays open.
- The proxy lines are the only part the relay needs; for a relay on another machine put them in a virtual host of
  that machine's name (`relay.example.org`) and set `relay: 'wss://relay.example.org/vnet'` in `config.js`.

## 3. `config.js`: the relay, test mode

`config.js` is the one file you edit, **in the deployed directory**, never in `build-web/site` (a build overwrites
that one when `web/config.js` changes) and never in `web/config.js` (the template, which ships with `relay: ''`). Its
header comment explains every field. To turn online play on, give it the relay's WebSocket URL:

<!-- check-deploy: config -->
```bash
sudo sed -i "s#^\( *\)relay: '',#\1relay: 'wss://game.example.org/vnet',#" /var/www/openomf/config.js
grep -n "relay:\|testMode:" /var/www/openomf/config.js
```

- `relay`: `wss://HOST/vnet` for a relay behind TLS (the game then also tries WebTransport at `https://HOST/vnet` and
  uses the WebSocket when that fails), or `ws://HOST:PORT/vnet` on a plain-HTTP LAN. Lower-case scheme, at most 255
  characters. Empty: no online play; the start panel offers no Host or Join, and the game's START SERVER and CONNECT
  say there is no relay. When `relay` is set, **nothing in the page address can change it** (`relay=` parameters are
  ignored, even with `?test=1`), and the game has no setting for it: a link cannot send your visitors through someone
  else's relay. The relay's host does not need to be the page's: `relay: 'wss://relay.example.org/vnet'` for a relay
  on another machine (the shared one, say).
- `testMode` **must stay `false`**. With `true`, a link with `?test=1` turns on the page's test hooks on any host,
  among them `args=`, which hands the visitor's game any command line. With `false`, `?test=1` acts only on a page
  served from the machine itself (`localhost`, `127.x.x.x`, `::1`); on your site it does nothing, and the console says
  "?test=1 is ignored" once. Check it ([Check it](#6-check-it)).
- `layout`: `'page'` (the default) shows the picture inside the page, with its header, help and full-screen button.
  `'fill'` shows only the picture, as large as the window allows at 4:3, with the online status over its bottom edge
  while a room is open: for a kiosk, a TV or an app's web view that has its own full screen (the Android TV spike in
  `tools/android-tv-spike` sets it). With `?test=1` on a local page, `layout=fill` in the address tries it.
- `data.assets`: the game data archive the page downloads (`url`, relative to the page, and its pinned `size` and
  `sha256`). Leave it as it is: the page refuses any other file.

## 4. The relay

The relay is one static Go binary with no run-time dependencies, built from `ext/vnet/relay` (its `README.md` lists
every flag and limit; `ext/vnet/doco/relay-protocol.md` has the wire format). It makes no outbound connections and
needs no files. It forwards datagrams between the members of a room and knows nothing about the game.

### An existing relay

OpenOMF uses the same relay as the other browser ports. If one runs already:

1. Add this site's host to its `-origins` list (in its unit, `ExecStart=`), comma-separated **without spaces**:
   `-origins quake.example.org,game.example.org`. Then `sudo systemctl daemon-reload && sudo systemctl restart
   vnet-relay` (a restart ends the rooms in progress of every game on it: choose a quiet moment).
2. Set `relay` in this site's `config.js` to that relay's WebSocket URL (`wss://relay.example.org/vnet`).
3. Run the `curl` checks of [Check it](#6-check-it) with this site's `Origin`: `101` for it, `403` for another.
4. Tell native players its UDP address (`relay.example.org:7777`).

A fight is two players; the relay's default room size of 8 (`-max-members`) is fine for it. A third player who
joins a room on such a relay gets into the room but not the fight: the game then says "The room's host did not
answer." A relay with `-max-members 2` answers "That room is full." instead, but that applies to every game on it.

### Your own relay

Build it (Go 1.24 or later) on your computer, for the server's architecture, or on the server:

<!-- check-deploy: relay-build -->
```bash
scripts/build-relay.sh --out build/relay/vnet-relay
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -C ext/vnet/relay -trimpath -o "$PWD/build/relay/vnet-relay-linux-amd64" ./cmd/vnet-relay   # for another machine
```

Install it and give it its own user (these two commands change the system and are **not run by the test**):

```bash
sudo install -m 755 build/relay/vnet-relay /usr/local/bin/vnet-relay
sudo useradd --system --no-create-home --shell /usr/sbin/nologin vnet-relay
```

Then check that it runs (it prints one `LISTEN ...` line with the ports it bound; Ctrl+C stops it; the test runs this
line, from the build directory, for three seconds):

<!-- check-deploy: relay-trial -->
```bash
vnet-relay -udp 127.0.0.1:0 -http 127.0.0.1:0
```

### The service

`/etc/systemd/system/vnet-relay.service`:

<!-- check-deploy: relay-unit -->
```ini
[Unit]
Description=vnet relay (online games of the browser ports)
After=network-online.target
Wants=network-online.target

[Service]
User=vnet-relay
ExecStart=/usr/local/bin/vnet-relay \
    -udp :7777 \
    -http 127.0.0.1:8080 -trust-forwarded-for \
    -origins game.example.org \
    -stats 127.0.0.1:8081 \
    -v
Restart=on-failure
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6
RestrictNamespaces=yes
LockPersonality=yes
SystemCallFilter=@system-service

# Port 443 for -wt needs, in addition (see WebTransport below):
#   CapabilityBoundingSet=CAP_NET_BIND_SERVICE    (replacing the empty line above)
#   AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now vnet-relay      # not run by the test
```

The relay needs no capability, no files and no devices (it only reads its certificate files for `-wt`, and logs to
standard output, which systemd takes), so the unit gives it nothing: no capabilities, a read-only file system, only
IPv4 and IPv6 sockets and the ordinary system calls. The test cannot run systemd (see the end): it checks that the
unit has these lines and runs the relay with the unit's flags by hand. If the relay does not start under the unit,
`journalctl -u vnet-relay` says why; remove the `System*`/`Restrict*` lines one at a time to find which one your
system objects to.

What the flags do:

- `-udp :7777`: native players (UDP). For a browsers-only relay give `-udp ''`: leaving the flag out keeps the
  default, `:7777`.
- `-http 127.0.0.1:8080`: the WebSocket endpoint `/vnet` (and `/healthz`), on the loopback address: only the web
  server reaches it. `-trust-forwarded-for` makes the relay count players by the address the proxy saw (the proxy
  must set `X-Forwarded-For` itself, as the configurations above do; on a relay that is reachable directly, leave this
  flag out or anyone can claim any address).
- `-stats 127.0.0.1:8081`: `/stats` counters as JSON, private, off by default.
- `-origins game.example.org`: see below.
- `-v`: logs each room made and closed.
- The per-address and rate limits of the defaults (600 datagrams and 600 kB a second per player, among others) are
  above what a fight sends (the tests' fights never reach them); the relay's `README.md` lists them all if you expect
  many players behind one address.

### Making the relay usable only from your own sites

`-origins HOST[,HOST...]` lists the page hosts allowed to open a connection. The relay compares each WebSocket
(and WebTransport) request's `Origin` header with the list, **exactly, as `host` or `host:port`, ignoring case and the
scheme**, and answers anything else with `403 Forbidden`. A site on a non-standard port needs the port
(`-origins game.example.org:8443`); several sites are a comma-separated list **without spaces** (the relay splits on
commas and does not trim, so a space becomes part of the host). The default, `*`, allows every page.

What that does and does not give you:

- It stops **other websites' pages** from using your relay: a visitor's browser sets `Origin` and cannot be told to
  lie about it by a page.
- It is **not authentication**. A request with no `Origin` header (a script, `curl`, a native client) is let through;
  anyone who knows the address can still talk to the relay from outside a browser. So do not advertise it, and rely
  on the relay's limits (per-address caps, rate limits, `-max-rooms`) to bound what a stranger can do. The relay
  forwards datagrams only between members of the same room and holds no secrets.
- **The UDP port has no origin at all.** If only browsers should use the relay, do not open UDP 7777 (or give
  `-udp ''`); if native players are to join, open it, perhaps only to their addresses in the firewall. The UDP path is
  not encrypted (nor is OpenOMF's own direct IP play).
- The relay's host name is part of your page (`config.js`), so anyone who opens the page sees it. "Unadvertised"
  means not published, not secret.

### WebTransport (optional)

Browsers use WebTransport (HTTP/3 datagrams over QUIC) when the relay offers it, and fall back to the WebSocket
otherwise; the game works with either. WebTransport is better for fights: a lost packet does not hold up the ones
behind it, while over the WebSocket's TCP every input waits for a lost segment to be sent again, which rollback feels
as a stutter. It needs a TLS certificate for the relay's host name that the relay itself reads, and UDP 443 (or
another port) reachable. Start without it, add it when the rest works.

**UDP 443 has one owner per address.** The game takes the WebTransport address from the `wss://` URL in `config.js`
(the same host, port and path with `https://`: `wss://game.example.org/vnet` gives `https://game.example.org/vnet`,
UDP 443), and the page's host name usually has the web server on it, which may serve HTTP/3 on UDP 443 too. Choose
one of these, or the relay will not start ("address already in use") and the unit restarts it forever:

1. **The web server does not do HTTP/3 on that address.** Caddy: the global `servers { protocols h1 h2 }` block of the
   Caddyfile above. nginx: no `listen 443 quic` (the block above has none). Apache: nothing to do. Then the relay takes
   UDP 443.
2. **The relay has its own address.** Give the machine a second IP, or run the relay on another machine, bind `-wt` to
   that address (`-wt 203.0.113.7:443`), publish a second host name for it (`relay.example.org`) and put
   `relay: 'wss://relay.example.org/vnet'` in `config.js`; the web server (or a second one) must then serve `/vnet` for
   that host name too, so the page's WebSocket works.
3. **Another port.** `-wt :4433` is taken from the port in the `wss://` URL, so this needs the WebSocket on that port
   number as well: only for a relay with its own host name (option 2), not for a shared one.

Then:

<!-- check-deploy: relay-wt -->
```
-wt :443 -wt-cert /etc/vnet-relay/certs/fullchain.pem -wt-key /etc/vnet-relay/certs/privkey.pem
```

- Add those flags to the unit's `ExecStart=`. Binding a port below 1024 needs, in the unit,
  `AmbientCapabilities=CAP_NET_BIND_SERVICE` and `CapabilityBoundingSet=CAP_NET_BIND_SERVICE` instead of the empty
  `CapabilityBoundingSet=`. The relay re-reads the certificate files when they change (checked at most once a
  minute), so a renewal needs no restart. It does not do ACME itself.
- The relay runs as its own user and cannot read your CA client's private directory: give it a copy that a renewal
  hook refreshes. For certbot, `/etc/letsencrypt/renewal-hooks/deploy/vnet-relay.sh`:

  ```bash
  #!/bin/sh
  install -D -m 644 -g vnet-relay /etc/letsencrypt/live/game.example.org/fullchain.pem /etc/vnet-relay/certs/fullchain.pem
  install -D -m 640 -g vnet-relay /etc/letsencrypt/live/game.example.org/privkey.pem /etc/vnet-relay/certs/privkey.pem
  ```

  (`chmod +x` it and run it once by hand.) With Caddy the certificates are in Caddy's data directory and Caddy has no
  hook: a systemd timer, or a `.path` unit watching the certificate file, must run the same copy after a renewal
  (about every 60 days), or the relay's copy expires and WebTransport stops working (the WebSocket does not use it;
  the relay logs the failure).
- QUIC wants bigger UDP buffers: `sysctl -w net.core.rmem_max=7500000 net.core.wmem_max=7500000` (in a file
  `/etc/sysctl.d/90-vnet-relay.conf`). It works without, with less headroom.
- `-dev-cert` is for local trials only (a self-signed certificate, valid 13 days, new at every start) and is what the
  test suites use. Never use it for players.
- Corporate networks and some mobile carriers block outgoing UDP 443; those visitors fall back to the WebSocket by
  themselves (after up to about 3 s while they join).
- Which one a player got: the ping under the picture says "Over WebTransport" or "Over WebSocket" during a fight.

### Without TLS

A plain `http://` site on a LAN works: serve the files over HTTP, set `relay: 'ws://game.example.org/vnet'` (or
`ws://HOST:8080/vnet` straight to the relay, with `-http :8080` and `-origins HOST:PORT` of the page, and then
**without `-trust-forwarded-for`**: a client that reaches the relay directly could otherwise name any address in its
own `X-Forwarded-For` and slip past the per-address limits), and leave out WebTransport (a browser allows it only on secure pages). A page served over `https://` cannot open `ws://`. The data is
still kept by the page; "Copy invite link" selects the link instead of copying it (the clipboard needs a secure
page), and the browser may drop the kept data under storage pressure (the page then downloads it again).

## 5. Native players

Native players join a room by its code through the relay's UDP port, with the native game of this repository (the
stock OpenOMF release has no relay support). Give them the native package of section 1 (from a release page, or
next to the site: it is not part of the site's tarball), or let them build it (`building.md`). They unpack it and run
it from its directory; it finds its resources and the game data beside itself:

<!-- check-deploy: native-unpack -->
```bash
tar -xzf openomf-browser-linux-x86_64-VERSION.tar.gz && cd openomf-browser-linux-x86_64-VERSION
sha256sum -c --quiet SHA256SUMS
```

(`./openomf --version` prints the version; like upstream's game, it then exits with status 1.)

The first line joins a room, the second hosts one (the test runs the first, joining a browser's room):

<!-- check-deploy: native-join -->
```bash
./openomf --relay game.example.org:7777 --connect room:CODE      # join a room
./openomf --relay game.example.org:7777 --listen                 # host one: the game shows the room code
```

`--relay` is `HOST:PORT` (not a URL) and applies to that run only; `net_relay_udp=HOST:PORT` in
`~/.local/share/OpenOMF/openomf.conf` (or `$XDG_CONFIG_HOME/openomf.conf` when that is set) sets it for good, and the game's NETWORK PLAY menu then offers HOST A ROOM, and
CONNECT TO SERVER takes a code. The package needs SDL2, SDL2_mixer, libxmp, libepoxy, libpng, libconfuse and opusfile
from the system (its `README.txt` and `MANIFEST.txt` list them). It also plays by IP and in OpenOMF's lobby as OpenOMF
does.

Both sides should run **the same build**: a page and a native game play each other reliably only when built from one
source commit (the rollback netcode checks that both simulate the same game, and a match between different versions
can end with a mismatch). After you redeploy, publish the native package of the same release (`MANIFEST.txt` in both
says the commit).

`doc/browser-port/playing-online.md` explains hosting, joining and what the messages mean.

## 6. Check it

`tests/deploy/check-deploy.sh` does all of this on one machine. By hand, from any computer, the checks below
(expected answers under each command):

<!-- check-deploy: curl-checks -->
```bash
curl -sI -H 'Accept-Encoding: gzip' https://game.example.org/openomf.wasm | grep -iE '^HTTP|^cache-control|^content-type'
#   HTTP/... 200
#   content-type: application/wasm
#   cache-control: no-cache            (whatever your server sends for "revalidate", not a long max-age)

curl -s https://game.example.org/config.js | grep -E '^ *(testMode|relay):'
#   relay: 'wss://game.example.org/vnet',
#   testMode: false

curl -s https://game.example.org/MANIFEST.txt | head -1
#   OpenOMF, browser port: static site, version ...

curl -si --http1.1 -N --max-time 3 https://game.example.org/vnet \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'Origin: https://game.example.org' | head -1
#   HTTP/1.1 101 Switching Protocols

curl -si --http1.1 -N --max-time 3 https://game.example.org/vnet \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'Origin: https://elsewhere.example.net' | head -1
#   HTTP/1.1 403 Forbidden         (a page of another site cannot use the relay)
```

(`101` missing: `502`/`503` mean the relay is not running or not on the port the proxy names, `400` that the proxy does
not pass the upgrade, `200`/`404` that there is no `/vnet` route; `403` for your own origin means `-origins` does not
list it exactly as the browser writes it, port included.) On the server: `curl -s 127.0.0.1:8080/healthz` prints `ok`
and `curl -s 127.0.0.1:8081/stats` the counters; from another machine neither port may answer.

**Test mode is off** (check it before you play): open `https://game.example.org/?test=1&args=--listen`. The page must
look exactly as without `?test=1` (a Start button, not a game that starts by itself), and the browser console (F12)
says once "?test=1 is ignored".

Then play, as your visitors do:

1. **Host.** Open the page, wait for "Ready.", press **Host a room**. The game starts, and the console under the
   picture shows "Room K7M2QX is open", the invite link and "Copy invite link".
2. **Join.** Open the invite link on another machine (or a private window): the page says "Ready. You were invited to
   room K7M2QX." and its button reads "Join room K7M2QX". Press it. The joiner's console says "In room K7M2QX. The host is
   choosing a pilot and a robot."
3. **Fight.** Both pick a pilot and a robot (Enter or punch). During the fight the console shows the ping with its
   bars and "Over WebTransport" (with [WebTransport](#webtransport-optional)) or "Over WebSocket".
4. **A native player** hosts or joins with the code (section 5) the same way.

## 7. Game data

The game needs One Must Fall 2097's data files. The site serves them, as the package ships them:
`openomf-assets.zip`, the archive the OpenOMF project publishes, **unmodified** (5 984 420 bytes, SHA-256
`de472c786adf9e618bf4b71a5f2cb85bb0b090f27da2b3008f305453a8dea67d`; `scripts/fetch-assets.sh` downloads and checks it).
One Must Fall 2097 was released as freeware by its publisher in 1999, and OpenOMF's own releases include the same
files (its AppImage unpacks this archive). `doc/browser-port/data-hosting.md` has the details and what to do if you
would rather not host it.

Players' own files (settings, saves, recordings, screenshots) stay in their browser (IndexedDB) and are never
uploaded; the page's "Your files" offers screenshots and recordings as downloads.

## Updating

- **The site:** build, package, unpack over the old files (section 2), keep `config.js`. Browsers get the new build
  on their next page load; a page that is already open runs the old one until it is reloaded. Publish the native
  package of the same release for native players.
- **The relay:** rebuild, `sudo install` it, `sudo systemctl restart vnet-relay`. A restart ends every room in
  progress, of every game on it: players see "Lost connection to the relay."

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| the start panel offers Start but no Host or Join | `relay` in the deployed `config.js` is empty |
| "The game files could not be loaded" after a redeploy | `openomf.js`, `.wasm` and `.data` of different builds (a cached old one, or a copy in progress): check `Cache-Control`, reload |
| "wasm streaming compile failed" in the console | `.wasm` is not served as `application/wasm` (the game still starts, slower) |
| the game data download fails, or its size or SHA-256 differs | `openomf-assets.zip` is missing from the site directory, or is not the unmodified archive |
| "Can't reach the relay." | the relay is not running, the proxy has no `/vnet` route, or `-origins` does not list the page's host (run the `curl` checks) |
| the ping always says "Over WebSocket" | WebTransport is not set up (no `-wt`, UDP 443 closed or taken by the web server's HTTP/3, or the certificate unreadable: see the relay's log); harmless |
| joining takes about 3 s longer than it should | the game tries WebTransport first and waits for that to time out; harmless |
| "No room has that code. Check the code." | wrong code, or the room has ended (its last player left, or 30 minutes without play), or the relay restarted since |
| "The room's host did not answer." | the host has left (a room lives on while anyone is in it), or the room already has its two players |
| a fight ends with a mismatch between a page and a native game | different builds: run the same release on both |
| `?test=1` does nothing on your site | as designed: `testMode` is `false` |
| `rate_limited` or `*_drops` grow in `/stats` | a stalled player resending, or limits too low for many players behind one address: see the relay's `README.md` |

`playing-online.md` lists every message the page and the game show.

## What was checked where

`tests/deploy/check-deploy.sh` follows this guide in the development container (Ubuntu 24.04, x86_64, no systemd),
taking the blocks marked `check-deploy` as written (the placeholders, the paths and the ports replaced), once per
web server (`--server static`, `apache`, `nginx`, `caddy`; `scripts/test-all.sh` runs all four, and a server that is
not installed is a SKIP, not a PASS):

- runs `scripts/package-release.sh`, checks both packages (their files, no file outside the list, the pinned game data,
  the checksums, reproducibility) and unpacks the site as the guide does, with `sha256sum -c`;
- builds the relay with the guide's line, runs the guide's trial line for three seconds, checks that the unit has its
  hardening lines, and runs the relay with the unit's flags (`-origins` the page's host and port, the web server's
  address in `-trust-forwarded-for` mode);
- runs the `config.js` edit on the deployed copy (twice: it is idempotent), then the guide's `curl` checks (`101`
  for the page's origin, `403` for another);
- `static`: serves the unpacked directory with `python3 -m http.server`, and the page reaches the relay's WebSocket
  directly (`ws://`);
- `apache`, `nginx`, `caddy`: runs the guide's own configuration of that server (Apache: the modules, the port-80 and
  the HTTPS files; nginx: the site block; Caddy: the Caddyfile), with only the ports, the paths and the certificate's
  location replaced, from a small main configuration of the test's (Apache in Arch's layout, unprivileged, as `nobody`),
  over HTTPS with a self-signed certificate for `game.example.org` in Let's Encrypt's layout; checks the content types,
  compression, `no-cache` and the data's `max-age`, no `Cross-Origin-*` headers, no directory listing, the port-80
  redirect where the guide has one, that the server holds no UDP socket (UDP 443 stays free), the `wss://` proxy, and
  that a client's forged `X-Forwarded-For` does not reach the relay (33 WebSockets with 33 forged addresses: the 33rd
  is over the relay's per-address cap, so all of them counted as the proxy's one address);
  and the relay runs with the guide's [WebTransport](#webtransport-optional) flags on the same certificate and the
  page's port number (UDP), so the pages fight over WebTransport through the real certificate files (Chromium is told
  to accept the self-signed certificate: `--ignore-certificate-errors-spki-list` and `--webtransport-developer-mode`,
  which a Let's Encrypt certificate does not need);
- opens the page in Chromium under the host name `game.example.org` (mapped to 127.0.0.1, so not loopback to the
  page), checks that `?test=1` does nothing and that no test hook exists, that the game data downloads through the
  page, that the online part is offered, hosts a room from one page, joins it from a second page through the invite
  link, picks a pilot and a robot on both and checks the ping and its transport on both;
- unpacks the native package as section 5 does and runs the guide's native join line (on Xvfb, the code and the relay's
  test port filled in, from a fresh home directory with no `OPENOMF_*` variable) against a third page's room: the
  native game finds its resources beside itself, enters the room, connects to the page's game, both sides become
  ready, and the page shows the ping to it;
- right after the fight, with both pages open: the relay's `/stats` (data forwarded, nothing rate-limited, no
  WebSocket or WebTransport datagram dropped);
- afterwards: the relay's log (every room it made closed again) and `/stats` (nothing refused by its limits, every
  WebSocket and WebTransport session closed), the web server's error log, and that nothing the test started is left running.

Not checked, and the reason: a real domain and a real certificate from a CA (so automatic TLS, certbot and its
renewal hooks, the relay's certificate copy), systemd itself (the unit's flags are run by hand and its lines are only
checked as text; the sandbox options are untried, as are `systemctl`, `install`/`useradd` and the `scp` line), Arch's
own packages and default configuration files (the test's main configuration files only imitate them), QUIC through
a real network, IPv6 (the nginx block's `listen [::]` lines are left out: the test listens on 127.0.0.1), a browser
other than Chromium, the native host line (only the join line runs), and a native player
on another machine. Run the [Check it](#6-check-it) steps on your own set-up.
