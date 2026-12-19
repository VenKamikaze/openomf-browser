# Building and testing

How to build the browser game, the native game with vnet and the relay, run them locally, and run every test.
`deploy.md` takes it from there to a server; `PLAN.md` has the reasons behind each choice.

## Clone

```bash
git clone --recurse-submodules -b claudeai https://github.com/VenKamikaze/openomf-browser.git
cd openomf-browser       # claudeai is the port's branch: the default branch is upstream's code, without the port
git submodule update --init      # ext/vnet (v0.5.0) and ext/enet (v1.3.18): only for a clone made without them
```

## What each build needs

| Build | Script | Needs |
|---|---|---|
| browser | `scripts/setup-emsdk.sh` once, then `scripts/build-wasm.sh` | git, python3 with venv, flex, a C compiler for the host (the language files' tool), network access to git hosts, PyPI and `storage.googleapis.com` (Emscripten's binaries) on the first run |
| native, with vnet | `scripts/build-native.sh` (`--release`, `--no-vnet`) | a C compiler, CMake 3.16 or later, upstream's libraries (below) |
| relay | `scripts/build-relay.sh` | Go 1.24 or later (`ext/vnet/relay/go.mod`); its modules come from the Go proxy |
| tests | `scripts/test-all.sh` | all of the above, node 20 or later, Playwright and its Chromium (`tests/package.json`), xvfb, xdotool, unzip, curl, openssl; optionally apache, nginx, caddy for the deployment test |

**Arch Linux:**

```bash
sudo pacman -S --needed base-devel git cmake python flex sdl2 sdl2_mixer libxmp libepoxy libpng libconfuse opusfile \
    cunit enet go nodejs npm xorg-server-xvfb xdotool unzip openssl
sudo pacman -S --needed miniupnpc libnatpmp          # optional: port mapping for direct IP hosting
sudo pacman -S --needed apache nginx caddy           # optional: the deployment test's web servers
```

**Ubuntu 24.04 / Debian:**

```bash
sudo apt-get install build-essential git cmake python3-venv flex libsdl2-dev libsdl2-mixer-dev libxmp-dev \
    libepoxy-dev libpng-dev libconfuse-dev libopusfile-dev libcunit1-dev libenet-dev golang nodejs npm xvfb xdotool unzip curl openssl
```

