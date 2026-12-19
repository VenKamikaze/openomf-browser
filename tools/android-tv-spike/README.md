# Android TV spike: WebView and input

A throwaway APK that answers one question before any real Android TV work starts: **can a plain Android WebView run
the browser ports on an NVIDIA Shield, and how do the Shield remote and a gamepad reach the game?**

It is one full-screen WebView with three things in it:

- **A launcher** (`assets/www/launcher.html`). From it you can run the diagnostics, play the bundled OpenOMF, give
  OpenOMF a relay, or open any other port by URL (yquake2-browser, say). It also switches the gamepad remap.
- **A diagnostics page** (`assets/www/diag.html`). It checks:
  - WebGL2 (renderer, an ESSL 3.00 shader, float targets);
  - WebAssembly, including a real compile of `openomf.wasm`;
  - IndexedDB (8 MB) and the storage quota;
  - audio without a click, and its latency;
  - WebSocket and WebTransport to your relay;
  - the Gamepad API, Keyboard Lock, full screen, workers, `DecompressionStream`, and the pointer media queries;
  - the frame rate over 5 s.

  It shows every Android key and stick event next to the DOM key event it turns into. It then saves a JSON report.
- **The OpenOMF site** from `build-web/site`, bundled. It plays with no server and no network, except for online
  play.

The pages are served at `https://appassets.androidplatform.net/`, a secure origin intercepted by the app (no server,
no `file://`). That gives IndexedDB, streaming WebAssembly and WebTransport the same footing as on a real site.

## What it should tell us

| Question | Where to look |
|---|---|
| Does WebView expose the Gamepad API (and the `gamepadconnected` event)? | Diagnostics, "Gamepad API" panel |
| What does each remote and controller button become in a page: a DOM key, or nothing? | Diagnostics, "What each button becomes in the page" |
| Which remap does OpenOMF accept: `native` (Android key events into the WebView) or `js` (DOM key events in the page)? | Play OpenOMF with each |
| WebGL2 and 60 fps on the Tegra X1? | Diagnostics, "Web platform" and "Frame rate" |
| Does audio start without a click, and with what latency? | Diagnostics, "Audio"; the "Test tone" button |
| Does WebTransport work in WebView, or does it fall back to WebSocket? | Diagnostics, "Relay test" (set a relay in the launcher first) |
| Does element full screen work (`onShowCustomView`)? | Diagnostics, "Full screen" button; F11 in OpenOMF |

## Findings: first run (0.1, Shield, DualShock 4)

The device was a SHIELD Android TV (`mdarcy`, the 2019 Pro) on Android 11 (API 30), with WebView 159. The pad was a
DualShock 4 (`054c:05c4`) over Bluetooth. The report and logcat cover the diagnostics; OpenOMF was also played with the
default remap, `native`.

- **The web platform is all there:**
  - WebGL2 on the Tegra (GLSL ES 3.00, float targets, max texture 4096).
  - WebAssembly: `openomf.wasm` compiles in 61 ms.
  - IndexedDB (8 MB written in 46 ms, read in 39 ms) and a 10.7 GB quota.
  - WebTransport and Workers. `DecompressionStream` is there too.
  - Audio running with no click (48 kHz, 5 ms base latency).
- **Frame rate:** a steady 59.9 fps with no long frames. The display runs at 3840×2160 at 59.94 Hz; the UI is
  1920×1080 at density 2, so the page has 960×540 CSS pixels.
- **The Gamepad API works.** The DS4 shows as "Wireless Controller (STANDARD GAMEPAD ...)" with `mapping: "standard"`,
  17 buttons and 4 axes. 15 buttons were seen pressed, including the D-pad as buttons 12 to 15. Not seen: 8 and 16,
  that is Share and PS.
- **Pad buttons make no DOM key events.** A, B, X, Y, L1/R1, L2/R2, the stick clicks and Start all give "no DOM key
  event": the WebView sends a gamepad's events to the Gamepad API only.
  - The DS4's D-pad is a hat (`AXIS_HAT_X/Y`), not DPAD keys. The WebView takes those motion events, so Android
    synthesizes no DPAD keys from them. That is why 0.1 could not move the focus with the pad.
  - Share arrives as `KEYCODE_BACK`. Clicking the touchpad arrives as `BUTTON_SELECT` from a separate "Touchpad" device,
    then a `MENU` fallback. Only that one makes a DOM key, and it is "Unidentified".
- **The remap gets the game playable:** with `native`, OpenOMF played well with one DS4.
- **With `off`, OpenOMF plays with the pad itself** (through the Gamepad API), with three problems:
  1. Player 1 stayed on the keyboard until the game's input settings named the pad ("joystick 1"); until then the
     character selection of a one-player game did not answer.
  2. Start opened the pause menu, but nothing in it could be chosen. After a few openings, Start stopped opening it.
  3. There was no way to fill the screen.
- **Not yet known:**
  - the Shield remote (none of its keys are in this log);
  - the `js` remap in the game;
  - the relay test.

## Changes in 0.3

