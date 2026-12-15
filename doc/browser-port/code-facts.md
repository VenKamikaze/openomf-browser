# Code facts

How the browser port and the vnet networking work, as built. `PLAN.md` has the history and the reasons (decisions
D1-D13, the chunk notes); this is the reference for someone reading the code. Paths are relative to the repository
root.

## Files

| Where | What |
|---|---|
| `web/` | the page: `index.html`, `page.css`, `page.js` (start-up, the game data into the game, the IndexedDB sync of the player's files, the start panel, host and join, the room console and ping, full screen and Escape, the test hooks), `data.js` (the game data: download, checks, IndexedDB, unzip), `ticker.js` (the hidden-tab worker), `config.js` (the deployed settings), `favicon.svg`, `fonts/` (Big Shoulders Display, Chakra Petch; OFL) |
| `src/platform/web.c`, `web.h` | the page interface: the hidden-tab driver, the room's status and the ping for the page, the draw gate of a hidden pass |
| `src/game/utils/net_vnet.c`, `net_vnet.h` | rooms: the relay context, host and join, status and error sentences, the relay settings (`net_relay_udp`, `--relay`, the page's environment) |
| `ext/enet-vnet/enet_vnet.c`, `enet_vnet.h` | ENet's operating-system layer (`unix.c`'s functions) on vnet, used natively and in the browser when `USE_VNET` is on |
| `ext/enet`, `ext/vnet` | ENet 1.3.18 and vnet 0.5.0 (submodules, unchanged; vnet also holds the Go relay) |
| `src/engine.c`, `src/main.c` | `engine_frame` (one frame), the native loop and the browser loop; `main_close(stage)` |
| `src/game/scenes/mainmenu/menu_listen.c`, `menu_connect.c`, `menu_net.c` | START SERVER (host a room), CONNECT TO SERVER (a room code or an address), the NETWORK PLAY menu |
| `src/controller/net_controller.c` | the rollback netcode (upstream), the ping hook, the non-blocking disconnect |
| `src/video/renderers/opengl3/` | GL 3.3 natively, WebGL 2 in the browser: `gl_include.h` (the include switch), the index buffer in `object_array.c`/`vbo.c`, the float-target check in `render_target.c`, shaders valid as GLSL 330 and ESSL 300 |
| `cmake-scripts/EmscriptenDependencies.cmake`, `VendoredNet.cmake`, `BuildLanguages.cmake` | the browser build's libraries, ENet and vnet, the language files through the node emulator |
| `scripts/` | `setup-emsdk.sh`, `fetch-deps.sh`, `fetch-assets.sh`, `build-wasm.sh`, `build-native.sh`, `build-relay.sh`, `serve-wasm.sh`, `package-release.sh`, `test-all.sh` |
| `tests/` | `web/` (Playwright: page, single player, render, full screen, netplay, Lighthouse), `net/` (native over the relay and direct IP), `determinism/` (the 70 rectests under node), `render/` (native snapshots), `deploy/` (the deployment guide followed), `tools/` |

## Build

- **Toolchain:** Emscripten 7.0.5 (`scripts/setup-emsdk.sh`, which writes `build-deps/env.sh`); libraries built by
  `fetch-deps.sh` into `build-deps/wasm-prefix` (SDL2_mixer without codecs, libxmp, zlib, libpng, libconfuse); SDL2
  from Emscripten's port.
- **Link flags** (`CMakeLists.txt`): WebGL 2 only (`MIN_`/`MAX_WEBGL_VERSION=2`), `ALLOW_MEMORY_GROWTH`, 1 MB stack,
  `MODULARIZE` as `createOpenOMF`, `INVOKE_RUN=0` (the page calls `callMain` after the click), `EXIT_RUNTIME`,
  `FS`/`ENV`/`IDBFS`/`callMain` exported, `-lidbfs.js`. No threads (no COOP/COEP headers needed), no ASYNCIFY.
- **Packed into `openomf.data`** (`--preload-file`): `openomf.bk`, `gamecontrollerdb.txt` and the language files at
  `/omf/resources`, `shaders/` at `/omf/shaders`. The game data (`OMF2097/*`) is not in the build: the page adds it.
- **Page files:** `OMF_PAGE_FILES` copies `web/` into `build-web/site/`; `package-release.sh` checks its own list
  against it.
- **Headless build** (`-DOMF_WASM_HEADLESS=ON`, null renderer and audio, node): only for `tests/determinism`.
- **Natively,** `USE_VNET=ON` builds ENet from `ext/enet` with `enet_vnet.c` in place of `unix.c`/`win32.c`, and vnet
  from `ext/vnet`. `USE_VNET=OFF` is upstream's build (the system's ENet, no rooms).

## The main loop

`engine_run` is `engine_loop_begin`, `engine_frame` (the old loop body, its locals in `struct engine_loop`) and
`engine_loop_end`. Natively, a `while` loop runs `engine_frame`. In the browser, `engine_run_browser` hands it to
`emscripten_set_main_loop_arg(…, 0, true)`, one frame per animation frame; `main()` does not return, and the last frame
calls `main_close(stage)` and `exit(0)`, which the page sees through `Module.onExit`. The sleeps and the GL frame limiter
are compiled out in the browser. `--snapshot` frames run as fast as they go (`EM_TIMING_SETIMMEDIATE`).

## Networking

