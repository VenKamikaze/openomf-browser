#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// Gamepads in the browser build, in headless Chromium with a scripted Gamepad API pad (a "standard" mapping, as a
// DualShock 4 shows in an Android TV WebView):
//   - keyboard player, pad connected before / after the game starts: the pad opens, works and closes the arena's
//     pause menu (Start toggles it once per press: the pad is kept once even when SDL announces it twice);
//   - player 1 set to the pad (openomf.conf): the pad alone gets from the intro to the fight and the pause menu;
//   - default settings (player 1 the keyboard) and only a pad, as on a TV: the pad's A presses the page's Start
//     button, and whoever starts ONE PLAYER GAME with the pad plays with it (character selection, the fight); with
//     Escape held down on the keyboard, the pad's Start still closes and opens the pause menu;
//   - player 1 set to a pad that is not connected: the keyboard plays, and the setting keeps the pad for later;
//   - two pads and TWO PLAYER GAME: with default settings, and with player 2 set to "Standard Gamepad" (what the
//     input menu's JOYSTICK 2 used to save, which matched no pad): both players play with a pad, and the character
//     selection no longer closes at once.
//
//   node tests/web/gamepad.js        (after scripts/build-wasm.sh; WASM_DIR=DIR tests another build)
'use strict';
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const { serve, SITE } = require('../tools/serve.js');

const BUILD = process.env.WASM_DIR ? path.resolve(process.env.WASM_DIR) : SITE;
const SHOTS = process.env.SHOTS_DIR || '';

let checks = 0, failures = 0;
function check(ok, what, detail) {
  checks++;
  if (ok) { console.log('  ok   ' + what); } else { failures++; console.log('  FAIL ' + what + (detail ? ' (' + detail + ')' : '')); }
  return !!ok;
}

// ---- Scripted pads ----------------------------------------------------------------------------------------------
// navigator.getGamepads() answers with pad i once connect(i) has run (two identical DualShock 4s, as on the TV);
// set(button, down, i) holds standard button `button` of pad i.
// Standard buttons: 0 A (cross), 1 B (circle), 2 X, 3 Y, 8 back/share, 9 start/options, 12-15 D-pad up/down/left/right.
function padScript() {
  const pads = [0, 1].map((index) => ({
    id: 'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 05c4)', index, connected: false,
    mapping: 'standard', timestamp: 0, axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    vibrationActuator: null,
  }));
  window.__pad = pads[0];
  navigator.getGamepads = () => [pads[0].connected ? pads[0] : null, pads[1].connected ? pads[1] : null, null, null];
  window.__padConnect = (i) => {
    const pad = pads[i || 0];
    pad.connected = true; pad.timestamp = performance.now();
    const e = new Event('gamepadconnected'); e.gamepad = pad; window.dispatchEvent(e);
  };
  window.__padSet = (b, down, i) => {
    const pad = pads[i || 0];
    pad.buttons[b] = { pressed: down, touched: down, value: down ? 1 : 0 }; pad.timestamp = performance.now();
  };
}
async function padTap(page, button, ms, which) {
  await page.evaluate(([b, i]) => window.__padSet(b, true, i), [button, which || 0]);
  await page.waitForTimeout(ms || 120);
  await page.evaluate(([b, i]) => window.__padSet(b, false, i), [button, which || 0]);
  await page.waitForTimeout(300);
}
async function keyTap(page, key) { await page.keyboard.down(key); await page.waitForTimeout(80); await page.keyboard.up(key); await page.waitForTimeout(250); }

// ---- The picture ---------------------------------------------------------------------------------------------
// The arena: the right health bar's red outline. The pause menu: its frame (gui frame 60,5 181x117 of 320x200) is
// the theme's blue box, like the main menu's.
const ARENA = { x0: 0.69, x1: 0.96, y0: 0.019, y1: 0.026 };
const PAUSE = { x0: 60 / 320, x1: 241 / 320, y0: 5 / 200, y1: 122 / 200 };
const MAIN = { x0: 0.5, x1: 1.0, y0: 0.0, y1: 0.68 };
let analyser = null;
async function picture(page, name) {
  const png = await page.locator('#canvas').screenshot({ type: 'png', timeout: 10000 });
  if (SHOTS && name) { fs.writeFileSync(path.join(SHOTS, name + '.png'), png); }
  return analyser.evaluate(async ([data, A, P, M]) => {
    const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob());
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d'); g.drawImage(bmp, 0, 0);
    const W = c.width, H = c.height, px = g.getImageData(0, 0, W, H).data;
    const share = (R, test) => {
      let n = 0, hit = 0;
      for (let y = Math.floor(H * R.y0); y < H * R.y1; y++) {
        for (let x = Math.floor(W * R.x0); x < W * R.x1; x++) { const i = (y * W + x) * 4; n++; if (test(px[i], px[i + 1], px[i + 2])) hit++; }
      }
      return hit / n;
    };
    const blue = (r, gg, b) => b > 180 && r < 60 && gg < 60;
    return { bar: share(A, (r, gg, b) => r > 150 && gg < 90 && b < 90), pause: share(P, blue), main: share(M, blue) };
  }, [png.toString('base64'), ARENA, PAUSE, MAIN]);
}

