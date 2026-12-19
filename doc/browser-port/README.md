# OpenOMF in the browser, with online play through vnet

This directory documents the browser port of this OpenOMF fork and its networking over the
[vnet](../../ext/vnet/README.md) relay library: what it is, how to build, deploy and test it, and how the code is
organised. `PLAN.md` is the work plan and its implementation notes (the history and the reasons); the files below are
the reference.

## What it is

- **The browser build:** OpenOMF, SDL2, SDL2_mixer, libxmp, the GL 3 renderer (on WebGL 2) and vnet, compiled to
  WebAssembly with Emscripten 7.0.5 into `openomf.js`, `openomf.wasm` and `openomf.data`. The page (`web/`) starts it,
  downloads the One Must Fall 2097 data once and keeps it in the browser, keeps the player's settings, pilots, scores,
  recordings and screenshots there too, and offers **Host a room** and **Join** by a six-character room code or an
  invite link.
- **Online play:** rooms on a vnet relay (a small Go server). Browsers reach it over WebTransport or a WebSocket,
  native players over UDP, and they share rooms: a browser and a native game fight each other. A hidden tab keeps its
  match going. The page shows the ping to the opponent.
- **The native build** has ENet on vnet too (`USE_VNET=ON`, the default of `scripts/build-native.sh`), with rooms in the
  game's NETWORK PLAY menu; direct-IP play and the lobby work as before, also against upstream builds.
- **No relay is built in.** A deployment sets it: the page's `config.js` (`relay`), and the native game's
  `net_relay_udp` (or `--relay`). Both are empty in this repository.
- **Game data:** the site serves the freeware archive `openomf-assets.zip` unmodified, the one the OpenOMF project
  publishes (`data-hosting.md`).

## The documents

| File | What it covers |
|---|---|
| [`building.md`](building.md) | clone, toolchains and packages, the browser, native and relay builds, running locally, **every test and how to run it** (`scripts/test-all.sh`) |
| [`deploy.md`](deploy.md) | **deploying the site and the relay**: the release packages, Caddy, nginx and Apache, `config.js`, the relay behind TLS and restricted to your site, WebTransport, native players, checks, troubleshooting |
| [`playing-online.md`](playing-online.md) | hosting and joining in the browser and natively, the ping, what each message means, what goes over the relay |
| [`data-hosting.md`](data-hosting.md) | the game data the site serves, its terms, how the page downloads, checks and keeps it |
| [`code-facts.md`](code-facts.md) | how it works: files, the build, the main loop, ENet on vnet, rooms, hidden tabs, persistence, the page's interface with the game |
| [`PLAN.md`](PLAN.md) | the work plan: decisions D1 to D13, chunks C1 to C7 with their implementation notes, the user's decisions, fixes for upstream |
| [`../../tools/android-tv-spike/README.md`](../../tools/android-tv-spike/README.md) | **Android TV spike** (NVIDIA Shield): an APK with a WebView, a diagnostics page and the bundled game, to test WebView and remote and gamepad input before choosing a route; how to sideload it, what to test, what to send back |

## Quick start

```bash
git clone --recurse-submodules -b claudeai https://github.com/VenKamikaze/openomf-browser.git
cd openomf-browser                                  # the port's branch: the default branch is upstream's code
scripts/setup-emsdk.sh && scripts/build-wasm.sh     # the browser build into build-web/site/ (game data included)
scripts/serve-wasm.sh                               # http://127.0.0.1:8000/
scripts/build-native.sh                             # the native Debug build, with vnet and the tests, into build/
scripts/test-all.sh --skip-slow                     # the tests, without the network fights
scripts/package-release.sh                          # the site and native tarballs to deploy (deploy.md)
```

For a room on your own machine, `scripts/build-relay.sh` builds the relay; `building.md` ("Playing locally") runs it
next to the page.

## Settled decisions

- **Room codes, no browser lobby** (D9, D10). The lobby stays in the native game only.
- **Relay from deploy configuration only.** `web/config.js` ships with `relay: ''`; the address bar can never choose a
  relay on a deployed page; `?test=1` hooks act only on a page served from the machine itself, or with
  `testMode: true`, which a public site keeps `false`.
- **The game data is served by the site** (D8): the pinned freeware archive, unmodified, checked by size and SHA-256.
- **Native OpenOMF also plays over vnet**, so native and browser players share rooms on the same relay.
- **The relay** is the same unadvertised one as the other browser ports; deploy configuration names it, the
  repository does not.
- **Emscripten 7.0.5**, no threads, no ASYNCIFY (`emscripten_set_main_loop_arg`).
- **Small portable fixes** are on `claude/upstream-portability-fixes`, off upstream's `master`, to offer upstream
  (`PLAN.md`, section 7).
- **A relay gateway** for UDP-only servers is a proposal in vnet (`docs/proposal-udp-gateway` branch), not part of
  this port.

## Status

| Chunk | State |
|---|---|
| C1 to C6 | implemented and tested (see `PLAN.md`'s notes) |
| C7 | this documentation, `scripts/build-native.sh`, `scripts/package-release.sh`, `scripts/test-all.sh`, `tests/deploy/`, Playwright pinned in `tests/package.json` |

## Known limits

- **Keyboard or gamepad only.** Phones and tablets without a keyboard are not supported; the page says so.
- **Not in the browser build:** the lobby, mods (the mod manager is off), Opus music (remix soundtracks, which only
  mods bring), the stdin console.
- **WebTransport** needs a browser that has it (Chromium-based, Firefox); others use the WebSocket, which works but a
  lost packet delays the inputs behind it.
- **Escape in full screen** stays in the game only where the Keyboard Lock API exists (Chromium-based browsers);
  elsewhere Escape leaves full screen, as the browser insists.
- **Two `sinf`/`cosf` calls in the simulation** (PLAN.md D12) could in principle differ between libraries; all 70
  rectests agree between the browser and native builds, so none has been seen to.

## Tests

`scripts/test-all.sh` runs everything (`--help` for options); `building.md` lists each test. The pinned Playwright
(`tests/package.json`, `tests/package-lock.json`; `npm ci` there) drives Chromium. `tests/deploy/check-deploy.sh`
follows `deploy.md` itself, with the packaged site and native game, behind Python's static server, Caddy, nginx and
Apache.

## Licence

MIT, as OpenOMF (`LICENSE`). The page, scripts and tests adapted from the author's other browser ports
(yquake2-browser, Doom Legacy) say so in their headers and are MIT too. vnet and ENet are MIT. The game data is
One Must Fall 2097's freeware release (`data-hosting.md`); the release packages carry every bundled library's licence
in `licenses/`.