For the three problems above (the game's changes are in `doc/browser-port/PLAN.md`, "After C7"):

1. **Player 1 plays with the pad the menus were used with** when no pad is configured, so with `off` the pad works
   from the start. A pad set in the game's settings still wins, and a configured pad that has not appeared yet (a
   Bluetooth pad often wakes only at its first press) no longer resets the setting to the keyboard.
2. **The pause menu:** it could not be reproduced with a scripted pad in Chromium. A pad announced twice is now
   kept once (twice, Start would open and close the menu in one press). The game also logs what it needs to settle
   it: run the log below, open the pause menu and try to choose something, and send the lines with `Gamepad` and
   `Pause menu` in them.
3. **The game fills the screen:** the app serves OpenOMF's `config.js` with `layout: 'fill'`, so the page shows only
   the picture, as large as 4:3 allows. The app itself is already full screen.

## Changes in 0.5

From the two-pad log: TWO PLAYER GAME showed the character selection for an instant and went back to the main menu.
OpenOMF's input menu saved "JOYSTICK 2" under a different name from the one it looks the pad up by, so player 2's
pad was never found, and a player with a pad that is not there makes the selection close at once. Now player 2 always
gets a working controller: the pad set for player 2 if it is found; else, when player 1 plays with a pad, the other
pad (so with two pads, TWO PLAYER GAME needs no settings); else player 2's keys. Your saved setting works as it is.

## Changes in 0.4

From the 0.3 log: choosing in the pause menu worked. VIDEO OPTIONS and HELP do nothing in OpenOMF itself (upstream
has no action behind them, with a keyboard too). After one press of Share, the app looped: Share is Back, the app
sends Escape for it, the WebView left that Escape unhandled, Android turned it into a fallback Back, and the app sent
Escape again, some 110 times a second until the app was closed. The game took Escape as held, and every Start as a
repeat of it. Now the app drops fallback Backs in a game (logcat says "fallback Back dropped" once per press), and
the game no longer lets the keyboard's keys and the pad's buttons block each other.

## Also in 0.3

On the start panel a pad's A or Start presses Start (with `off`, the WebView gives the page no keys for it).
With the remap at `native` or `js` the pad is taken by the app and the game sees keys instead, as in 0.2.

## Install on the Shield

1. **Turn on developer options.** On the Shield, go to Settings → Device Preferences → About and select **Build** 7
   times. Then turn on Settings → Device Preferences → Developer options → **Network debugging** (or **USB debugging**
   with a USB cable).
2. **Install the APK** from a computer on the same network (Arch: `pacman -S android-tools`):

   ```sh
   adb connect SHIELD_IP:5555        # accept the prompt on the TV the first time
   adb install -r app-debug.apk
   ```

   Without adb: copy the APK to the Shield (a USB stick, or a "send files" app). Then open it with a file manager and
   allow that app to install unknown apps.
3. **Start it** from the apps row ("Browser ports TV spike"), or run:

   ```sh
   adb shell am start -n io.github.venkamikaze.tvspike/.MainActivity
   ```

The APK is signed with a debug key. An APK built on another machine has another key: `adb uninstall
io.github.venkamikaze.tvspike` first.

## Test steps

Keep a log running on the computer the whole time:

```sh
adb logcat -s TvSpike:V chromium:V | tee spike-logcat.txt
```

1. **Diagnostics.** Choose "Run the diagnostics" and wait about 10 s for the checks and the frame-rate test. Left and
   Right go through the buttons at the top, Up and Down scroll the results. Then:
   - Press every button on the remote and on the controller: A, B, X, Y, the D-pad, both sticks (move and click), the
     shoulders and triggers, Start, Back, Home and Play/Pause. Note what the right-hand panels show.
   - Choose "Test tone": do you hear it? Choose "Full screen": does it change anything?
   - **Back** (or B) saves the report and returns to the launcher. The page also saves it after the checks and every
     10 s while new events come in, so nothing needs a click; "Save report" also copies it to logcat.
2. **OpenOMF, remap `native`.** In the launcher, set "Gamepad to keys" to `native`, then choose "Play OpenOMF". Press
   Select or A on Start. In the game:
   - Move through the menus with the D-pad and the left stick. A selects; Back and Start are Escape (back).
   - Start a one-player fight. A or X punches, B or Y kicks.
   - Select or Play/Pause should toggle full screen (F11).
   - **Hold Back** to return to the launcher.
3. **OpenOMF, remap `off`** (the one to use for OpenOMF from 0.3), then **`js`**. Repeat step 2 with each. With
   `off` the game reads the pad itself through the Gamepad API: A or Start on the page's Start, then the pad plays as
   player 1 with no settings to change. Its controls are the game's own (A punches, B kicks, Start pauses). In a
   fight, press Start for the pause menu and choose RETURN TO GAME with A, then open and close it a few times.
4. **Online (optional).** Type the relay in the launcher, as `wss://HOST/vnet`, and choose Save. The relay must list
   the app's origin, for example `-origins https://appassets.androidplatform.net,https://your.site`. On the TV, run
   the diagnostics' "Relay test". Then host a room in OpenOMF on the TV and join it from a desktop browser with the
   room code.