async function main() {
  const server = await serve(BUILD, 0);
  const browser = await chromium.launch();
  analyser = await (await browser.newContext()).newPage();
  const base = `http://127.0.0.1:${server.address().port}/index.html?test=1&persist=0`;
  try {
    const TITLES = { before: 'keyboard player, pad connected before the game starts', after: 'keyboard player, pad connected after the game starts',
      p1pad: 'player 1 set to the pad (openomf.conf), the pad alone', tv: 'default settings, the pad alone (a TV)',
      gone: 'player 1 set to a pad that is not connected: the keyboard plays',
      two: 'default settings, two pads, TWO PLAYER GAME (a TV)',
      twobad: 'two pads, player 2 set to "Standard Gamepad" (what JOYSTICK 2 used to save), TWO PLAYER GAME' };
    for (const when of Object.keys(TITLES).filter((w) => !process.env.ONLY || new RegExp(process.env.ONLY).test(w))) {
      console.log(TITLES[when]);
      const two = when === 'two' || when === 'twobad';
      const padOnly = when === 'p1pad' || when === 'tv' || two;
      const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 1 });
      await context.addInitScript(padScript);
      const page = await context.newPage();
      await page.goto(base);
      await page.waitForFunction(() => window.omfState === 'ready', null, { timeout: 60000 });
      if (when === 'p1pad' || when === 'gone' || when === 'twobad') {
        await page.evaluate((bad) => window.omfTest.writeFile('/persist/config/openomf.conf',
          'ctrl_type1=1\njoy_name1="' + window.__pad.id.slice(0, 63) + '"\njoy_offset1=0\n' +   // SDL keeps 63 characters of the name
          (bad ? 'ctrl_type2=1\njoy_name2="Standard Gamepad"\njoy_offset2=0\n' : '')), when === 'twobad');
      }
      if (when === 'before' || padOnly) { await page.evaluate(() => window.__padConnect(0)); }
      if (two) { await page.evaluate(() => window.__padConnect(1)); }
      const gameLog = () => page.evaluate(() => window.omfErr.concat(window.omfOut).join('\n'));
      if (when === 'tv') {
        // nothing but the pad: its A presses the page's Start button (the start panel reads the Gamepad API)
        await page.waitForTimeout(300);
        await padTap(page, 0);
        check(await page.evaluate(() => window.omfState) === 'running', 'the pad\'s A on the start panel starts the game');
      } else {
        await page.click('#start');
      }
      await page.waitForFunction(() => window.omfErr.concat(window.omfOut).some((l) => /BEGIN GAME LOG/.test(l)), null, { timeout: 30000 });
      if (when === 'after') { await page.waitForTimeout(1500); await page.evaluate(() => window.__padConnect()); }
      // the intro, then the main menu
      for (let i = 0; i < 20; i++) {
        const p = await picture(page);
        if (p.main > 0.01) { break; }
        if (i >= 2) { if (padOnly) { await padTap(page, 9); } else { await keyTap(page, 'Escape'); } }
        await page.waitForTimeout(700);
      }
      // ONE PLAYER GAME: with the keyboard (player 1 is the keyboard by default), or the pad's A; TWO PLAYER GAME is
      // the next item down
      if (two) { await padTap(page, 13); }
      if (padOnly) { await padTap(page, 0); } else { await keyTap(page, 'Enter'); }
      let arena = false;
      for (let i = 0; i < 24 && !arena; i++) {
        await page.waitForTimeout(700);
        const p = await picture(page, padOnly ? when + '-melee-' + i : '');
        arena = p.bar > 0.6;
        if (process.env.VERBOSE) { console.log('    frame ' + i + ' main ' + p.main.toFixed(3) + ' bar ' + p.bar.toFixed(3)); }
        if (!arena && i % 2 === 1) {
          if (padOnly) { await padTap(page, 0); } else { await keyTap(page, 'Enter'); }
          if (two) { await padTap(page, 0, 120, 1); }   // both players choose
        }
      }
      // two: before, the selection closed at once (player 2's controller had no pad) and the arena was never reached
      check(arena, 'the arena' + (two ? ', both players with pads' : padOnly ? ', with the pad alone' : ''));
      const log = await gameLog();
      if (process.env.VERBOSE) { console.log(log.split('\n').filter((l) => /amepad|ontroller|Player 1/.test(l)).join('\n')); }
      if (when !== 'gone') { check((log.match(/Gamepad \d+ added/g) || []).length === (two ? 2 : 1), two ? 'each pad is kept once' : 'the pad is kept once', (log.match(/Gamepad.*/g) || []).join(' | ')); }
      if (when === 'tv' || when === 'two') { check(/Player 1 plays with the gamepad the menus were used with/.test(log), 'player 1 plays with the pad the menus were used with'); }
      if (two) {
        check(/Player 2 plays with the other gamepad/.test(log), 'player 2 plays with the other pad', log.split('\n').filter((l) => /Player [12]/.test(l)).join(' | '));
        if (when === 'two') { check(!/Failed to open game controller/.test(log), 'no pad was missing'); }
      }
      if (when === 'twobad') { check(/Player 2's gamepad "Standard Gamepad" is not connected/.test(log), 'the bad setting is noticed'); }
      if (two) { await context.close(); continue; }   // the pause menu is covered above
      if (when === 'gone') {
        check(/Player 1's gamepad .* is not connected/.test(log), 'the missing pad is noticed', log.split('\n').filter((l) => /amepad|Player 1/.test(l)).join(' | '));
        const conf = await page.evaluate(() => new TextDecoder().decode(window.omfTest.readFile('/persist/config/openomf.conf')));
        check(/^ctrl_type1=1$/m.test(conf), 'the setting still names the pad (it may come later)', (conf.match(/ctrl_type1.*/) || [''])[0]);
        await context.close();
        continue;          // no pad to press in the pause menu
      }
      await page.waitForTimeout(1500);
      const p0 = await picture(page, when + '-0-fight');
      await padTap(page, 9);
      const p1 = await picture(page, when + '-1-start');
      check(p1.pause > p0.pause + 0.005, 'Start opens the pause menu', JSON.stringify([p0.pause, p1.pause]));
      await padTap(page, 13);
      await picture(page, when + '-2-down');
      await padTap(page, 12);
      await picture(page, when + '-3-up');
      await padTap(page, 0);
      const p4 = await picture(page, when + '-4-a');
      check(p4.pause < p1.pause - 0.005, 'A on RETURN TO GAME closes it', JSON.stringify([p1.pause, p4.pause]));
      await padTap(page, 9);
      const p5 = await picture(page, when + '-5-start-again');
      check(p5.pause > p4.pause + 0.005, 'Start opens it again', JSON.stringify([p4.pause, p5.pause]));
      await padTap(page, 9);
      const p6 = await picture(page, when + '-6-start-closes');
      check(p6.pause < p5.pause - 0.005, 'Start closes it', JSON.stringify([p5.pause, p6.pause]));
      if (when === 'tv') {
        // Escape held down on the keyboard (as when the TV app once kept sending it): it opens the menu once, and the
        // pad's Start still closes and opens it (the keyboard and the pads are debounced apart)
        await page.keyboard.down('Escape');
        await page.waitForTimeout(400);
        const q1 = await picture(page, when + '-7-esc-held');
        check(q1.pause > p6.pause + 0.005, 'a held Escape opens the pause menu once', JSON.stringify([p6.pause, q1.pause]));
        await padTap(page, 9);
        const q2 = await picture(page, when + '-8-esc-held-start');
        check(q2.pause < q1.pause - 0.005, 'with Escape held, Start closes it', JSON.stringify([q1.pause, q2.pause]));
        await padTap(page, 9);
        const q3 = await picture(page, when + '-9-esc-held-start-again');
        check(q3.pause > q2.pause + 0.005, 'with Escape held, Start opens it again', JSON.stringify([q2.pause, q3.pause]));
        await page.keyboard.up('Escape');
      }
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(`gamepad: ${checks - failures} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