(Ubuntu's `golang` may be older than the relay needs: then Go from go.dev. The tests used node 22 and Go 1.24.)

## The browser build

```bash
scripts/setup-emsdk.sh      # once: emsdk at a pinned commit, Emscripten 7.0.5, SDL 2's sources, CMake if yours is old
scripts/build-wasm.sh       # fetch-deps.sh (the libraries, once), fetch-assets.sh (the game data, once), the build
scripts/serve-wasm.sh       # http://127.0.0.1:8000/
```

- **Output:** `build-web/site/`, the folder a web server serves: the page (copied from `web/`), `openomf.js`,
  `openomf.wasm`, `openomf.data` (`openomf.bk`, `gamecontrollerdb.txt`, the language files and the shaders) and
  `openomf-assets.zip` (the game data).
- **Where things go:** `build-deps/` holds emsdk, the SDL 2 checkout, the libraries' sources and builds
  (`wasm-prefix/`) and the downloaded game data (`assets/`). Everything is fetched with git, never as GitHub archives;
  `EMSDK_DIR` and `SDL2_DIR` reuse checkouts you already have (`scripts/setup-emsdk.sh --help`).
- **Again:** every script only checks once its work is done, and the build is incremental. A page edit (`web/`) is
  copied without relinking the game. `scripts/build-wasm.sh clean` removes the build directory.
- **Options:** `BUILD_TYPE=Debug`, `BUILD_DIR=DIR`, and CMake arguments after the script's name
  (`scripts/build-wasm.sh -DOMF_WASM_HEADLESS=ON ...` is what `tests/determinism/run.sh` builds into
  `build-headless/`).
- **Playing locally:** `scripts/serve-wasm.sh [PORT]` serves `build-web/site` on 127.0.0.1 only. Online play needs a
  relay: `scripts/build-relay.sh`, then `build/relay/vnet-relay -udp 127.0.0.1:7777 -http 127.0.0.1:8080 -origins
  127.0.0.1:8000`, and open `http://127.0.0.1:8000/?test=1&relay=ws://127.0.0.1:8080/vnet` (test knobs work on a page
  served from the machine itself; a deployed page takes its relay from `config.js` only: `deploy.md`, section 3).
- **The page's test knobs** (with `?test=1`, on 127.0.0.1 only): `relay=`, `relay_wt=` and `relay_cert=` (a relay
  for the page), `args=` (the game's command line, a JSON array or words), `persist=0` (no saved files), `idb=off`
  (no IndexedDB), `arena=0..4` (the start screen's arena). `web/page.js`'s header lists them.

## The native build

```bash
scripts/build-native.sh                # build/: Debug, USE_VNET=ON, with the unit tests and the tools
scripts/build-native.sh --release      # build-release/: Release, USE_VNET=ON (what the release packs)
scripts/build-native.sh --no-vnet      # build-novnet/: Debug, USE_VNET=OFF: upstream's build with the system's ENet
```

- `USE_VNET=ON` (the default of the CMake option too) builds `ext/enet` with `ext/enet-vnet/enet_vnet.c` in place of
  ENet's socket layer, and `ext/vnet`. The game then plays by IP, in the lobby and in relay rooms, all over vnet.
  `USE_VNET=OFF` is exactly upstream's build.
- UPnP and NAT-PMP port mapping are turned on when their libraries are installed (`miniupnpc`, `libnatpmp`), off
  otherwise, and always off with `--release` (the package then needs the same libraries wherever it was built).
  Rooms need neither.
- More CMake arguments go after the options: `scripts/build-native.sh -DUSE_SANITIZERS=ON`. `BUILD_DIR=DIR` builds
  elsewhere; `CC=clang` chooses the compiler when a build directory is first configured. Upstream's own `BUILD.md`
  still applies (vcpkg, Windows, macOS: untested with vnet here).

### Running the native game

The game data is not in the repository. Unpack it next to the build's resources once, then point the game at it:

```bash
mkdir -p ~/omf-data/resources && cp build/resources/* ~/omf-data/resources/
unzip -j -o build-deps/assets/openomf-assets.zip 'OMF2097/*' -d ~/omf-data/resources/
OPENOMF_RESOURCE_PATH=~/omf-data build/openomf
```

(`build-deps/assets/openomf-assets.zip` is there after `scripts/build-wasm.sh` or `scripts/fetch-assets.sh`.) The
release package (`scripts/package-release.sh --native`) has everything beside the binary and needs none of this.

Online:

```bash
build/openomf --relay 127.0.0.1:7777 --listen                 # host a room on a local relay: the game shows the code
build/openomf --relay 127.0.0.1:7777 --connect room:K7M2QX    # join it
build/openomf --listen                                        # host by IP (port 2097), as upstream
build/openomf --connect 192.0.2.7                             # join by IP
```

`--relay` is for one run; `net_relay_udp=HOST:PORT` in `openomf.conf` sets it for good (NETWORK PLAY then offers HOST
A ROOM). Other options: `build/openomf --help`. Two tools the port added: `--seed N` (both random generators, for
reproducible runs) and `--snapshot FRAME` (up to 16 times: a PNG of each frame of a REC played with `--play`, with a
fixed clock, then quit; the rendering test uses it).

## The relay

```bash
scripts/build-relay.sh                       # build/relay/vnet-relay
build/relay/vnet-relay -udp 127.0.0.1:7777 -http 127.0.0.1:8080 -origins 127.0.0.1:8000 -v
```

`ext/vnet/relay/README.md` lists every flag; `deploy.md` runs it for players.

## The release

```bash
scripts/build-wasm.sh && scripts/build-native.sh --release
scripts/package-release.sh             # build/dist/openomf-browser-site-VERSION.tar.gz and -linux-x86_64-VERSION.tar.gz
```

`scripts/package-release.sh --help` and `deploy.md`, section 1, say what is in each.

## Tests

`scripts/test-all.sh` builds what is missing (incrementally) and runs everything, one line per step, with each
step's log in `build/test-all/`:

```bash
scripts/test-all.sh                    # everything: about 25 minutes on 4 cores, once built
scripts/test-all.sh --skip-slow        # without the three long network fights: about 10 minutes
scripts/test-all.sh --only 'unit|rectests|determinism'     # by name (--list shows them)
scripts/test-all.sh --skip-browser     # no Chromium: the native steps and determinism
```

A step that cannot run on the machine (no Apache, nginx or Caddy for its deployment step, no `xvfb-run` or `xdotool`,
no npm access for Lighthouse) is reported as SKIP, never as PASS. Playwright: `cd tests && npm ci`, then its Chromium
with `npx playwright install chromium` (or `PLAYWRIGHT_BROWSERS_PATH` pointing at an installed one); the test runner
runs `npm ci` itself when `require('playwright')` fails in `tests/`.

| Step | What | Time |
|---|---|---|
| `unit` | upstream's CUnit suite plus the port's "ENet over vnet" suite (`testing/test_enet_vnet.c`: two ENet hosts over vnet's loopback backend with 5% loss and 80 ms delay, ordered reliable data, fragments under the 1100-byte MTU): 298 tests | 1 s |
| `unit-novnet` | the same suite in upstream's build (`USE_VNET=OFF`): 294 tests | 1 s |
| `rectests` | upstream's `run_rectests.sh`: 70 REC files replayed with assertions | 10 s |
| `determinism` | `tests/determinism/run.sh`: the 70 RECs in the native build and in the headless wasm under node, compared tick by tick (state hashes every 10 ticks); 70 of 70 must be equal | 45 s (plus the headless build) |
| `net-room`, `net-ip` | `tests/net/test-fight.sh`: two native games on Xvfb fight a match through a local relay by room code, and by IP; both must log the same result and agreeing state hashes. `T_IMPAIR=lat=40,jit=10,loss=2` adds vnet's impairment | 2 to 3 min each |
| `web-singleplayer` | `tests/web/singleplayer.js`: the page loads, the data is downloaded once and cached, the menus answer keys, a fight against the AI, settings survive a reload, quit | 2 min |
| `web-page` | `tests/web/page.js`: every page state with a screenshot (`build-web/screens/`), the join form's checks, the key and file sheets, a phone, hosting and joining from the start panel with the ping, the room errors (no such room, relay down, room full), a page that cannot load | 4 min |
| `web-gamepad` | `tests/web/gamepad.js`: a scripted standard gamepad: player 1 plays with the pad the menus were used with (connected before or after the start), with a configured pad, with the pad alone (its A presses the start panel's Start), and with a configured pad that is missing (the keyboard plays; the setting is kept); the pad is registered once; Start opens the pause menu, A on RETURN TO GAME closes it, and it opens and closes again, also while Escape is held down on the keyboard; two pads in TWO PLAYER GAME, with default settings and with player 2 set to "Standard Gamepad" (what JOYSTICK 2 used to save): each player plays with a pad (`ONLY=REGEX` runs some cases) | 3 min |
| `web-render` | `tests/web/render.js`: the title, the menu and six fight frames of a REC in the browser against the native build (`tests/render/native-snapshots.sh`), with each scaler | 3 min |
| `web-fullscreen` | `tests/web/fullscreen.js` under `xvfb-run`: full screen, and Escape reaching the game in full screen (Keyboard Lock), with real key presses from `xdotool` | 1 min |
| `web-lighthouse` | `tests/web/lighthouse.sh`: Lighthouse accessibility at least 90 (it scores 100) on the landing page, with and without the online part | 1 min |
| `web-netplay` | `tests/web/netplay.js`: two pages fight a whole match through a local relay over WebSocket and over WebTransport, with the host's tab hidden for 5 s mid-fight, hidden from the start, and a native game joining a page; same result and state hashes on both sides | 12 min |
| `deploy-static`, `-apache`, `-nginx`, `-caddy` | `tests/deploy/check-deploy.sh --server ...`: `deploy.md` followed with the packages (its marked blocks run as written), then pages host, join by invite link and connect through the deployed site, and the native package joins: see `deploy.md`, "What was checked where" | 2 to 3 min each |

Each test also runs on its own: `node tests/web/page.js online` (scenarios by name, `--list`), `NETPLAY_IMPAIR=...
node tests/web/netplay.js ws`, `tests/net/test-fight.sh room`, `tests/deploy/check-deploy.sh --server nginx --keep`.
Their headers list their options and environment (`NATIVE_BUILD`, `WASM_DIR`, `ASSETS_ZIP`, `RELAY_BIN`).

**Formatting:** C code follows upstream's `.clang-format` (CI checks it): `clang-format -i` on the files you change.
