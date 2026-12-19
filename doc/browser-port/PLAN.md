# Browser port and vnet networking: work plan

Status: **revision 2 (14 Dec 2026); C1 to C7 done (see their implementation notes; C4's lobby check still needs a machine with open UDP).** Revision 2 records the user's answers to revision 1's open questions (section 0, items 4-7). This file is the hand-off for the chunks below. Each chunk is meant to be finished, reviewed and fixed in one session, the way the Yamagi Quake II and Doom Legacy browser ports were done.

**Repos and pins**

| What | Where / pin |
|---|---|
| OpenOMF fork | this repo. Port work on `claude/nifty-albattani-f166j0`, based on upstream `master` at `740e7f7` (merge of omf2097/openomf#1560). After C7 everything is merged into **`claudeai`** (the user's request, 15 Dec 2026), the branch the docs tell people to clone. |
| Upstream-able fixes | branch `claude/upstream-portability-fixes`, off `master`, 4 commits (section 7). Merged into the port branch in C1. |
| vnet | git submodule `ext/vnet` of `https://github.com/VenKamikaze/vnet.git` at tag `v0.5.0` (commit `8572c74`). No vnet changes are needed for this plan (D9). |
| ENet | git submodule `ext/enet` of `https://github.com/lsalzman/enet.git` at tag `v1.3.18` (commit `2662c0de09e36f2a2030ccc2c528a3e4c9e8138a`), the release vcpkg and the distributions ship. MIT. |
| Emscripten | **7.0.5**, installed by emsdk at commit `5ae2b4675db7bf3f066f9b2c74f6e45837e2c0dd` (10 Dec 2026). Upstream recommends 7.0.5 over 7.0.2-7.0.4, which ship a Binaryen warning or a wrong `version.h`. Checked in this session (section 5): the full game compiles and links, and vnet's own browser test suite passes (164 checks over WebSocket and WebTransport). |
| SDL2 | Emscripten's `sdl2` port (2.32.10), fed from a git clone of tag `release-2.32.10` through `EMCC_LOCAL_PORTS` (section 5 explains why). |
| SDL2_mixer | tag `release-2.8.0` (the version Emscripten's port uses), built from source without codecs: OpenOMF only uses the mixer (D6). |
| libxmp | tag `libxmp-4.7.4` (OpenOMF needs 4.5 or later; vcpkg has 4.6.0). |
| libpng / zlib | `v1.6.59` / `v1.3.2`, built from git (Emscripten's ports download GitHub archives, see section 5). |
| libconfuse | tag `v3.4`, so settings persist (D7). |
| Game data | `https://www.omf2097.com/pub/files/omf/openomf-assets.zip`: 5 984 420 bytes, SHA-256 `de472c786adf9e618bf4b71a5f2cb85bb0b090f27da2b3008f305453a8dea67d`. Freeware (`BUILD.md` "Data Files"). Upstream already redistributes these files inside its AppImage (`.github/actions/build_appimage/action.yaml:24-29`). The server rejects curl's default User-Agent; upstream CI sends a browser one. |
| Reference ports | `YQ:` = `VenKamikaze/yquake2-browser` (Emscripten 6.0.13, SDL3, vnet 0.5.0, GPL-2.0). `DL:` = `VenKamikaze/doomlegacy-browser`, branch `claudeai` (GPL-2.0). Read-only. See D11 for what may be reused. |

---

## 0. Decisions from the user (14 Dec 2026)

1. **No lobby in the first release: room codes only.**
   - "Start server" creates a vnet room and shows its code; "Connect to server" takes a code.
   - The community lobby (`lobby.openomf.org`) stays native-only for now.
   - A relay gateway that would let browser players into it is written up as a proposal in vnet: `doco/proposal-udp-gateway.md`. It is not part of this plan (D10).
2. **Small, clear fixes go on their own branch off `master`,** so they can be offered upstream. Four are there already (section 7). Chunks that find more add them to that branch first, then merge it into the port branch.
3. **Use Emscripten 7.0.5,** not 6.x (checked; section 5).
4. **The freeware game data may be served from the deployed site** (D8).
5. **The browser and vnet code in `YQ:` and `DL:` may be reused.** The user contributed it to their own repositories, so it may be adapted here (D11).
6. **Native OpenOMF also runs ENet over vnet in this port,** for direct IP play and the lobby as well as for rooms (D2). There is no OS-socket fallback path.
7. **The relay is the same unadvertised vnet relay the other ports use.** No relay is hardcoded: the deployment's `web/config.js` names it, and native players set `net_relay_udp` (D9). The deploy guide (C7) covers adding this site's origin to the relay's `-origins` list rather than running a new relay.

---

## 1. Architecture

```
 browser tab                                        native (CMake build)
 ┌────────────────────────────────────────┐        ┌───────────────────────────┐
 │ web/: index.html, page.js, config.js,   │        │ openomf                   │
 │   data.js (asset cache), net UI         │        │  ENet (ext/enet)          │
 │ openomf.wasm                            │        │   └ enet_vnet.c ─┐        │
 │   engine, game, rollback netcode        │        │      vnet        │        │
 │   GLES3/WebGL2 renderer (opengl3)       │        │      ├ UDP (direct IP, as │
 │   SDL2 port: video, input, audio        │        │      │  today; and lobby) │
 │   SDL2_mixer (no codecs) + libxmp       │        │      └ RELAY_UDP (rooms)  │
 │   ENet (ext/enet) over vnet             │        └──────────────┬────────────┘
 │     enet_vnet.c (replaces unix.c)       │                       │ UDP
 │   vnet RELAY_AUTO (WebTransport → WS)   │  wss:// (+ WT)  ┌─────┴───────┐
 │ MEMFS /omf/resources ← IndexedDB cache  │ ───────────────▶│ vnet relay  │
 │ IDBFS /persist (config, saves, recs)    │                 │ (Go, rooms) │
 └────────────────────────────────────────┘                 └─────────────┘
```

- **One wasm, statically linked.** There are no side modules and no `dlopen`; OpenOMF has none.
- **Networking stays ENet.**
  - ENet's operating-system layer (`unix.c` and `win32.c`, 23 functions) is replaced by `enet_vnet.c`, which runs every ENet socket on vnet (D2).
  - The game's ENet code (`net_controller.c`, `menu_listen.c`, `menu_connect.c`, `spec_controller.c`, `lobby.c`) stays almost as it is.
- **Rooms instead of addresses.** The host is `10.0.0.1` in its room; the joiner connects ENet to `10.0.0.1:<port>`. Native builds keep direct IP play and the lobby (over vnet's UDP backend) and gain rooms when a relay is configured, so native and browser players can meet in a room.
- **The page around the game** (`web/`) holds the relay configuration, the asset download and cache, host and join (room panel, invite link), and plain-words failures. It is adapted from `YQ:web/` (D11).

---

## 2. Key decisions

**D1. Build: CMake only, with an `if(EMSCRIPTEN)` branch.**
- Upstream builds with CMake and vcpkg; the browser build is `emcmake cmake` with a branch in `cmake-scripts/Dependencies.cmake`:
  - INTERFACE targets carrying `--use-port=sdl2` for `openomf::SDL2`.
  - Locally built static libraries from `$DEPS_DIR/wasm-prefix` for SDL2_mixer, libxmp, libpng, zlib and libconfuse.
  - `openomf::enet` points at the vendored ENet with `enet_vnet.c`.
  - No epoxy: `<epoxy/gl.h>` is replaced by a small `src/video/renderers/opengl3/gl_include.h` that includes `<epoxy/gl.h>` natively and `<GLES3/gl3.h>` under Emscripten; the helpers include it.
- `scripts/setup-emsdk.sh` installs the toolchain (emsdk at the pinned commit, Emscripten 7.0.5, CMake 3.31 or later from PyPI if the system's is older), as `YQ:scripts/setup-emsdk.sh` does. `scripts/fetch-deps.sh` clones the pinned dependency tags (git, never archives) and builds them with `emcmake`. `scripts/build-wasm.sh` wraps all of it.
- **Language files** (`ENGLISH.DAT2`, `GERMAN.DAT2`, `DANISH.LNG(2)`) are built by `languagetool` at build time.
  - Preferred: under `emcmake`, CMake runs cross-built target executables through `CMAKE_CROSSCOMPILING_EMULATOR` (node, set by `emcmake`) **when the command names the target**. So `cmake-scripts/BuildLanguages.cmake` changes from `"$<TARGET_FILE:languagetool>"` to `languagetool`, and `languagetool` links with `-sNODERAWFS=1`. This needs no native dependencies.
  - Fallback: the PSP recipe (`.github/workflows/psp.yml:29-37`), a host configure with null backends and `--target build_languages`.
  - C1 picks one. The target-name change looks upstream-able too (section 7).
- Flags: `USE_MINIUPNPC=OFF USE_NATPMP=OFF USE_OPUSFILE=OFF USE_TOOLS=OFF USE_TESTS=OFF ENABLE_MODMANAGER=OFF` (D7), `USE_LIBPNG=ON` (built from source), `OMF_VIDEO_RENDERERS=opengl3`, `OMF_AUDIO_BACKENDS=sdl`. Keep `USE_PCH`; the precompiled headers must resolve (`<enet/enet.h>` from the submodule, no epoxy).
- Link starting point: `-sMIN_WEBGL_VERSION=2 -sMAX_WEBGL_VERSION=2 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1MB -sENVIRONMENT=web -lidbfs.js -sEXPORTED_RUNTIME_METHODS=...`. Do **not** add `-sFULL_ES3`: C3 removes the calls that needed it in the spike (D4).
- **Native:** the same CMake. A new option `USE_VNET` (default ON) builds `ext/vnet` and the vendored ENet with `enet_vnet.c`. With `USE_VNET=OFF` the build is exactly upstream's (system or vcpkg ENet). With `USE_VNET=ON` but no submodules checked out, configure stops with `git submodule update --init`.

**D2. ENet runs on vnet everywhere, through a replacement of ENet's operating-system layer.**
- **The interface:** ENet keeps all its socket and time calls in `unix.c`/`win32.c` (`enet_initialize`, `enet_time_get/set`, `enet_address_set_host(_ip)`, `enet_address_get_host(_ip)`, `enet_socket_create/bind/get_address/set_option/get_option/send/receive/wait/destroy/...`, `enet_socketset_select`). `ext/enet-vnet/enet_vnet.c` implements the same functions on vnet, and the build compiles it **instead of** `unix.c` and `win32.c`. No ENet source file is edited.
- **The context:** ENet has no context parameter, so the shim has one module-level `vnet *` that OpenOMF sets before `enet_host_create` (`omf_net_use(vnet *)` in a new `src/game/utils/net_vnet.c`).
  - A native direct-IP or lobby game uses `VNET_BACKEND_UDP`.
  - A room uses `VNET_BACKEND_RELAY_UDP` (native) or `VNET_BACKEND_RELAY_AUTO` (browser).
  - Tests use `VNET_BACKEND_LOOPBACK`. This is the main gain: two OpenOMF ENet hosts in one process with simulated delay and loss (section 4).
- **Mapping:**
  - An ENet socket is a vnet socket handle.
  - `ENetAddress.host` (IPv4, network order) is the vnet address's four bytes; the port is unchanged. vnet's `10.0.0.N` fits as is.
  - `enet_socket_send` gathers ENet's buffers into one datagram of at most 1100 bytes.
  - `enet_socket_receive` calls `vnet_poll` once per `enet_host_service` and then `vnet_recvfrom` until `VNET_EAGAIN`.
  - `enet_socket_wait` with a timeout is `vnet_wait` natively; in the browser it only polls (D5).
  - Options (`REUSEADDR`, `BROADCAST`, buffer sizes) are accepted and ignored; `NONBLOCK` is always true.
  - `enet_address_set_host` resolves through `vnet_resolve`, so `room-host:PORT` and `10.0.0.N` work.
- **MTU:** ENet's default MTU is 1392 bytes; vnet's datagrams are at most 1100.
  - After every `enet_host_create`, OpenOMF sets `host->mtu = 1100`. The `connect` and `verify_connect` handshakes then settle on `min(local, remote)` (`protocol.c:380-392`, `:983-992`), so a peer never sends more, even to an unmodified native peer.
  - ENet fragments larger reliable packets itself, so **no fragmentation shim is needed** (unlike `YQ:net_frag.c`).
  - `enet_vnet.c` still refuses anything over 1100 bytes and logs it.
- **Native builds use vnet too (the user's decision).** Direct IP play and the lobby run over vnet's UDP backend, rooms over its relay backends; ENet's OS layer is not built when `USE_VNET=ON`. A single code path is simpler, it puts the loopback backend under the netcode, and vnet's UDP backend already handles IPv4 and IPv6 sockets on Linux, macOS and Windows.
  - The cost is a native behaviour change under the hood (socket buffer sizes, `SO_REUSEADDR`). C4 compares native direct play and the lobby before and after, and reports any difference rather than adding an OS-socket path.

**D3. Main loop: `emscripten_set_main_loop_arg`, no ASYNCIFY.**
- `engine_run()` (`src/engine.c:176-425`) becomes `engine_frame(engine_ctx *)` plus a native `while` loop around it. The loop's locals (`gs`, `dynamic_wait`, `static_wait`, `frame_start`, `mouse_visible_ticks`, `debugger_proceed`, the startup countdown at `engine.c:191-201`) move into the struct.
- The accumulators (`STATIC_TICKS = 10` ms, dynamic ticks from `game_state_ms_per_dyntick()`, the `TICK_EXPIRY_MS = 100` cap, at most `MAX_TICKS_PER_FRAME = 10`) stay; requestAnimationFrame drives them.
- The `time_sleep_ms` calls (`engine.c:391`, `:416`) and the GL3 frame limiter (`gl3_renderer.c:470-479`) are skipped under Emscripten; `SDL_Delay` would busy-wait there.
- **Exit:** "quit" ends the main loop, runs `engine_close()` and `settings_save()` (now after `engine_run` in `main.c:290-303`), syncs IDBFS, and tells the page (`Module.omfExited`).
- **The blocking disconnect wait.** `net_controller.c:697-712` waits up to 3 s in `enet_host_service(host, &event, 3000)` for the peer to acknowledge. In a browser nothing can arrive during that wait. Change it to `enet_peer_disconnect_later` followed by a non-blocking flush, and let the host live on for a few frames (or `enet_peer_disconnect_now`). The same change is fine natively.
- The same `engine_frame` is what a hidden-tab pass calls (D5), so C2 builds it that way from the start.

**D4. Renderer: the existing OpenGL 3 renderer on WebGL2.** A software renderer is not needed. The renderer is about 1600 lines; the changes:
- **Context:** request ES 3.0 (`SDL_GL_CONTEXT_PROFILE_ES`, 3.0) under Emscripten (`sdl_window.c:173-176`), and skip the probe window in `get_availability` (`gl3_renderer.c:54-60`, `sdl_window.c:50-82`).
- **Shaders:** upstream's shaders become valid ESSL 3.00 with the fixes on the upstream branch (section 7). `load_shader` (`src/video/renderers/opengl3/helpers/shaders.c:60-86`) replaces the first line with `#version 300 es` and default `highp` precisions under Emscripten.
- **Paletted framebuffer:** it is `GL_RGBA16` (16-bit normalized), which WebGL2 cannot render to (`gl3_renderer.c:161`, `:233`). Use `GL_RGBA16F` with `EXT_color_buffer_float`. That is widely available and keeps `GL_MAX` blending; half floats encode `index/1023` exactly enough. Pass the matching type in `render_target_create` (`render_target.c:18`).
- **Read-backs:** `glReadPixels(GL_RED, GL_UNSIGNED_SHORT)` for HAR screencaps (`gl3_renderer.c:503`) and `GL_RGB` for screenshots (`:341`) become RGBA reads of the right type.
- **`glMultiDrawArrays`** (`object_array.c:134`) is not in WebGL2. Emscripten maps it to `WEBGL_multi_draw` only if the extension exists, so replace it with an index buffer of triangle pairs and one `glDrawElements` per batch.
- **Buffer mapping:** `glMapBufferRange`, `glFlushMappedBufferRange` and `glUnmapBuffer` (`vbo.c:12-22`) needed `-sFULL_ES3` in the spike. Use `glBufferSubData` from a CPU array instead.
- **Vsync:** swap interval -1 (`sdl_window.c:251`) does nothing on the web; requestAnimationFrame paces frames.
- **Screenshots** (F1) write PNGs into MEMFS; the page offers them as downloads (C6).

**D5. Hidden and slow tabs: a match keeps running while its tab is hidden.**
- **Why it matters:** a fight is two equal peers with rollback netcode. When one tab is hidden, the browser stops requestAnimationFrame and throttles timers to about 1 Hz.
  - That tab's clock stops; the other side predicts its inputs and keeps going.
  - ENet's timeouts, which OpenOMF sets as low as about 1 s in places (`enet_peer_timeout(peer, 4, 1000, 1000)`, `lobby.c:846`, `:1525`), then fire.
  - The design follows `YQ:` D10 and `DL:doco/browser/04b-hidden-slow-tabs.md`.
- **The mechanism:**
  - `vnet_config.wake` posts a message through a `MessageChannel` (not throttled).
  - While the page is hidden and a network game is running, that message runs one `engine_frame` pass without drawing (coalesced, at most one pass every few ms). The opponent sends every tick, so there are plenty of wakes.
  - A 250 ms timer keeps vnet's and ENet's deadlines moving when nothing arrives.
- **Hidden passes:** they run the static and dynamic ticks and `enet_host_service`, skip `video_render_*` and mute audio.
  - The HAR screencap read-back (`har.c:979`, `:1967`; `arena.c:249-252`) happens inside a dynamic tick. It needs a rendered frame, so skip it in hidden passes; it only feeds the post-fight screen.
  - Check, as `DL` did, that nothing sent over the network depends on a drawn frame.
- **The 100 ms tick-expiry cap** (`engine.c:353-354`) stays. After a long freeze, ticks that are lost are lost; the rollback netcode and its frame-advantage control (`net_controller.c:823-833`) absorb that.
- **A frozen tab:**
  - A short freeze recovers.
  - A long one ends with ENet's timeout and OpenOMF's normal "disconnected" handling, and the page says so in plain words.
  - Single player pauses while hidden, as now.

**D6. Audio.**
- **Mixer:** SDL_mixer is used only as a mixer (`Mix_OpenAudioDevice`, hand-built `Mix_Chunk`s, music through `Mix_HookMusic`, `src/audio/backends/sdl/sdl_backend.c`), so SDL2_mixer is built with no codec support.
- **Music:** PSM music is libxmp (`src/audio/music_sources/psm_source.c`). Opus (remix soundtracks, only from mods) is off, which the upstream fix makes possible (section 7).
- **Unlocking audio:** the audio context is resumed on the first key press or click. The page shows "click to start" if SDL2's port doesn't handle it already; check, don't assume.
- **Threads:** none. Single-threaded build; SDL's audio callback runs on the main thread.

**D7. Files and persistence.**
- **Resource files:**
  - Mounted at `/omf/resources` (MEMFS), filled before `main` by the page from its cache (D8).
  - `resources/openomf.bk`, `gamecontrollerdb.txt` and the language files are packaged with the build (`--preload-file`), as is `shaders/` at `/omf/shaders`.
  - The page sets `ENV.OPENOMF_RESOURCE_PATH=/omf` (`resource_paths.c:41` reads it).
- **Config and state:**
  - These live on IDBFS at `/persist/config` and `/persist/state` (`OPENOMF_CONFIG_PATH`, `OPENOMF_STATE_PATH`): `openomf.conf`, `SCORES.DAT`, `save/*.CHR`, `rec/`, `screenshot/`, `openomf.log`.
  - Loaded before `main`. Synced after `settings_save` (`main.c:302`, `mainmenu.c:32`, `arena.c:1684`, `sgmanager.c:93`), `sg_save` (`mechlab.c:179`, `:360`, `arena.c:379`), `scores_write` (`scoreboard.c:126`) and rec saves (`engine.c:171`, `arena.c:1656`), and on `visibilitychange`→hidden and `pagehide`.
  - One exported C hook (`omf_persist_changed()`) tells the page; the page owns the sync queue.
- **libconfuse is built** (otherwise `config.c:225-248` never loads or saves settings). The modmanager stays off in the first release (it needs zip, confuse and opusfile, and mods are a separate feature).
- **Browser defaults** (`settings.c:69-84`): windowed (not `fs_mode=1`), the canvas size, vsync off. Fullscreen only from a user gesture, through the page's button or F11 (SDL defers it to a gesture).
- **Console:** `console.c:234-237` sets stdin non-blocking and `console_tick` reads it every tick (`:331-344`). Under Emscripten, reading stdin calls `window.prompt()`, so stdin polling is compiled out there.

**D8. Game data: served by the site, cached in the browser.**
- **Unpacking:** `scripts/fetch-assets.sh` downloads the pinned zip (the pins table at the top, browser User-Agent, SHA-256 check) and unpacks `OMF2097/*` into the build output as `assets/` (61 files with the language files).
- **Delivery:** the page downloads them same-origin and keeps them in IndexedDB, keyed by the zip's SHA-256. It never fetches omf2097.com at runtime (no CORS, and the server checks the User-Agent).
- **No upload path:** the data is freeware and small (6 MB), and upstream ships it in its AppImage.
- **Licence text:** the zip carries no licence file. `doc/browser-port/data-hosting.md` records the source, the freeware status and upstream's own redistribution, and the deploy guide repeats it. **The user's decision (14 Dec 2026):** that is enough; the site serves the data.

**D9. Rooms, relay configuration and the menus. No vnet changes.**
- **Settings:** new `settings_network` fields, empty by default **in the code**: `net_relay` (WebSocket URL), `net_relay_udp` (native `host:port`), `net_relay_wt`, `net_relay_certhash`. The page sets them only from `web/config.js`, which ships with no relay. Natively the player sets `net_relay_udp` in `openomf.conf` or on the command line (`--relay`).
- **Host ("Start server"):**
  - With a relay configured, it creates a room. The host listens on `10.0.0.1:2097` and the menu shows "Room code K7M2QX" instead of the IP and port text (`menu_listen.c:205-215`).
  - Natively without a relay it behaves as today, and also offers "Host a room" when a relay is set.
  - The page gets the code through `Module.omfNetRoom(code)` for its room panel and invite link (`?room=K7M2QX`).
- **Join ("Connect to server"):**
  - The address field accepts a room code (six symbols from vnet's alphabet, any case) or `room:CODE`; the port field is hidden for a code.
  - The joiner creates a vnet context that joins the room and, once READY, calls `enet_host_connect` to `10.0.0.1:2097`.
  - `--connect room:CODE` on the command line does the same.
- **Connection order:** vnet connects asynchronously. The menu shows "Connecting to relay…" until READY, then the existing ENet connect flow continues (`menu_connect.c:124-` and `menu_listen.c:39-`). Both already poll `enet_host_service(host, &event, 0)` every tick.
- **Failures:**
  - `VNET_ENOROOM`, `VNET_EROOMFULL` and `VNET_ELIMIT` end the attempt with a plain message.
  - `VNET_ETIMEDOUT` and `VNET_ECLOSED` show "lost connection to the relay" and return to the menu.
  - A failed host room is not retried automatically.
- **Polling:** `vnet_poll` runs once per `enet_host_service` (inside `enet_vnet.c`), plus once per `engine_frame` when no ENet host exists but a context is connecting.
- **Room size:** a fight is two players, and the relay's default cap of 8 members is fine. Spectators over a room are not in this plan (`spec_controller.c` follows the lobby).
- **Lobby:** compiled in (natively, over vnet's UDP backend), hidden from the menu in the browser build.

**D10. No lobby in the browser (the user's decision).**
- The main menu's network submenu hides "Lobby" under Emscripten.
- The relay gateway that would bring the lobby to browsers is the vnet proposal `doco/proposal-udp-gateway.md`. If it is ever built, the browser lobby becomes:
  - a room with `gateway = "omf-lobby"`;
  - `net_lobby_address = room-gateway`;
  - the lobby's existing relay fallback (`openomf_lobby_match.erl:127-150`) for matches.
  - It would be a new chunk then.

**D11. Licences and reuse.**
- **Licences:** OpenOMF is MIT. vnet and ENet are MIT, so they can be linked and vendored. `YQ:` and `DL:` are **GPL-2.0-or-later**: their `web/` and `scripts/` files carry `SPDX-License-Identifier: GPL-2.0-or-later`.
- **The user's decision (14 Dec 2026):** the browser and vnet code in `YQ:` and `DL:` (the page under `web/`, the scripts, the tests, the net and hidden-tab glue) was contributed by the user to their own repositories, so it may be reused and adapted here: page structure, `config.js` rules, data cache, sync queue, hidden-tab mechanism, test layout and the code behind them.
  - Mark each adapted file with a line "Adapted from yquake2-browser web/<file>" (or the `DL:` path), and license it like the rest of this repo (MIT).
  - This covers only that port code. Do **not** copy anything from the upstream engines (Yamagi Quake II, Doom Legacy) or other third-party code in those repos.
  - `YQ:scripts/setup-emsdk.sh` comes from vnet's MIT script.

**D12. Determinism between browser and native builds.**
- **The simulation is fixed point:** `fixedpt` is int32 24.8 (`src/utils/fixedpt.h:16-17`), positions and velocities are fixed point (`src/utils/vec.h:37-40`), the RNG is a uint32 LCG (`src/utils/random.c:20-23`), and serialisation uses explicit widths. Wasm is little-endian and does not contract floating-point multiply-adds, so a wasm build should agree with x86_64 native.
- **Known exceptions** that call libm transcendentals inside the simulation, where musl (Emscripten), glibc and MSVC may differ in the last bit:
  - `src/game/protos/player.c:819-827`: the fire-pit orb path, `sinf`/`cosf` straight into `obj->pos`.
  - `src/game/scenes/arena.c:1363-1374`: scrap velocity, `sinf` and then an implicit float→fixedpt truncation, which looks like a bug of its own.
  - Fixing either changes the simulation, so existing REC files may play differently. Raise them upstream as issues with evidence; don't change them silently in the port.
- **Evidence:** C5 builds a headless wasm (null renderer and audio) and plays all 70 `rectests/*.REC` under node, comparing with native (`run_rectests.sh` does the native side). A failure there is a desync risk between browser and native players.

**D13. Page design.**
- The page (landing, data download progress, room panel, errors) gets its own look that fits OpenOMF and One Must Fall: dark steel and red, the arcade fighting-game feel. The look should be a choice, not a stock template.
- The page's structure and code may come from `YQ:` and `DL:` (D11); its look is OpenOMF's own. The canvas keeps the game's 320×200 aspect ratio with integer or "fit" scaling (the game's own scalers still apply).

---

## 3. Chunks

**Implementer tier:** **advanced** means design judgement across subsystems or hard-to-debug runtime behaviour; **standard** means well specified and mostly mechanical.

**Common rules for every chunk:**
- The reviewer runs the listed acceptance commands at the end.
- Paths are relative to the repo root.
- Each chunk keeps the native build (`USE_VNET=OFF` and `ON`) and `openomf_test_main` green.

**Order:** C1 → C2 → C3 → C4 → C5 → C6 → C7.
- C3 (renderer) may run in parallel with C2 once C2's main-loop change has landed.
- C4 (ENet over vnet) is native-first and may start after C1 in parallel with C2 and C3, if `CMakeLists.txt` edits are coordinated.

### C1. Emscripten build foundation (standard → advanced for CMake)

- **Goal:** `scripts/build-wasm.sh` builds `openomf.{html,js,wasm}` from a clean checkout with the pinned toolchain. Every compile and link blocker is fixed; nothing needs to run yet. Native builds are unchanged.
- **Work:**
  - Merge `claude/upstream-portability-fixes`.
  - Add submodules `ext/vnet` (v0.5.0) and `ext/enet` (v1.3.18).
  - Scripts:
    - `scripts/setup-emsdk.sh`: emsdk commit and Emscripten 7.0.5; CMake 3.31 from PyPI if older; writes `$DEPS_DIR/env.sh`.
    - `scripts/fetch-deps.sh`: git clones at the pinned tags. Builds SDL2_mixer (core files only), libxmp, zlib (`-DZLIB_BUILD_TESTING=OFF`, see section 5), libpng and libconfuse into `$DEPS_DIR/wasm-prefix` with `emcmake`/`emconfigure`.
    - `scripts/build-wasm.sh`.
  - CMake: the `if(EMSCRIPTEN)` branch in `Dependencies.cmake` and `CMakeLists.txt` (D1), the GL include shim (D4), and the languages via the node emulator or the host recipe (D1).
  - Code: the stdin console guard (D7), `USE_VNET` and the ENet submodule build natively (with `unix.c`/`win32.c` still, until C4), and the epoxy include switch.
- **Acceptance:**
  - `scripts/setup-emsdk.sh && scripts/fetch-deps.sh && scripts/build-wasm.sh` succeeds from scratch and a second run is a no-op check.
  - The language files are in the output.
  - `cmake -S . -B build && cmake --build build && build/openomf_test_main` passes natively, with `USE_VNET=OFF` and with `ON`.
  - No `-sFULL_ES3` and no GitHub archive downloads anywhere (grep the scripts).
- **Implementation notes (done 14 Dec 2026):**
  - **Layout:** `scripts/setup-emsdk.sh`, `scripts/fetch-deps.sh`, `scripts/build-wasm.sh` (each has `--help`); `cmake-scripts/EmscriptenDependencies.cmake` (the `openomf::` targets without `find_package`), `cmake-scripts/VendoredNet.cmake` (`USE_VNET`), `ext/enet-vnet/CMakeLists.txt` (ENet's build, where C4's `enet_vnet.c` goes); `src/video/renderers/opengl3/gl_include.h`. Build outputs go to `build-deps/` and `build-web/` (git-ignored).
  - **Output:** `build-web/openomf.{html,js,wasm,data}`, about 1.6 MB of wasm at `-O2`. Emscripten's default page for now (C2 brings the port's page). `openomf.data` holds `openomf.bk`, `gamecontrollerdb.txt` and the four language files at `/omf/resources` and `shaders/` at `/omf/shaders` (D7), each packaged from its source (or, for the languages, its build rule's output), with `LINK_DEPENDS` on all of them.
  - **Languages:** the node-emulator route works. `BuildLanguages.cmake` now has one `add_custom_command` per output file (rebuilt only when its text or `languagetool` changes) instead of a target that ran every build; otherwise every browser build would relink to repackage them. It also fixes upstream's `"{LNG2}"` byproduct typo. Native and node-built language files are byte-identical.
  - **Dependencies:** SDL2_mixer and libconfuse are compiled directly with `emcc` (SDL2_mixer's CMake wants an SDL2 package the port doesn't install; libconfuse's autotools need gettext's `autopoint`). libconfuse's lexer needs **flex** on the host (Arch: `pacman -S flex`). libconfuse declares `cfg_yylex_destroy` as `void` while flex defines it as `int`; wasm-ld turns that call into a trap, so `fetch-deps.sh` compiles a copy of `confuse.c` with the declaration fixed (an upstream libconfuse bug, worth reporting there). Each library has a stamp (pin, `RECIPE_REV`, `emcc` version, plus zlib's stamp for libpng and the SDL 2 tag for SDL2_mixer); a changed pin replaces its clone; a second run only checks.
  - **Renderer stopgaps until C3** (in `gl_include.h`): the `GL_RGBA16` constant and a `glMultiDrawArrays` prototype. Buffer mapping is done properly already: in the browser `vbo.c` keeps a CPU copy and uploads it with `glBufferSubData` on unmap, which is D4's design, so no `-sFULL_ES3`.
  - **`USE_VNET`:** ENet is built from `ext/enet` by `ext/enet-vnet/CMakeLists.txt` (with ENet's own configure checks), not with ENet's CMakeLists, so C4 can swap `unix.c`/`win32.c` for `enet_vnet.c`. vnet is `add_subdirectory(ext/vnet EXCLUDE_FROM_ALL)` with its tests, examples, relay and install rules off, and linked into `openomf_core` (unused until C4, so the linker drops it). Both are built without OpenOMF's warnings-as-errors flags (`-Werror`, `/WX`, `/we<N>`, `CMAKE_COMPILE_WARNING_AS_ERROR`), which are stripped around the two `add_subdirectory` calls. The browser configure refuses `USE_VNET=OFF` and the options in D1's flag list.
  - **CI:** every `actions/checkout` in `.github/workflows/` now has `submodules: true` (without it, the default `USE_VNET=ON` stops the configure). The PSP job configures with `-DUSE_VNET=OFF` (vnet's sockets are not for the PSP SDK). Not run on GitHub from this session: MSVC, MinGW and macOS builds of vnet with OpenOMF's flags are unverified until CI runs.
  - **`EMCC_LOCAL_PORTS`:** `env.sh` sets it for the sdl2 port; CMake keeps the value (`OMF_EMCC_LOCAL_PORTS`, refreshed whenever a configure sees `env.sh`) and passes it to every compile and link through `CMAKE_C_COMPILER_LAUNCHER`/`CMAKE_C_LINKER_LAUNCHER`, so a bare `cmake --build build-web` (an IDE, a fresh shell) never downloads the GitHub archive. Emscripten 7.0.5 never re-copies a local port once it has one (its early-out compares dates the wrong way round), so `setup-emsdk.sh` clears only the sdl2 port (`cache/ports/sdl2` and `embuilder clear sdl2`) after a new SDL 2 clone in an emsdk it manages. `build-wasm.sh` refuses a build directory configured with another emsdk.
  - **Review (independent reviewer, then fixes):** CI submodules and PSP (above), the local-ports leak, vnet under `-Werror`/`/WX`, packaged files that could go stale, script comments that misdescribed rebuilds, dependencies built without `-DNDEBUG`, a relative `DEPS_DIR`, and `--help` printing the SPDX line. All fixed. The reviewer also confirmed the per-file language rules (no-op builds no longer run `languagetool`), `USE_VNET` toggling in one build directory, identical ENet configure results natively and under Emscripten, and the `vbo.c` path.
  - **Console:** stdin polling compiled out under Emscripten (D7).

### C2. Runtime bring-up: main loop, platform, page skeleton, single player (advanced)

- **Goal:** single player runs in Chromium:
  - intro, menus, a one-player fight against the AI with sound and music;
  - quit returns to the page;
  - settings persist across reloads.
- **Work:**
  - `engine_frame` and the native loop around it (D3), and the sleep and limiter guards.
  - Browser defaults (D7); IDBFS mounts, `ENV` paths and the persist hook (D7).
  - The page skeleton `web/index.html`, `web/page.js`, `web/config.js` (relay empty, assets URL), `web/data.js`: download the assets once, check the SHA-256, cache them in IndexedDB, write them to MEMFS before `main`.
  - Audio unlock (D6); the F1, F5, F11, Tab and Backspace collisions with browser shortcuts (`engine.c:233-271`): call `preventDefault` only while the canvas has focus.
  - Gamepads through SDL2's Emscripten joystick; check the standard-mapping path with `gamecontrollerdb.txt`.
  - C2 can start before C3 by using whatever renders with the spike's shims, or a temporary `-sFULL_ES3`. C3 removes that.
- **Acceptance:**
  - `scripts/serve-wasm.sh` plus a Playwright test (`tests/web/singleplayer.js`, Chromium; a plain Node script as in `YQ:`): the page loads; the asset download completes; the canvas shows the start screen (pixel check of the menu's frame and rows, not exact; C3 brings the exact comparisons); key presses reach the menu.
  - A reload keeps a changed setting (for example the sound volume) and is served from the IndexedDB cache with no second asset download.
  - No page errors in the console.

- **Implementation notes (done 14 Dec 2026):**
  - **Result:** single player runs in headless Chromium (SwiftShader WebGL 2): intro, menus, the settings, a one-player fight against the AI with sound and music, and quit back to the page. `tests/web/singleplayer.js` (33 checks, stable over repeated runs) covers the acceptance list plus the arena, a setting saved mid-game and kept by a reload without quitting (the file-close watch), a setting saved at quit (the exit sync), and a tab hidden while the page loads the saved files. Failure proofs: `?persist=0`, the pre-review `page.js` (loses saved files on a hide during the load) and a `page.js` without the file-close watch each fail their checks. The test checks menu selections on the picture rather than counting key presses: OpenOMF repeats a direction held for 300 ms of game time, which a stalled headless frame can reach.
  - **Main loop (D3):** `engine_run` is now `engine_loop_begin`, `engine_frame` (the old loop body, its locals in `struct engine_loop`) and `engine_loop_end`; natively a `while` loop around `engine_frame`, in the browser `engine_run_browser` with `emscripten_set_main_loop_arg(..., 0, true)` (requestAnimationFrame, no ASYNCIFY). `main()`'s `goto exit_N` ladder became `main_close(stage)`, which the browser calls from the last frame before `exit(0)`. The two `time_sleep_ms` calls and the GL3 frame limiter are compiled out in the browser. Native: 294/294 unit tests (GCC with `USE_VNET` on and off, clang), and the game starts and quits cleanly under Xvfb.
  - **Exit (deviation from D3):** the game ends with `exit(0)` under `-sEXIT_RUNTIME=1` and the page's `Module.onExit` says so, as `YQ:` does; there is no `Module.omfExited`. A `main()` that fails to start returns 1 the same way, so the page shows "stopped with an error".
  - **Renderer items pulled forward from D4/C3** (all `__EMSCRIPTEN__` only, native unchanged): the ES 3.0 context; no probe window; `set_vsync` returns at once (SDL cannot set a swap interval before the main loop); the shader preamble (`#version 300 es`, default `highp` precisions and `#line 2`, so compile errors keep the file's line numbers); the paletted target as `GL_RGBA16F`/`GL_HALF_FLOAT` (`render_target_create` takes the pixel type now); RGBA reads for HAR screencaps (float, index = R×1023) and screenshots (packed to RGB). `glMultiDrawArrays` is used only where `WEBGL_multi_draw` is enabled on the context, else a `glDrawArrays` loop; C3 still replaces it with D4's index buffer. C3 also still owns the `EXT_color_buffer_float` check and message, the native comparison and the scalers.
  - **Shaders (both builds):** `palette.frag` clamps its output to [0, 1], since a float target does not clamp as a normalized one does (no change natively), and `rgba.frag` rounds the remap channel (`int(g * 255.0 + 0.5)`) instead of truncating, since half floats are not exact. With exact division the old truncation gave the same values, so native output is unchanged on llvmpipe (intro frame pixel-identical); with a driver that converts unorm16 by multiplying by 1/65535 the old code decodes 1, 2, 4 ... 128 one too low, so this is also an upstream fix candidate (section 7). The shaders still validate as GLSL 330 and, with the preamble, as ESSL 3.00 (`glslangValidator`).
  - **Browser defaults (D7):** `fs_mode` 0 and a 960x720 window under `__EMSCRIPTEN__` (`settings.c`); the canvas then follows the page's CSS size (SDL's resizable-window path), and the page keeps it 4:3. Full screen is the page's alone: `video_mode_from_settings` always gives a window in the browser (a saved `fs_mode` is ignored), the game's F11/Alt+Enter hotkey is compiled out, and the video menu's FS selector is disabled with a hint. SDL re-reads the canvas size only on a window `resize`, so the page sends one whenever the stage changes size (a `ResizeObserver`). Release builds also log INFO to stderr in the browser, which is the only place a player can read the log.
  - **Page (`web/`, adapted from `YQ:web/`, MIT):** `index.html`, `page.css` (a first dark-steel-and-red look; C6 does the design pass), `config.js` (`data.assets`, `relay: ''`, `testMode: false`), `data.js`, `page.js`. The build is `-sMODULARIZE=1 -sEXPORT_NAME=createOpenOMF -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 -sEXPORTED_RUNTIME_METHODS=FS,ENV,IDBFS,callMain`; the page sets `OPENOMF_RESOURCE_PATH=/omf`, `OPENOMF_CONFIG_PATH=/persist/config`, `OPENOMF_STATE_PATH=/persist/state` and `SDL_EMSCRIPTEN_KEYBOARD_ELEMENT=#canvas` (SDL takes keys only while the picture has the focus, so the browser and the page's buttons keep theirs), makes the audio context in the start click (SDL2 uses `Module.SDL2.audioContext`), takes F11 and Alt+Enter for its full screen and leaves F12, Ctrl+R and Ctrl+L to the browser. Gamepads: SDL2's Emscripten joystick; the page logs whether a pad has the browser's standard mapping. Test hooks only with `?test=1` from this machine: `args=`, `persist=0`, `idb=off`, `window.omfState`, `omfData`, `omfTest`.
  - **Output (changes C1's):** `build-web/site/` is the folder to serve: the page, `openomf.{js,wasm,data}` (no `.html`; Emscripten's default page is gone) and `openomf-assets.zip`. The page files are copied by their own target, so a page edit does not relink. `scripts/serve-wasm.sh` serves it (`tests/tools/serve.js`, 127.0.0.1 only).
  - **Game data (deviation from D8):** the site serves the pinned `openomf-assets.zip` unchanged (6 MB, one request, one SHA-256) instead of 55 loose files and a manifest (13 MB). `scripts/fetch-assets.sh` downloads it once into `build-deps/assets` (browser User-Agent, size and SHA-256 checked; `ASSETS_ZIP=` takes a local copy instead) and copies it into the site; it stops if `web/config.js` does not carry the pinned SHA-256. The page checks the size and SHA-256 again, keeps the archive in its own IndexedDB database (`openomf-data`, one record keyed by the SHA-256, older ones removed), and unpacks `OMF2097/*` with `DecompressionStream` into `/omf/resources` (sizes and CRC-32 checked) before `main`. A browser that cannot keep it still plays and says the data will be downloaded again.
  - **Persistence (deviation from D7):** no C hook. As in `YQ:`, the page wraps `FS.close` and writes IDBFS to IndexedDB a moment after a file opened for writing under `/persist` is closed (not `openomf.log`), with a 1 s change check as a safety net, on `visibilitychange`→hidden and `pagehide`, and after exit. This covers `settings_save`, `sg_save`, `scores_write` and the recordings without touching them.
  - **Audio:** SDL's dummy audio driver needs a thread, which this single-threaded build does not have, so tests run with the real Web Audio driver (headless Chromium has one). Chromium warns that SDL2 uses the deprecated `ScriptProcessorNode`; that is SDL2's choice.
  - **Load failures:** Emscripten's loader reports a failed `openomf.data` or `openomf.wasm` as an unhandled rejection and then waits for ever; while the page is loading it turns that (and `onAbort`) into "The game files could not be loaded" with a reload button.
  - **Review (independent reviewer, then fixes):** the page registered its hide and `pagehide` sync before IndexedDB had been read into `/persist`, so a tab hidden during the load wrote a half-read folder back and deleted the rest from IndexedDB (verified: 400 saved files down to 58); a missing `openomf.data` left the page on "Starting..."; Alt+NumpadEnter and a saved `fs_mode` let SDL make the canvas full screen on its own; the canvas size went stale when the stage alone changed size; the `gs->delay` sleep was still compiled in (netplay only); the test server died on `%00`; `onAbort` skipped the last sync; a failing IndexedDB write was retried every second without a word to the player (now once per change, with a note); and test gaps (the close watch, the hide during the load, WebGL errors that arrive as warnings). All fixed. The reviewer confirmed the `engine_frame` split line by line, `main_close` (each stage undone once, in the original order), the browser exit path, the half-float encodings, the read-backs, the preamble on every shader, and the data error paths.
  - **Not done here:** the blocking disconnect wait (`net_controller.c:697-712`) is for C4/C5. Screenshots (F1) land in `/persist/state/screenshot` and are kept, but the page does not offer them yet (C6). SDL message boxes (start-up errors) are the browser's `alert()`; C6 can route them into the page.

### C3. Renderer on WebGL2 (advanced)

- **Goal:** the GL3 renderer runs on WebGL2 without `-sFULL_ES3`. The arena, translucency, shadows, remaps, credits and every scaler (none, bilinear, CRT) look as they do natively.
- **Work:** everything in D4, under `__EMSCRIPTEN__` only where the native path must stay as it is. RGBA16F with an `EXT_color_buffer_float` check and a plain message if it is missing. Triangle-pair indices instead of multidraw. `glBufferSubData` instead of mapping. RGBA read-backs. The shader preamble.
- **Acceptance:**
  - A Playwright test compares the start screen, a menu and an arena frame from a REC played with `--play` at fixed ticks with native llvmpipe screenshots of the same ticks. Tolerance: palette-exact except the dither-noise pixels of `palette.frag`'s `noise()`.
  - The CRT scaler shows scanlines.
  - Native llvmpipe output is unchanged against `master` (the approach of section 7's shader check).

- **Implementation notes (done 15 Dec 2026):**
  - **Result:** the browser's pictures equal native llvmpipe's. `tests/web/render.js` (98 checks) takes the title screen, the main menu and six frames of `testing/recs/crystal-shirro.rec` in the browser and natively (`tests/render/native-snapshots.sh`, Xvfb, 640x480), with each scaler:
    - With no scaler, the title screen and the menu are equal pixel for pixel, and so are four of the six fight frames. The other two differ in 572 and 172 pixels (0.19% and 0.06%), in patches at most 2 rows tall; the test allows 0.25%, in patches at most 3 rows tall.
    - With bilinear and CRT, every channel is within 1/255, except within 3 pixels of those pixels.
    - CRT shows scanlines in both builds (half of the lit rows darker); bilinear does not.
    - A browser without `EXT_color_buffer_float`, or without WebGL 2, gets a plain message on the page and no `alert()`.
  - **Failure proof:** a browser build with C2's remap rounding reverted to the old truncation fails the test (title screen: 9 746 pixels differ).
  - **Regressions:** `tests/web/singleplayer.js` still 33/33. Native: 294/294 unit tests (GCC with `USE_VNET` on and off, clang).
  - **Native unchanged against `master`:** `master` (`740e7f7`) with only the snapshot option patched in, against the port's native build: 27 of 27 snapshots identical (title, menu and fight frames, every scaler). Before and after the index buffer: 27 of 27 identical too.
  - **The two differing frames are GPU precision, not the port:**
    - A fading sprite (the FIGHT and YOU LOSE texts) leaves out pixels by `palette.frag`'s `noise()`, a `tan()` of the row. `tan()` of large arguments differs between GPUs, so a row of the text is drawn in one picture and not the other.
    - At one shadow's edge, the four coverage samples of the squashed sprite fall on a texel edge, giving a shade darker or lighter.
    - A neighbourhood-colour rule could not describe these (the fading text is translucent, so its pixels are blends). The rule is a pixel count plus a shape: rows of a sprite or single pixels, never a patch taller than 3 rows.
  - **`--snapshot <frame>` (new option; deviation from "fixed ticks"):**
    - Up to 16 frames, counted from the first frame, the start countdown's included. Each frame advances the game by exactly one static tick (10 ms) instead of by the clock.
    - The global and the game-state random generators are seeded with 0. `game_state.c` seeds `gs->rand` from `time()` on its own, which made arena hazards (the lightning) differ between runs.
    - It writes `snapshot_<frame>.png` to the state directory and quits after the last frame. Repeated native runs give identical files (48 of 48).
    - In the browser the frames run back to back (`EM_TIMING_SETIMMEDIATE`, then `emscripten_unwind_to_js_event_loop`; `emscripten_exit_with_live_runtime` would keep the runtime alive and swallow the final `exit(0)`). 3500 frames take about 10 s.
  - **Index buffer (both builds; deviation: not `__EMSCRIPTEN__` only):** `object_array.c` draws each batch with one `glDrawElements` over a static `GLushort` buffer of triangle pairs `(0,1,2),(0,2,3)` per quad, the triangles the old fans made. The buffer is bound in the VAO. `glMultiDrawArrays`, its prototype and the `WEBGL_multi_draw` path are gone. One path for both builds, shown identical natively.
  - **`EXT_color_buffer_float`:** `setup_context` enables it under Emscripten and otherwise fails with a plain message. A failed WebGL 2 context says so in the same words.
  - **Error messages reach the page (pulled forward from C6):** `err_msgbox` under Emscripten hands its text to `Module.omfMessage` instead of SDL's `alert()`, and the page shows "The game stopped: ..." with a reload button.
  - **Already done in C2:** `glBufferSubData` instead of mapping, the RGBA read-backs and the shader preamble. The scalers needed no change. The `Unable to find uniform 'texture_size'` line at start is upstream's: `none.frag` and `bilinear.frag` do not use that uniform (section 7).
  - **Escape in full screen (the user's request):**
    - A browser leaves full screen on Escape before the page sees the key, which took Escape (back, in every menu) away from the game.
    - While the stage is full screen, the page now locks Escape with the Keyboard Lock API (`navigator.keyboard.lock(['Escape'])`; Chrome, Edge, Opera). A press goes to the game. Holding it leaves full screen, as the browser announces. The lock ends with full screen.
    - Firefox and Safari have no such API; there Escape still leaves full screen.
    - `tests/web/fullscreen.js` (13 checks; stable over 5 runs) uses real key presses: headed Chromium under `xvfb-run`, keys by `xdotool` (installed with apt for this). Keys that Playwright sends through DevTools never trigger the browser's own Escape, with or without the lock, so they cannot test this.
    - Failure proof: the page without the lock fails 5 checks (Escape left full screen and never reached the game).
    - The same change fits `YQ:` and `DL:`.
  - **Review (independent reviewer, then fixes):** no correctness bugs. The reviewer reran every suite and rebuilt HEAD with the old `object_array.c`; 14 fight frames came out byte-identical. Points fixed:
    - **Tolerance:** 768 pixels anywhere could hide a small wrong object. Now every patch of touching differing pixels must also be at most 3 rows tall (the real ones are 2), and the scaled frames' margin is 3 pixels instead of 4. A 6x6 fault the old rule passed now fails.
    - **Snapshot frames:** they always render, so a hidden window cannot skip or misname one.
    - **Network games:** `--snapshot` is refused with `--listen`, `--connect` and `--lobby`.
    - **Clock:** the native clock reads are exactly as before (two reads), and snapshot mode keeps the cursor's auto-hide clock running.
    - **`native-snapshots.sh`:** it deletes only a folder it made (a `.native-snapshots` marker), refuses an empty path, and stops the game itself inside `xvfb-run` after `TIMEOUT` seconds, so a timeout leaves no Xvfb behind.
    - **`fullscreen.js`:** its header claims only what it checks.
  - **Left as they are:**
    - Only `EXT_color_buffer_float` is accepted. `EXT_color_buffer_half_float` alone would also do for the target, but the float read-back of the HAR screencaps needs checking there; that mostly concerns mobile, which is out of scope (C6).
    - The render test has no credits frame; no input-free path reaches it. Remaps and translucency are covered by the fight frames.
    - F1 on a snapshot frame replaces that picture with a screenshot.
  - **Small:** the page has an empty inline icon, so browsers do not request a missing `/favicon.ico` (a 404 in the console). `tests/tools/png.js` decodes the game's PNGs in Node, so the comparison involves no browser colour handling.

### C4. ENet over vnet, rooms in the game (native first) (advanced)

- **Goal:** two native builds play a fight through a local vnet relay by room code, and two native builds still play by IP as before. An automated test runs two ENet hosts with the real `net_controller` over vnet's loopback backend.
- **Work:**
  - `ext/enet-vnet/enet_vnet.c` (D2), compiled instead of ENet's `unix.c`/`win32.c` when `USE_VNET=ON`.
  - `src/game/utils/net_vnet.c` with the context lifecycle and status (state, room, error) for menus and the page.
  - MTU 1100 after every `enet_host_create` (`menu_listen.c:142`, `:163`; `menu_connect.c:76`; `lobby.c:952`, `:995`).
  - The relay settings (D9), the menu changes in `menu_listen.c`/`menu_connect.c`, and `--connect room:CODE` and `--relay`.
  - The non-blocking disconnect (D3).
- **Tests:**
  - `tests/net/` shell end-to-end, after `YQ:tests/net/lib.sh`: build vnet's relay (`ext/vnet/relay`, Go), start it on localhost, then two `openomf` processes under `xvfb-run` with `SDL_AUDIODRIVER=dummy`. One hosts with `--listen` and a relay and prints the room code from the log; the other joins with `--connect room:CODE`. Both play recorded inputs (`--rec` on each side) and the test checks that both REC files end with the same winner and score.
  - The same over direct IP with no relay.
  - A loopback unit test, run under `ctest`, that drives two ENet hosts through `enet_vnet.c` with `VNET_BACKEND_LOOPBACK` and impairment (5% loss, 80 ms delay, jitter). It checks that ENet connects, reliable data arrives in order, and a 1000-byte reliable packet is fragmented under the 1100 MTU.
- **Acceptance:** the tests above, plus a manual check that a native `USE_VNET=ON` build still reaches the real lobby (`--lobby`) over vnet's UDP backend.

- **Implementation notes (done 15 Dec 2026):**
  - **Results:**
    - `openomf_test_main`: 298 of 298 (GCC, `USE_VNET=ON`), with 4 new tests in the suite "ENet over vnet" (`testing/test_enet_vnet.c`).
    - `tests/net/test-fight.sh room`: pass. Score 88000 to 0 on both sides; 321 of 321 moves equal in the two RECs.
    - `tests/net/test-fight.sh ip`: pass. 92800 to 0; 338 of 338 common moves equal.
    - `T_IMPAIR=lat=40,jit=10,loss=2 tests/net/test-fight.sh room` (vnet's impairment on both games): pass. 78400 to 0; 294 of 294; the log shows the impairment was applied.
    - **Interop:** `OPENOMF_BIN_host=<a build from before C4, ENet's unix.c> tests/net/test-fight.sh ip`: pass. A plain ENet peer and an ENet-over-vnet peer agree on MTU, play the match to the end, and their arena hashes agree.
    - **Builds:** native GCC and Clang with `USE_VNET=ON`, GCC with `USE_VNET=OFF` (the system ENet, as upstream), and `scripts/build-wasm.sh` all build without warnings in the changed files. `tests/web/singleplayer.js` still passes (33 of 33).
  - **`ext/enet-vnet/enet_vnet.c`** (D2) replaces ENet's `unix.c`/`win32.c` when `USE_VNET=ON`. ENet's own sources are unchanged.
    - A socket is a slot in a 64-entry table that names a vnet context and a vnet handle.
    - The context is the one set by `enet_vnet_use()` while a host is created. Without one, a default UDP context (IPv4) is created on first use and destroyed by `enet_deinitialize()`. So direct IP play and the lobby need no code changes beyond the MTU.
    - `enet_vnet_forget(ctx)` detaches the sockets of a context about to be destroyed: they then drop what they send and receive nothing, so a late `enet_host_destroy` is safe.
    - **Send:** the buffers are gathered into one datagram. Anything over 1100 bytes is refused, logged ("refused a datagram of N bytes…"), and makes `enet_host_service` return an error. `VNET_EAGAIN`/`EIO`/`ENOTCONN` count as "try again".
    - **Receive:** one `vnet_poll` per drain, then `vnet_recvfrom` until `EAGAIN`. Truncated datagrams are skipped; non-IPv4 senders are ignored (ENet 1.3 addresses are IPv4).
    - **Wait:** `vnet_wait` natively. It always reports "readable" (also when the wait ended early at a deadline of vnet's own, or the backend cannot wait: loopback, browser), and ENet's service loop reads and checks its own timeout. Without a real wait that loop spins, so browser code calls `enet_host_service` with a timeout of 0 (D5).
    - **Addresses:** `enet_address_set_host` takes dotted quads or a host name through `vnet_resolve_host`. Unlike D2's sketch, it does not take `room-host:PORT`: the game connects to the room's host as `10.0.0.1:2097` (`net_room_host_address`), so ENet never sees a relay name.
    - **Not done:** `listen`/`accept`/`connect` and `enet_socketset_select` return errors (ENet's UDP hosts never call them).
  - **`src/game/utils/net_vnet.c`:** the room's vnet context (`RELAY_UDP` natively, `RELAY_AUTO` in the browser, 4 sockets), its status for menus and the page (`net_room_get_status`: state, hosting, code, relay round trip, transport, error sentence), and release.
    - A released room is destroyed by `net_room_tick()` once no ENet socket uses it, so a menu can drop the room before or after its host.
    - Room codes are 6 characters of `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` on port 2097. `room:` may prefix them.
    - **The rule for CONNECT's address field:** `room:CODE` is always a room. A bare code is a room only when a relay is configured (always in the browser), so a 6-letter host name such as `server` stays a host name in a build without a relay.
  - **Menus:**
    - Native: NETWORK PLAY gains HOST A ROOM when the build has rooms and `net_relay_udp` is set. START SERVER shows "Connecting to the relay…", then "Room code XXXXXX…", or the relay's error.
    - Browser: the lobby is hidden, START SERVER is a room, CONNECT has no port field.
    - CONNECT shows a status line and, for a room, "The room's host did not answer." if the host does not reply within 5 s of entering the room.
  - **Settings (D9):** `net_relay_udp` (native), `net_relay`, `net_relay_wt`, `net_relay_certhash` (browser; C5 replaced the browser three with the page's environment, see C5's notes). All are empty by default: the relay's address is not in the source.
  - **Command line:**
    - `--relay host:port` is used instead of `net_relay_udp` for one run (`net_room_set_relay_override`), never through the settings, which the game also saves during a run. With `--listen` it hosts a room.
    - `--connect room:CODE` joins one.
    - `--rec` now works in network games too (it was ignored there). The arena always records; this only names the file. A candidate for section 7.
  - **MTU:** `host->mtu = 1100` after every `enet_host_create` on the IP and lobby paths (`net_set_mtu`), and inside `net_room_enet_host_create` for rooms.
  - **Non-blocking disconnect (D3):** `net_controller`'s 3-second blocking loop at the end of a match is now `enet_host_flush` + `enet_peer_disconnect_now`. The peer is told at once; if that datagram is lost, its side times out as before. It is still a section 7 candidate.
  - **`arena_end`** logs "Match over: player N won, score A to B". The test compares this line between the two sides; the RECs hold no result.
  - **D2's native behaviour change, as measured:**
    - Receive buffer: 256 KB with both ENet and vnet. Send buffer: ENet asked for 256 KB; vnet keeps the OS default. No effect in the tests.
    - `SO_REUSEADDR`: the game set it after `bind`, where it does nothing, so leaving it unset changes nothing.
    - Windows: vnet turns off the ICMP "connection reset" error on its sockets. Not tested here (no Windows machine).
  - **Lobby (acceptance item not met here):**
    - `lobby.openomf.org` resolves (45.79.158.117). The build from before C4 and this one behave identically for 25 s each: both bind port 2097 and send to the lobby, and neither gets an answer.
    - This container receives UDP replies only from DNS: an NTP query to `pool.ntp.org` gets none. So the lobby could not be reached by either build, and the result says nothing about C4.
    - **Still to do:** on a machine with normal UDP, run `openomf --lobby` once with a C4 build and confirm "Connection to server succeeded".
  - **Deviations from the plan:**
    - **The fight is played with live key presses, not REC playback.** Live input exercises the real input path of both games. `test-fight.sh` runs each game on its own Xvfb with no key repeat and presses keys with `xdotool`: walk, punch twice, turn round. Each side's `--rec` records the match.
    - **Input pattern:** the robots always face each other and can cross, so a fixed pattern can leave the host backing into a wall. That is the likely cause of one direct IP run that had not ended after 300 s (there were no screenshots then). The host now alternates right-right-left with left-left-right, so every second round walks towards the joiner wherever it is.
    - **Reliability after that change:** 9 of 10 runs passed (3 direct IP, 6 room, 1 impaired room), in 138-168 s each. One room run had still not ended after 300 s; both games then quit cleanly. Its cause is unknown: it came before the test kept screens. Now, when a match does not end, the test keeps its folder with both screens (`*-stuck.png`) and the logs. It is a test-input problem until such a capture shows otherwise.
    - **What the test compares:** the outcome lines from the log; the REC headers (minus the controller lines); and the moves over the common length of the two RECs. The two sides leave the arena a few ticks apart, so the last moves may differ (at most 10 extra are allowed). It also checks that the games report "arena hashes agree" and no mismatch, and that both games exit with status 0 when told to quit (the whole shutdown: controllers, rooms, ENet, vnet).
    - **The loopback unit test drives ENet hosts, not `net_controller`.** `net_controller` needs a full game state (scenes, HARs, resources). The test sends 120 numbered reliable packets, one of 1000 bytes and one of 5000, and checks they arrive in order under 5% loss, 80 ms delay and jitter. The real `net_controller` over an impaired network is covered by `T_IMPAIR` in `test-fight.sh` instead.
  - **Tools:** `scripts/build-relay.sh` builds vnet's relay (Go) into `build/relay/vnet-relay`. `tests/net/lib.sh` (adapted from `YQ:tests/net/lib.sh`) starts it and the games. Each game has its own config and state folders and its own Xvfb. Each game takes about 1.5 cores on software GL.
  - **Review (independent, after the first push), fixed:**
    - `--relay` was put into the settings, and they are saved mid-run (leaving the main menu, the arena), so a crash could keep it in `openomf.conf`. Now an override inside `net_vnet.c`.
    - Browser: CONNECT ignored `--connect room:CODE` from the page's `args` (empty field); now it starts from `net_connect_ip`. `--lobby` there pressed a button that does not exist (NULL); now checked.
    - `enet_socket_wait` reported "nothing" when `vnet_wait` returned 0 at a deadline of vnet's own before the timeout, so `enet_host_service(h, &e, T)` could return early. Unused by the game (all timeouts are 0), fixed anyway.
    - A room whose ENet host could not be made still showed its code; now it is closed with a message.
    - `test-fight.sh`: the games' exit status is checked; the joiner's "ready" wait is a check; two empty outcomes no longer count as "the same".
    - Not changed: `--lobby-addr` has the same save-during-the-run problem as `--relay` had (upstream code); a section 7 candidate.
  - **Left for C5:**
    - Browser rooms are compiled but untested: `RELAY_AUTO` needs the page's `config.js` relay (the settings above), and the wake (D5) is not wired.
    - `Module.omfNetRoom` and the page's room panel.
    - Measuring WebSocket against WebTransport under impairment.

### C5. Browser netplay, hidden tabs, determinism check (advanced)

- **Goal:** two browser tabs fight through a relay by room code. A browser tab and a native build fight each other. A hidden tab keeps the match alive (D5). Wasm and native agree on all rectests.
- **Work:**
  - `RELAY_AUTO` with `config.js`'s relay (WebTransport, falling back to WebSocket).
  - The page's net glue: `Module.omfNetRoom` and status, the room panel, the invite link.
  - The wake / `MessageChannel` hidden passes and the 250 ms timer (D5).
  - The headless wasm build (`OMF_VIDEO_RENDERERS=null`, null audio, `-sNODERAWFS`, `-sENVIRONMENT=node`) and `tests/determinism/run.sh`, which plays all 70 RECs natively and under node and compares the outcome lines `run_rectests.sh` checks. SDL's video init under node may need the dummy driver or a guard; find out in the chunk.
- **Tests:**
  - Playwright with two contexts and a local relay (`-dev-cert` for WebTransport, as in `YQ:tests/web`): host, join by code, a scripted fight (key presses on both sides), both pages report the same winner. Run over WebSocket and over WebTransport.
  - Hide the host tab for 5 s mid-fight (reuse whatever `YQ:tests/web` does to make a tab hidden and throttled; CDP `Page.setWebLifecycleState` is one option); the match continues and ends normally.
  - A native build joins a browser host.
- **Acceptance:** the above, plus the determinism script reports 70 of 70 equal. If D12's libm cases make a REC differ, the chunk stops and reports with the evidence.
- **Implementation notes (done 15 Dec 2026):**
  - **Determinism (`tests/determinism/run.sh`): 70 of 70 RECs equal** between a native Debug build and the headless wasm under node (about 20 s).
    - The headless build is `-DOMF_WASM_HEADLESS=ON` with the null renderer and audio: `-sENVIRONMENT=node -sNODERAWFS`, no preloaded data, and `tests/determinism/node-env.js` copies `process.env` into the game's environment. Under it, a failed joystick init ("Gamepads not supported" under node) is not fatal.
    - Each REC is played on its own (`--seed 1 --warp --play`, null renderer and audio, `--log-trace rec`). The script compares the `[rec]`/RECTEST trace up to the first "closing controller" (after that the trace depends on wall-clock time), plus the exit status. SHOULDFAIL.REC must fail and the others must pass natively.
    - The trace now carries `arena_state_hash` every 10 ticks (`rec_controller.c`), so a difference shows the tick where the two diverged, not only the result.
    - `--seed <n>`: the game seeded both RNGs from `time()`, so two native runs of one REC could already differ. A candidate for section 7.
    - **A real bug, found by this check:** `player.c` (the `UA` tag, Shadow's grab) read a projectile's userdata as a `har` to get its AF data. The field is at the same offset in both structs on 64-bit by luck, but not on wasm32, where the move was NULL and an assert fired. It now asks `projectile_get_af_data` for projectiles. The native trace is identical before and after. **A section 7 candidate** (it would also hit any 32-bit native build).
    - D12's libm cases made no REC differ (none of the 70 reaches them, or musl and glibc agree there).
  - **The relay comes from the page, not the settings (a change to D9):** `net_relay`, `net_relay_wt` and `net_relay_certhash` are gone from the settings. The page (`config.js`, or the loopback-only test knobs `relay=`, `relay_wt=`, `relay_cert=`) sets `OMF_NET_RELAY`, `OMF_NET_RELAY_WT` and `OMF_NET_RELAY_CERTHASH` in the game's environment. So the address is never saved in `/persist`, and a site changes relays by editing `config.js` alone. Old config files with those keys still load (unknown keys are ignored). Native keeps `net_relay_udp` and `--relay`.
  - **Room status:** `net_vnet.c` publishes `{state, hosting, code, transport, rttMs, maxMembers, error, errorText}` to `Module.omfNetStatus` whenever it changes, and the code to `Module.omfNetRoom` once a hosted room is ready. The page shows it in `#net`: connecting, the room code with an invite link (`index.html?room=CODE`) and a copy button, joined, or the error. `?room=CODE` (validated against the code alphabet) turns the start button into "Click to join room CODE" and adds `--connect room:CODE`. The panel is functional only: C6 designs it.
  - **Hidden tabs (D5), `src/platform/web.c`, adapted from `YQ:`:** while the tab is hidden and a network game is on (a room, or a released room still carrying a match), a pass runs `engine_browser_frame` without drawing. Passes come from vnet's wake (a `MessageChannel` message, so it is never run inside vnet's own callback), a ticker worker (`web/ticker.js`, 20 ms) and a 250 ms timer. The page suspends audio while hidden. `Module.omfHidden` counts passes by source.
  - **Tests (`tests/web/netplay.js`), all passing:**
    - `ws` and `wt`: two pages, a local relay (`-dev-cert` for WebTransport), the host gets a room with `--listen`, the joiner opens the invite link; pilot and robot picked with key presses on both pages; the host's player fights (the C4 pattern). Both pages log the same "Match over" line and "arena hashes agree", no mismatch, no page error; the transport is checked (`relay-ws`/`relay-wt`). Matches took 124-147 s.
    - `hidden-host`: the host's tab is hidden for 5 s in the middle of the fight (imitated as in `YQ:`: `document.hidden`, a visibilitychange event, animation frames held, timers floored to 1 s). The match goes on and ends normally. Measured: 144 passes a second while hidden (464 by a wake, 249 by the ticker, 6 by the timer in 5 s).
    - **Failure proof:** `NETPLAY_SABOTAGE=nowake` (no wake, no ticker) leaves the timer only: 1 pass a second, and the check fails as it should.
    - `hidden-start`: the host's tab is hidden right after its click; the game still gets through its start-up, opens the room and lets the joiner in while hidden.
    - `native-joins`: a native build (USE_VNET, on Xvfb, keys by xdotool) joins a page's room on the relay's UDP port and the fight ends the same on both.
  - **WebSocket against WebTransport under impairment:** `NETPLAY_IMPAIR=lat=40,jit=10,loss=3` (vnet's own impairment, a seed per player) on both pages: both transports finish the match with agreeing hashes. That is all this measures: the game's rollback hides 40 ms and 3% loss on either transport, and nothing compares the two more finely.
    - **No round-trip figure:** the page's `rttMs` is the relay's KEEPALIVE round trip for the room's own context, and once a match starts that context belongs to the ENet host (released), so the status stops updating. Showing the match's ping (C6, if wanted) needs `net_room_tick` to report on the released context carrying the match, or `net_controller`'s `ctrl->rtt`.
    - **Not measured here:** TCP's head-of-line blocking. vnet's impairment drops whole datagrams above the transport, so over WebSocket it behaves like loss on WebTransport. Real packet loss under the WebSocket's TCP needs `tc netem`, which this container lacks (no `tc`, no NET_ADMIN). Measure it on a real network before deciding anything from it; `RELAY_AUTO`'s order (WebTransport first) stays.
  - **Screenshots during hidden passes:** a pass skips rendering, so an F1 screenshot asked for in a hidden tab is taken on the next visible frame.
  - **Review (independent, after the first push), fixed:**
    - **A tab hidden right after the click never started its network game:** hidden passes waited for the game to have started, but only frames get it through the start-up countdown. Passes now run from the click on (`Module.omfNetPending`). Proved first with the new `hidden-start` scenario against the old build: 0 passes, the room never made.
    - The test read the page's log (`omfOut`/`omfErr`), which keeps only the last 20000 lines of each; a long fight at the DEBUG level can pass that, so a fault early in the match could be dropped, and hidden-host's "the joiner did not lose the host" sliced a log that could shift. The test now keeps the whole log from the page's console messages, in order.
    - The hidden-tab driver now stops on `exit()` and on a crash (`onExit`/`onAbort`), and an exception inside a hidden pass goes to the page's crash path (the page's error handler only reports failures while loading).
    - The room panel is rewritten only when what it says changes: `rttMs` changes at every keepalive, and the panel is `aria-live`.
    - `tests/determinism/run.sh` brings the headless build up to date at every run (it built only when it was missing, so it could compare a stale wasm).
    - Not changed: a WebAssembly trap inside an animation frame (not an `abort()`) leaves `browser_loop_ended` unset; that is C2's frame loop, not the hidden passes, and the page shows the crash.
  - **Found on the way, not fixed:** `log.c`'s `drop_log` ignores each target's own level and uses only the global one, so `log_add_stderr(LOG_INFO)` prints DEBUG lines when `--log-level DEBUG` is given (the tests rely on the global level). A section 7 candidate.

### C6. Page polish, design, UX (standard, with a design pass)

- **Goal:** the page is pleasant and clear.
- **The user's requirement (15 Dec 2026):** the page must be **flashy, well designed and tailored to the game's style**: One Must Fall's robots-and-arena look (D13), not a plain tool page. Start the chunk with a design pass (the `frontend-design` skill): a chosen palette, type, motion and texture that read as OMF; the room panel, invite link and errors styled to match. C5's page (`#net` panel, status lines) is functional only and is restyled here.
- **Work:**
  - The landing page with the OMF look (D13); data download progress.
  - Host and join panels; the invite link and copy button; join-from-link (`?room=`).
  - Plain-words failures for every `VNET_E*` (the WebGL 2 and `EXT_color_buffer_float` messages are in since C3; C6 gives them the design).
  - The fullscreen button; downloads for screenshots and RECs from `/persist/state`; a key-binding hint overlay.
  - Mobile is out of scope; the page says so.
- **Acceptance:**
  - Playwright screenshots of each page state at a desktop size.
  - Every error path is triggered in a test (bad code, relay down, room full).
  - No console errors.
  - Lighthouse accessibility ≥ 90 on the landing page.
- **Implementation notes (done 15 Dec 2026):**
  - **The design (the user asked for "flashy, well designed and tailored to the game's style"):** the page borrows One Must Fall's own screens rather than a generic game look. Every colour is sampled from the game: the title emblem (chrome letters on a stippled blood-red plate in a steel rim, green eyes) and the pilot screens (blue grid panels in a double green frame, green stat bars, yellow for what is picked).
    - **The hero:** before the start, the picture shows one of the five arenas (Stadium, Danger Room, Power Plant, Fire Pit, Desert), drawn pixel-sharp from the game's own `ARENAn.BK`. `page.js` reads the BK background and palette in about 30 lines of JS (header, the animations skipped by their next-offset chain, the 8-bit image, 6-bit VGA colours). The arena's lights come up once the data is ready (a short flicker, the page's only motion; none with reduced motion).
    - **Panels:** the start panel, the console under the picture and the sheets are the game's blue grid panels. The download progress and the ping are its stat bars.
    - **Chrome on a red plate means One Must Fall itself:** the `OpenOMF` nameplate and the Start button.
    - **Type:** Big Shoulders Display (tall, heavy, condensed, like the emblem's lettering) for the nameplate, Start, room codes and the ping number. Chakra Petch (squared, technical) for everything else, in sentence case. Both are OFL, cut to Latin-1 and served from `web/fonts/` (46 KB in all; `web/fonts/README.md` has the source and the commands).
    - **Considered and cut:** the emblem's gold circuit traces as decoration. The masthead stays compact so that the arena is the one bold thing.
    - The favicon is an SVG drawn for the page after the emblem (a red plate, a steel rim, green eyes), not taken from the game.
  - **The ping (asked for by the user):** `net_controller` reports the opponent's ping at every heartbeat (`web_net_ping`, `Module.omfNetPing`), and -1 when the connection ends. It is the arena's own number (`arena.c` shows `rtt / 2`), so the page and the game never disagree. The console shows it at most twice a second, from character selection to the end of the match, with five bars (40, 70, 110, 170 ms; green, yellow when fair, red when poor), the transport (WebTransport or WebSocket), and a `role="meter"` with words for screen readers ("A good connection, 17 ms"). On the test relay: 17-19 ms, five bars.
  - **Online from the start panel (more than the plan asked):** with a relay, the start panel also offers "Host a room" (`--listen`) and "Join" with a code field, as well as Start. The code is checked on the page (6 symbols of vnet's alphabet; spaces and dashes are dropped, lower case is accepted) with a plain message. The game's NETWORK PLAY menu still works the same.
  - **The console under the picture:** the room while there is one (its code in large yellow letters, the invite link and "Copy invite link"), else the keyboard hint; the ping; Keys, Your files, Full screen.
  - **Keys:** a sheet over the picture with the default bindings of both players and the page's keys (Esc, F1, F11), where to change them, and that Help in the game lists each robot's special moves. Escape or "Back to the game" closes it and gives the game the keyboard again.
  - **Your files:** screenshots (F1, `state/screenshot`) and match recordings (`state/rec`), newest first, as downloads (blob URLs, revoked when the sheet closes).
  - **Phones and tablets:** with only a coarse pointer, the start panel says a keyboard or gamepad is needed. Start stays, for a gamepad.
  - **Room errors in plain words** (the game's own text, `net_vnet.c`, shown in the console in the warning colour). The browser's hint is now what a player can do ("Check your connection and try again in a minute."), not a question about the relay's configuration. Tested: no such room, relay down, room full.
  - **Room full needs a relay with `-max-members 2`.** The relay's default is 8, shared with the other ports, so on the shared relay a third player gets into the room and the game then reports "The room's host did not answer." (C4's 5 s check), not "That room is full". Rooms of two for OpenOMF would need vnet to let a room's creator set its limit: a candidate for the vnet MVP document's list, not done here.
  - **Load failures** now read "The game files could not be loaded. Check your connection and reload the page." The technical cause goes to the console.
  - **Found by the old tests, fixed:**
    - The stage's width came out fractional (890.66 px), so the canvas did not hold exactly 4:3 and an element screenshot took in a row of the rim; `singleplayer.js`'s health-bar check missed by 3 px. The width is now rounded down to a multiple of 4 px (CSS `round()`), so the picture has whole pixels and is sharper. The rim is drawn outside the stage.
    - My `display: block` on the Start button overrode its `hidden` attribute, so it showed while loading (the screenshots showed it). `[hidden]` now always wins.
    - `render.js` sized the stage for the old 1 px border and `fullscreen.js` expected the old button text; both updated.
  - **Review (independent, after the first push), fixed:**
    - **Browsers without CSS `round()`** (Chrome before 125, Firefox before 118, Safari before 15.4) got a 320x240 picture: a width with an unknown function inside `var()` falls back to `auto`, not to the line before. The rounding is now inside `@supports`, last in the file (placed earlier, the plain widths overrode it and the canvas went back to 890.66 px).
    - The code field showed about 3 of the 6 characters (`ch` ignores letter spacing); it now fits six W's (checked by the test). `maxlength="6"` cut "M48 MVR" and "M48-MVR" before the page could strip the separator; the field now takes a pasted invite link too, and the test joins with "abc-def".
    - `#include` order in `net_controller.c` (CI's clang-format check).
    - "Room" and "is open" lost their spaces around the code in the text (screen readers, copying).
    - The room status was a live region that appeared together with its first words, which many screen readers do not announce. `#netstatus` is now always rendered (`role="status"`) and only its text changes.
    - The loading test never showed the stat bar (the download was held back whole). The test server can now send a file slowly (`serve(root, port, { slow })`), and the test checks the bar moves.
    - Smaller: the BK parser returns nothing if 64 animations pass without the end marker; "Copy invite link" selects the link where there is no clipboard API (plain http away from this machine) and its reset timer is cleared; the font check looks at the loaded `FontFace`s; the phone layout is compact; buttons whose sheet is open are green, so yellow means only the focus and the room code; the sheets' grid is calmer under text; the footer lines up with the masthead.
    - **Found while re-running: the host's ping only went when the network controller was freed**, which after an opponent leaves depends on what the game does next (one run in three waited over 60 s). The meter now goes on the disconnect itself.
  - **Tests:**
    - `tests/web/page.js`: 57 checks with a screenshot of each state in `build-web/screens` (loading, ready, ready with the online part, the join form's refusals, running, keys, files with a real F1 screenshot downloaded and checked as a PNG, a phone, a room hosted and joined from the start panels with the ping on both sides, the ping gone when the opponent leaves, the three room errors, a page that cannot load the game), and no console errors in any of them.
    - `tests/web/lighthouse.sh`: Lighthouse accessibility **100** on the landing page, with and without the online part.
    - Still passing after the review fixes: `singleplayer.js` 33/33, `fullscreen.js` 13/13 (under `xvfb-run`), `render.js` 98/98, `netplay.js` ws, hidden-start and hidden-host, unit tests 298/298 (GCC, Clang) and 294/294 (no vnet).

### C7. Deployment guide, docs, release packaging, one-shot test runner (standard)

- **Goal:** someone else can build, test and deploy it.
- **Work:**
  - `doc/browser-port/README.md` (status, settled decisions), `building.md`, `deploy.md` (static site plus vnet relay: Caddy, nginx and Apache examples, WebTransport certificate, UDP 443, `-origins`), `playing-online.md`, `data-hosting.md` (D8), `code-facts.md`.
  - `scripts/package-release.sh`: the web bundle, plus a native Linux build with vnet.
  - `scripts/test-all.sh`: native tests, rectests, determinism, net end-to-end, Playwright.
  - The README section for the fork, as `YQ:README.md` has.
- **Acceptance:** a fresh clone, `scripts/test-all.sh` green, and the deploy guide followed in a container (as `YQ:tests/deploy` does).
- **Implementation notes (done 15 Dec 2026):**
  - **Docs:**
    - `doc/browser-port/README.md`: what it is, the documents, quick start, settled decisions, status, known limits, licence.
    - `building.md`, `deploy.md`, `playing-online.md`, `data-hosting.md`, `code-facts.md`.
    - The fork's section in the root `README.md`.
    - The messages quoted in `playing-online.md` are the real texts of `web/page.js`, `web/data.js`, `net_vnet.c`'s `describe()` and the two menus. A room is not closed when its host leaves: vnet keeps it while anyone is in it, and closes it after 30 minutes idle.
  - **`scripts/build-native.sh`:**
    - Default: `build/`, Debug, vnet, tests and tools. `--release` builds `build-release/` (Release, vnet). `--no-vnet` builds `build-novnet/`.
    - UPnP and NAT-PMP are on only when their headers are installed.
  - **`scripts/package-release.sh`:**
    - **Site package:** the page files, checked against CMake's `OMF_PAGE_FILES`; any other file in `web/` is refused. It holds the three build files and the pinned `openomf-assets.zip`, which is checked against `fetch-assets.sh`, and whose `config.js` must have `relay: ''` and `testMode: false`. Also `LICENSE`, `licenses/` (every bundled library), `MANIFEST.txt` and `SHA256SUMS`.
    - **Native Linux package:** a Release `USE_VNET=ON` build, refused if it is older than the sources. `resources/` holds `openomf.bk`, the language files, `gamecontrollerdb.txt` and `OMF2097/*` from the pinned zip. Also `shaders/`, `README.txt`, the licences, and a manifest with the `NEEDED` libraries.
    - Both tarballs are reproducible (byte-identical on a second run).
  - **`scripts/test-all.sh`:**
    - Adapted from `YQ:`: one line per step; exit 77 is a SKIP, never a PASS.
    - Every step runs in its own process group, and a marker variable finds leftovers.
    - It builds what is missing (native, no-vnet, release, relay, wasm, and `npm ci` in `tests/` when Playwright is not found), then runs the unit tests, the rectests, determinism, the native fights, the browser suites and the deployment test once per web server.
    - Playwright 1.63.0 is pinned in `tests/package.json`.
  - **`tests/deploy/check-deploy.sh` + `deploy.js`:**
    - Follows `deploy.md`'s marked blocks with the packages: Python's static server, and Apache, nginx and Caddy with the guide's own configuration.
    - TLS uses a self-signed certificate for `game.example.org` in Let's Encrypt's layout. The relay runs with the guide's `-wt` flags on the same certificate.
    - Chromium maps the name to 127.0.0.1. `--ignore-certificate-errors-spki-list` covers HTTPS; WebTransport also needs `--webtransport-developer-mode`, because QUIC refuses a certificate that no known root issued.
    - The browser part:
      - the hooks do nothing on the deployed page;
      - the data downloads through the site;
      - a room is hosted and joined through the invite link, and both sides pick a pilot and a robot;
      - the ping is checked, and its transport: WebTransport behind TLS, WebSocket for the static server;
      - the packaged native game, from a fresh home directory, joins a third page's room and reaches "network peer is ready".
    - Right after the fight, with both pages open: the relay's `/stats` must show data forwarded and no drops (`rate_limited`, `ws_queue_drops`, `wt_datagram_drops`, `wt_rx_queue_drops`). Read later, once the pages have closed, the WebTransport counters sometimes counted datagrams still on their way to a closed page.
    - Behind the proxy, a forged `X-Forwarded-For` must not reach the relay: 33 WebSockets with 33 forged addresses, and the 33rd is over the relay's per-address cap of pending WebSockets. A negative control, the relay reached directly with `-trust-forwarded-for`, answers 101 to all 33.
    - Afterwards: the relay's log (every room closed again), its limits over the whole run, the server's error log, and leftover processes.
  - **Acceptance (15 Dec 2026):** a fresh clone of this branch, with emsdk and SDL 2 reused from another checkout (`EMSDK_DIR`, `SDL2_DIR`; the wasm libraries and the game data fetched and built afresh), ran `scripts/test-all.sh`: **21 of 21 steps passed** in 24 minutes, on 4 cores, with the builds already made. That covers the builds, both unit suites (298 and 294 tests), the rectests, determinism (70 of 70), both native fights, the six browser suites, and the deploy check behind the static server, Apache, nginx and Caddy (45 of 45 browser checks each).
  - **Review** (independent, after the first commit): its findings are fixed:
    - the rectests step passed when a game crashed;
    - the stale-build check died silently of SIGPIPE, and missed ENet, vnet and the site's own game files;
    - the clone command named the default branch, which has no port;
    - nginx could not get its first certificate, and lacked IPv6;
    - `-udp ''`, and `-trust-forwarded-for` on a relay reached directly;
    - ETags of two builds of one commit (unpack with `--touch`);
    - the licence paths ignored `EMSDK_DIR`/`SDL2_DIR` (which the fresh clone then hit);
    - the room-full message, and smaller points.
    - A test that a forged `X-Forwarded-For` does not reach the relay was added; with the relay reached directly, a negative control showed that the check fails as it should.
  - **Found by the deployment test:**
    - Caddy 2.6's `encode` does not compress `application/wasm` or `application/octet-stream` by default, so the guide's Caddyfile now has a `match` list. Caddy sends no `Content-Type` at all for `.data`, so the Caddyfile names one (`@data`) and the list then covers it.
    - Caddy's HTTP→HTTPS redirect always names port 443. That is right on a real server; the test accepts it.
    - A Release build logs only to `openomf.log`, and the resource path line comes before the log file is opened (section 7). The test reads the file.
    - `--version` exits with status 1 (section 7), so the guide's unpack block does not run it; the test checks its output separately.

### After C7: gamepads and the TV spike (19 Dec 2026)

From the first run of the Android TV spike (`tools/android-tv-spike`, a Shield with a DualShock 4):
- **Player 1's controller.** Upstream defaults player 1 to the keyboard, so with only a pad the character selection
  could not be done until the settings named the pad. Now `setup_local_player()` (`game_state.c`) picks: the
  configured pad if it is connected; otherwise the pad that last moved the menus (`joystick_menu_pad()`), if the
  menus were last used with a pad and not the keyboard; otherwise the keyboard. Two players on one machine keep
  upstream's rule for player 1 (the menu pad may be player 2's).
- **A configured pad that is missing** no longer overwrites the setting with the keyboard (`reconfigure_controller`):
  on a TV a Bluetooth pad often appears only at its first button press, after the game has started.
- **A pad registered twice** (SDL's `SDL_CONTROLLERDEVICEADDED` for a pad that is already open) is now kept once;
  twice, every press would act twice: Start would open and at once close the pause menu, a direction would move two
  rows. That would explain the user's report (the pause menu opened but nothing could be chosen, then stopped
  opening), but it did not happen with a scripted pad in Chromium, so the game now logs pads added and removed and
  the pause menu's actions (with the device they came from) to check it on the TV.
- **The pause menu, settled by the TV's log (0.4).** Choosing in it worked; VIDEO OPTIONS and HELP do nothing
  because upstream has no action behind them (`arena.c` creates them with a NULL callback). Start stopped working
  after the DS4's Share: the app turned Share (Back) into Escape, the WebView left that Escape unhandled, Android made
  a fallback Back of it, and the app sent Escape again, about 110 times a second for good. The game debounced the
  keyboard and the pads together, so with Escape always "held" every Start looked like a repeat. Fixed twice: the
  app drops fallback Backs in a game, and `game_state_menu_poll` debounces the keyboard and the pads each against its
  own previous state (`menu_last_keyboard`, `menu_last_gamepad`).
- **Two players with two pads (0.5).** From the TV's second log: TWO PLAYER GAME opened the character selection and
  closed it at once. The input menu's JOYSTICK 2 saved SDL's game-controller name ("Standard Gamepad") where
  JOYSTICK 1 and the lookup use the joystick name, so player 2's pad was never found (upstream: `menu_input.c`); and
  `_setup_joystick` then leaves a controller with no pad, whose first poll says "closed", which the selection takes
  as leaving. Now JOYSTICK 2 saves the joystick name, and `setup_local_players()` (`game_state.c`) never leaves a
  player without a working controller: player 2's set pad if connected; player 1 as before (the menus' pad unless it
  is player 2's); else player 2 takes another connected pad when player 1 is on a pad and player 2's pad was set or
  player 1 got the menus' pad (a TV: two pads play with no settings), else player 2's keys.
- **The determinism check** compares the traces up to "REC finished" (a new trace line where the REC ends), as it
  already did up to "closing controller": a REC that ends with its match (JAG-DESTRUCT) let the game run idle ticks
  until the scene change, as many as the wall clock allowed, and one more idle state hash in the wasm showed as a
  difference twice in nine runs.
- **The start panel answers a pad** (A or Start presses the focused button, the D-pad moves between them), and the
  page's `layout: 'fill'` shows only the picture (deploy.md, section 3).
- `tests/web/gamepad.js` (`web-gamepad`) covers all of this.

### Not in this plan

- The browser lobby (D10); spectating over rooms; the modmanager and opus soundtrack mods in the browser.
- A native Windows build with vnet (upstream's MSVC and MinGW builds keep working with `USE_VNET=OFF`; with `ON` it should work because vnet supports Winsock, but it is untested here).
- Touch controls.

---

## 4. Testing resources and conventions

- **Native packages** (Ubuntu): `libsdl2-dev libsdl2-mixer-dev libxmp-dev libenet-dev libepoxy-dev libpng-dev libconfuse-dev libcunit1-dev libopusfile-dev`, plus `xvfb` and `glslang-tools` for checks. Arch: the matching `sdl2 sdl2_mixer libxmp enet libepoxy libpng libconfuse cunit opusfile xorg-server-xvfb glslang`.
- **Rendering:** natively under `xvfb-run -s "-screen 0 1280x800x24"` with `LIBGL_ALWAYS_SOFTWARE=1` (Mesa llvmpipe) and `SDL_AUDIODRIVER=dummy`. Set `OPENOMF_RESOURCE_PATH`, `OPENOMF_STATE_PATH` and `OPENOMF_CONFIG_PATH` to temporary directories.
- **Browser:** the preinstalled Chromium and Playwright. Pass `--trace off` unless debugging.
- **Relay:** Go builds `ext/vnet/relay/cmd/vnet-relay`; `-dev-cert` for WebTransport in tests.
- **REC files:** `rectests/*.REC` (70), with `run_rectests.sh <build-dir>` for native.
- **Network:** GitHub archive downloads are blocked in the development environment, and git clones work. Every dependency is fetched with git (section 5).

## 5. Spike results (14 Dec 2026, throwaway code in the session scratchpad, not in this repo)

- **Emscripten 6.0.13 and 7.0.5 both work.**
  - Every OpenOMF source (199 files: core, OpenGL 3 renderer and helpers, SDL audio backend) compiles and links into `openomf.{html,js,wasm}`: about 1.9 MB of wasm at `-O1`, JS about 460 KB.
  - The compile used upstream sources plus four shims, which section 7's fixes and C1 replace:
    1. An epoxy header shim (`<GLES3/gl3.h>` plus `<stdbool.h>`/`<stddef.h>`).
    2. A `GL_RGBA16` constant.
    3. A `glMultiDrawArrays` prototype.
    4. An `opus_load_memory` stub.
  - The link needed `-sFULL_ES3` for buffer mapping (D4 removes it).
  - On a strict `-std=c11` the build also needs `realpath`/`mkdtemp`/`fileno` declarations; CMake's default `gnu11` has them.
- **Emscripten 7.0.5 notes:**
  - It still ships the SDL2 (2.32.10) and SDL2_mixer (2.8.0) ports.
  - Its zlib port moved to 1.4.
  - zlib's own `infcover` test target no longer links under 7.0 (coverage runtime split out of `libclang_rt.builtins`), so build zlib with `-DZLIB_BUILD_TESTING=OFF`.
  - vnet v0.5.0 builds without warnings under 7.0.5, and its `scripts/test-browser.sh` passes in full.
- **Ports and GitHub archives:**
  - Emscripten's ports download `github.com/.../archive/...` tarballs, which return 403 in the development environment.
  - `EMCC_LOCAL_PORTS` works for `sdl2` (its port has a `SUBDIR`) but **not** for `sdl2_mixer` or `zlib` ("lacks .SUBDIR attribute").
  - So SDL2_mixer, zlib and libpng are built from git clones (D1, C1). SDL2_mixer's core sources build with `-sUSE_SDL=2` and no codec defines.
- **ENet's `unix.c`** compiles under Emscripten only with `-DHAS_SOCKLEN_T`. It is not used once `enet_vnet.c` exists (D2).
- **Game data:** the asset zip downloads with a browser User-Agent (HTTP 406 for curl's default).
- **Not run:** the wasm build in a browser. That needs D3's main-loop change, so C2 is the first run.

## 6. Code facts (networking)

- **All networking is ENet over UDP.** ENet calls are confined to `src/controller/net_controller.c`, `src/controller/spec_controller.c`, `src/game/scenes/lobby.c`, `src/game/scenes/mainmenu/menu_listen.c`, `menu_connect.c` and `src/main.c` (`enet_initialize`).
  - The only other network code is `src/game/utils/nat.c` (UPnP via miniupnpc, NAT-PMP via libnatpmp, both off here).
  - There is no TCP, HTTP or WebSocket anywhere.
- **Channels** (from `NETWORKING.md`): 0 is lobby (reliable), 1 is peer-to-peer setup (clock alignment, menus; mixed), 2 is fight events (unsequenced inputs, reliable starts). Each ENet host has 3 channels.
  - Hosts: `menu_listen` makes 1 peer, `menu_connect` 1, the lobby 2 (lobby plus opponent).
- **Peer-to-peer:**
  - `menu_listen.c:120-170`: binds a random port from 1024-65535, or `net_listen_port_start`..`end`; NAT mapping; shows the IP and port.
  - `menu_connect.c:60-100`: `enet_host_create(NULL, 1, 3, 0, 0)`, `enet_address_set_host`, port from the field (default 2097), then `enet_host_connect`.
  - Both poll `enet_host_service(..., 0)` every tick until connected, then create `net_controller`s.
- **Lobby:**
  - `lobby.c:1035-1050`: `net_lobby_address`:2098, ping interval 100 ms.
  - It receives opponents' real IPv4 address and port (`PRESENCE` packets, `lobby.c:1176-1213`) and tries direct connects (`lobby_try_connect`, `lobby.c:837-850`, timeout `enet_peer_timeout(peer, 4, 1000, 1000)`). The server relays the match when both fail (`PACKET_RELAY`, `lobby.c:1368`).
  - `net_controller` copies fight events to the lobby peer for result tracking and spectators (`net_controller.c:297-300`, `332-336`, `928-933`, `999-1004`).
- **Blocking:** the only blocking ENet call is the disconnect wait (`net_controller.c:697-712`, up to 3 s per call); every other `enet_host_service` has timeout 0.
- **The rollback netcode** (`net_controller.c`) sends all unacknowledged inputs every tick with `ENET_PACKET_FLAG_UNSEQUENCED` on channel 2, plus game-state hashes; a hash mismatch ends the match. Clock alignment uses an average RTT (`avg_rtt`, outliers beyond 2 SD dropped). Frame advantage is exchanged and the faster side is delayed (`:823-833`).
- **Relay cost:** WebSocket's head-of-line blocking delays every input behind a lost TCP segment, which rollback feels directly. WebTransport (unreliable datagrams) is clearly better for fights, so `RELAY_AUTO`'s order is right. Measure both in C5 with vnet impairment.

## 7. Upstream-able fixes (branch `claude/upstream-portability-fixes`, off `master` `740e7f7`)

Each commit was verified with a native Debug build (GCC, `-Werror`) and `openomf_test_main` (294 tests passing):

| Commit | Change | Verified by |
|---|---|---|
| `audio: Fix the build with USE_OPUSFILE=OFF` | adds the missing `opus_load_memory()` stub; before, linking failed with an undefined reference | `-DUSE_OPUSFILE=OFF` builds and links |
| `utils: Fix the build with USE_LIBPNG=OFF` | the `!PNG_FOUND` stubs used `PERROR` (gone), old function names and a mismatched `const char *` signature; `vga_image.c` included `<png.h>` unused | `-DUSE_LIBPNG=OFF` builds |
| `video: Include stdbool.h/stddef.h where the GL helpers use them` | `shaders.h`, `texture.c` and `vbo.c` relied on `<epoxy/gl.h>` pulling those in | builds against `<GLES3/gl3.h>` in the spike |
| `shaders: Keep the GLSL valid for GLSL ES 3.00 as well` | the `gl_FragCoord` redeclaration, non-constant global initializers, implicit int→float conversions and uniform initializers, rewritten in forms valid in both dialects | every shader passes `glslangValidator` as GLSL 330 and as ESSL 300; start-screen rendering with and without the CRT scaler is pixel-identical to `master` under Mesa llvmpipe |

**Candidates for later, for the user to decide on:**
- `BuildLanguages.cmake` as C1 changed it: per-file rules that name the `languagetool` target (so cross builds run it through `CMAKE_CROSSCOMPILING_EMULATOR`), and the `"{LNG2}"` byproduct typo. It works for the browser build (C1).
- The non-blocking disconnect (D3), done in C4.
- From C4: `--rec` in network games (it was silently ignored), the arena's "Match over" log line, and `--lobby-addr`, which is written into the settings and so saved to `openomf.conf` when the game saves them during the run (leaving the main menu); a crash then keeps the override.
- `rgba.frag`'s rounding of the remap channel (C2): `int(texel.g * 255.0 + 0.5)` instead of a truncation that is off by one on drivers that convert unorm16 by a reciprocal multiply. `palette.frag`'s explicit clamp is only needed for float targets, so it is port-only unless upstream wants it.
- `main()`'s cleanup as `main_close(stage)` and the `engine_frame` split (C2): only if upstream wants a browser build; on their own they change nothing natively.
- The libm determinism issues in D12: report them as issues, not patches.
- From C7 (seen while testing the packaged Release build; not changed in the port):
  - `openomf --version` and `--help` exit with status 1 (`main.c`), so a script cannot tell them from a failure.
  - `log.c`'s `drop_log()` ignores its `threshold` argument and compares with the global level, so a target's own level
    (`log_add_file(..., LOG_INFO)`) never applies: with `--log-level DEBUG` the log file gets the debug lines too.
  - With `XDG_CONFIG_HOME` or `XDG_STATE_HOME` set, `resource_paths.c` uses that directory itself, with no `OpenOMF`
    subdirectory, so `openomf.conf` and the state files land directly in, for example, `~/.config`.
  - `resource_path_init()` logs the config, state and resource paths before `main()` opens the log file, and a Release
    build has no other log target, so its `openomf.log` never says where the game looked for its files.
- After C7 (gamepads): keeping a configured but missing pad in the settings; registering a re-announced pad once;
  player 1 playing with the pad the menus were used with when no pad is configured; debouncing the menus' keyboard
  and pads apart; JOYSTICK 2 saving the joystick name (a plain bug: a pad set as player 2's was never found when its
  two SDL names differ), and never leaving a player with a gamepad controller that has no pad.
- From C3: the index buffer instead of `glMultiDrawArrays` (GL ES and WebGL have no multidraw; native output identical); `--snapshot` with the fixed seeds as a rendering-test aid; and the `texture_size` uniform that `none.frag` and `bilinear.frag` do not use, which makes `bind_uniform_2f` log an error at every start.

## 8. Open questions

None. Revision 1's questions were answered on 14 Dec 2026 (section 0, items 4-7): serving the data (D8), reusing the `YQ:`/`DL:` port code (D11), native ENet over vnet (D2), and the relay (the same unadvertised relay as the other ports). New questions found during a chunk go here.