- **All of OpenOMF's networking is ENet over UDP** (peer to peer, the lobby). With `USE_VNET`, ENet's socket layer is
  `enet_vnet.c`: each ENet socket is a vnet socket on the context that was current when the host was made
  (`enet_vnet_use`). With no context set, a default vnet UDP context (IPv4) is made on first use, so direct-IP games and
  the lobby work natively as before; a plain-ENet peer and an ENet-over-vnet peer play each other.
- **MTU:** vnet's datagrams are at most 1100 bytes, so `host->mtu = 1100` after every `enet_host_create`; ENet's handshake
  settles on the smaller MTU, so a peer never sends more.
- **Rooms** (`net_vnet.c`): the host creates a relay context, joins as the room's host and listens on
  `10.0.0.1:2097`; the joiner joins by the six-symbol code (vnet's alphabet: letters and digits without I, O, 0, 1) and,
  once in the room, connects ENet to that address. One room at a time; `net_room_release` lets the context live on while
  an ENet host (the match's `net_controller`) still uses it, and `net_room_tick` destroys it once none does. Errors
  become sentences for the player (`describe()`).
- **Backends:** natively the relay is `net_relay_udp=HOST:PORT` in `openomf.conf`, or `--relay HOST:PORT` for one run
  (vnet's UDP relay backend). In the browser the page puts the relay into the game's environment (`OMF_NET_RELAY`,
  `OMF_NET_RELAY_WT`, `OMF_NET_RELAY_CERTHASH`), and the game has no setting for it; vnet's `RELAY_AUTO` tries
  WebTransport first, then the WebSocket.
- **Menus:** START SERVER and CONNECT TO SERVER use a room when a relay is set (natively, CONNECT still takes an IP
  address too). `--listen` and `--connect room:CODE` start the same from the command line. The lobby stays native
  only (over vnet's UDP backend); the browser build hides it.
- **Disconnect:** the 3-second blocking wait at the end of a match is `enet_host_flush` + `enet_peer_disconnect_now`.
- **The ping:** `net_controller.c` reports half the ENet round trip (the number the arena shows) through
  `web_net_ping(ms)`, and `-1` when the connection ends; the page shows it as the meter (`Module.omfNetPing`).

## Hidden tabs

A hidden tab gets no animation frames and its timers run about once a second, which would end a match (rollback
predicts a stopped peer, then ENet times out). While the page is hidden and a network game is under way
(`net_room_active()`, or a start the page asked for, `Module.omfNetPending`, for up to 30 s), `web.c` runs
`engine_web_hidden_pass()`: an ordinary frame that draws nothing. Passes come from vnet's wake (a datagram arrived: a
`MessageChannel` message, coalesced), a ticker worker every 20 ms (`web/ticker.js`, else the same code from a `blob:`
URL), and a 250 ms timer as the last resort. A single-player game simply pauses. Adapted from yquake2-browser's
hidden-tab driver.

## Files and persistence

- `/omf/resources`: the packed files plus `OMF2097/*`, which the page unpacks from the game data before `main`
  (`data-hosting.md`). The page sets `OPENOMF_RESOURCE_PATH=/omf`.
- `/persist/config` and `/persist/state` (`OPENOMF_CONFIG_PATH`, `OPENOMF_STATE_PATH`): IDBFS, loaded before `main`:
  `openomf.conf`, `save/*.CHR`, `SCORES.DAT`, `rec/`, `screenshot/`, `openomf.log`. The page wraps `FS.close` and
  writes to IndexedDB shortly after the last file opened for writing in them is closed, and on `visibilitychange`
  (hidden) and `pagehide`. No C hook is needed.
- Browser defaults: windowed, vsync off; full screen from the page's button or F11. In full screen the page holds
  Escape for the game with the Keyboard Lock API (Chromium), so Escape opens the game's menu instead of leaving full
  screen.
- The stdin console poll is compiled out in the browser (reading stdin would call `window.prompt()`).

## Determinism

The simulation is fixed point (24.8), with an integer RNG, so the wasm build plays like x86-64 native:
`tests/determinism/run.sh` plays all 70 `rectests/*.REC` in the headless wasm build under node and compares them with
native (70 of 70 equal). Two places call `sinf`/`cosf` in the simulation (the fire-pit orb path, scrap velocity: PLAN.md
D12); the libraries may differ there in the last bit, so they are left as they are and noted for upstream.

## The page's interface with the game

| Name | Direction | What |
|---|---|---|
| `Module.omfNet`, `Module.omfNetStatus` | game → page | the room's status as JSON (state, code, transport, error sentence), when it changes |
| `Module.omfNetRoom` | game → page | the host's code once the room is ready (the console and the invite link) |
| `Module.omfNetPing` | game → page | the ping in ms, `-1` when it ends |
| `Module.omfNetPending` | page → game | the time of the click that starts a network game (an invite link): hidden passes until it is under way |
| `Module.omfTickerUrl` | page → game | the ticker worker's URL (`ticker.js`) |
| `Module.omfHidden` | game → page | the hidden-tab counters (passes, by wake, ticker or timer), which the tests read |
| `Module.omfNoGate`, `omfNoTicker`, `omfWakeEvery` | page → game | test switches (`?test=1` only) |
| `ENV.OMF_NET_RELAY*`, `OPENOMF_*_PATH`, `OPENOMF_RESOURCE_PATH` | page → game | the relay from `config.js`, the folders |
| `callMain(args)` | page → game | the game's start, after the click; `--listen` or `--connect room:CODE` for Host and Join |

`config.js` holds what a deployment sets: `data.assets` (the pinned archive), `relay` (the WebSocket URL; WebTransport
is tried at the same host and path), and `testMode` (false on a public site). Its header comment is the reference.