5. **Another port (optional).** Type its URL in "Another port" (for example your yquake2-browser site) and choose
   Open. The same remap and Back handling apply.
6. **Relaunch.** Leave the app and start it again, then play OpenOMF: it should not download or unpack the game
   data again (IndexedDB kept it).

## Moving around without a mouse

On the launcher and the diagnostics page the app moves the focus itself, from the Android key events. It does not
depend on whether the WebView passes the keys to the page.

- The remote's D-pad, a pad's D-pad (a DualShock 4's is a hat, not keys) and left stick move.
- The remote's centre button, Enter and A select.
- Back and B go back.

Version 0.1 left this to the page, and on the Shield neither the remote nor a DualShock 4 moved anything. If it still
fails, `adb logcat -s TvSpike` shows a `nav ...` line for each move the app sent, after the `key` or `motion` line of
the event. Send those lines.

Ways in that need no button on the TV:

- **From a computer**, with Chrome and adb: open `chrome://inspect` and inspect the page. In its console, run
  `spikeSave()` to save the report, or `spikeNav('down')` and `spikeNav('select')` to move and choose. In 0.1,
  run `AndroidSpike.saveReport(JSON.stringify(spikeReport))` there instead.
- **Taps:** `adb shell input tap X Y` presses a point on the screen, in the display's pixels (`adb shell wm size`).
  At 1920×1080, "Save report" is near 1785,60.
- **A USB or Bluetooth mouse** works as in any browser.

## What to send back

- The report:

  ```sh
  adb pull /sdcard/Android/data/io.github.venkamikaze.tvspike/files/spike-report.json
  ```

  It holds the device, the checks, the frame rate, the button table, the gamepads seen and the last few hundred
  events.
- `spike-logcat.txt`.
- For each remap mode (`native`, `js`, `off`), what worked in OpenOMF: the menus, the fight, Escape, full screen,
  and any stuck or doubled keys.
- Whether the sound played, and whether the game ran smoothly.

To look inside the WebView while it runs, start Chrome on the computer (connected over adb) and open
`chrome://inspect`. Then select the page and inspect it. In its console, `spikeReport` is the diagnostics report.

## Handy commands

```sh
# open a URL or a page directly (url, relay and remap are saved like the launcher's settings)
adb shell am start -n io.github.venkamikaze.tvspike/.MainActivity --es url /diag.html
adb shell am start -n io.github.venkamikaze.tvspike/.MainActivity --es remap js --es url /openomf/index.html
adb shell am start -n io.github.venkamikaze.tvspike/.MainActivity --es relay wss://HOST/vnet
# send a key from the computer (BUTTON_A is 96, BACK 4, DPAD_CENTER 23)
adb shell input keyevent 96
```

## The remap

| Controller or remote | Becomes (OpenOMF player 1's default keys) |
|---|---|
| D-pad, left stick, hat | the arrows |
| A, X, D-pad centre | Return (punch; select in menus) |
| B, Y | Right Shift (kick) |
| Start, Menu | Escape (the game's menu) |
| Select, Play/Pause | F11 (the page's full screen) |
| Back (short) | Escape in a game; back to the launcher from the diagnostics; leave from the launcher |
| Back (held 0.8 s) | back to the launcher, from anywhere |

The remap applies only in games. On the launcher and the diagnostics page, the D-pad and left stick move the focus,
A or the centre button selects, and B or Back goes back. Those events also reach the WebView unchanged. That way
the diagnostics table still shows what the WebView does with each one by itself.

## Build it

The APK bundles the OpenOMF site from `build-web/site`, so run `scripts/build-wasm.sh` first. Another build can be
given as `OMF_SITE=DIR`. Without one, the launcher says the game is not bundled.

```sh
cd tools/android-tv-spike
echo "sdk.dir=$HOME/Android/Sdk" > local.properties   # or export ANDROID_HOME
./gradlew assembleDebug                               # app/build/outputs/apk/debug/app-debug.apk
```

It needs:

- JDK 17 or newer;
- Android SDK platform 35 and build-tools 35.0.0. With `sdkmanager`:
  `sdkmanager "platforms;android-35" "build-tools;35.0.0" "platform-tools"`.

The Gradle wrapper fetches Gradle 8.14.3, and the build uses no libraries beyond the Android SDK.

## Limits

- **This is a spike.** Its findings decide between the routes below; it is not a product.
- **The `AndroidSpike` bridge** is reachable only from the launcher and the diagnostics page. The bridge object is
  present on other pages, but it refuses them.
- **Mixed content is allowed**, so a LAN relay at `ws://` works from the https origin.
- **Not tested on a device here.** The container has no KVM for an emulator. The pages were checked in desktop
  Chromium at the Shield's 960×540 CSS viewport (DPR 2), and the APK was checked with `aapt2`, `apksigner` and
  lint. The device test is yours.

The routes it decides between:

- **Route A:** a WebView app like this one, for all the browser ports.
- **Route B:** native SDL Android builds (OpenOMF first: its GLES3 and vnet UDP work is done).
