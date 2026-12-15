#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// Escape in full screen is the game's (web/page.js, Keyboard Lock), with real key presses: a browser leaves full
// screen on Escape before the page sees the key, and keys sent by Playwright (DevTools input) never reach that
// browser shortcut, so this runs a headed Chromium in Xvfb and presses keys with xdotool, as a keyboard would:
//   - the button under the picture makes the stage full screen, and the page locks Escape;
//   - a press of Escape goes to the game (the intro gives way to the main menu) and the stage stays full screen;
//   - holding Escape leaves full screen, as the browser says, and the page's lock ends with it (window.omfEscapeLocked,
//     which the page clears as full screen ends; the browser's own lock state cannot be read);
//   - full screen again from the button locks Escape again, and the button leaves it.
//
//   xvfb-run -a -s "-screen 0 1280x800x24" node tests/web/fullscreen.js     (after scripts/build-wasm.sh; needs xdotool)
//
// Uses the Playwright and Chromium installed on this machine (never run `playwright install`).
'use strict';
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const { serve, SITE } = require('../tools/serve.js');
const { decode } = require('../tools/png.js');

const BUILD = process.env.WASM_DIR ? path.resolve(process.env.WASM_DIR) : SITE;

let checks = 0, failures = 0;
function check(ok, what, detail) {
  checks++;
  if (ok) { console.log('  ok   ' + what); } else { failures++; console.log('  FAIL ' + what + (detail ? ' (' + detail + ')' : '')); }
  return !!ok;
}
const xdotool = (...args) => execFileSync('xdotool', args);

// The main menu is up: its box's blue frame, in the top right of the picture (as in singleplayer.js, whose geometry
// this is: the frame's pixels are more than 1% of that area).
async function menuShown(page) {
  const img = decode(await page.locator('#canvas').screenshot({ type: 'png' }));
  let blue = 0, area = 0;
  for (let y = 0; y < img.height * 0.68; y++) {
    for (let x = Math.floor(img.width * 0.5); x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      area++;
      if (img.data[i + 2] > 180 && img.data[i] < 60 && img.data[i + 1] < 60) { blue++; }
    }
  }
  return blue / area > 0.01;
}

async function main() {
  if (!process.env.DISPLAY) { throw new Error('no DISPLAY: run under xvfb-run (see the top of this file)'); }
  if (!fs.existsSync(path.join(BUILD, 'openomf.wasm'))) { throw new Error(BUILD + '/openomf.wasm not found: run scripts/build-wasm.sh'); }
  const server = await serve(BUILD, 0);
  const browser = await chromium.launch({ headless: false });
  const problems = [];
  try {
    const page = await (await browser.newContext({ viewport: { width: 1100, height: 900 } })).newPage();
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    page.on('dialog', (d) => { problems.push('dialog: ' + d.message()); d.dismiss().catch(() => {}); });
    page.on('console', (m) => { if (m.type() === 'error') { problems.push('console error: ' + m.text() + ' ' + JSON.stringify(m.location())); } });
    page.on('response', (r) => { if (r.status() >= 400) { problems.push(r.status() + ' ' + r.url()); } });
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html?test=1&persist=0`);
    await page.waitForFunction(() => ['ready', 'error'].includes(window.omfState), null, { timeout: 60000 });
    await page.click('#start');
    await page.waitForFunction(() => window.omfErr.some((l) => /BEGIN GAME LOG/.test(l)), null, { timeout: 30000 });
    // the Escape presses that reach the picture, where SDL takes the keys
    await page.evaluate(() => {
      window.escapes = 0;
      window.addEventListener('keydown', (e) => { if (e.code === 'Escape' && e.target === document.getElementById('canvas')) { window.escapes++; } }, true);
    });
    const state = () => page.evaluate(() => ({
      full: document.fullscreenElement ? document.fullscreenElement.id : null, locked: !!window.omfEscapeLocked,
      escapes: window.escapes, game: window.omfState, button: document.getElementById('fullscreen').textContent,
    }));

    await page.click('#fullscreen');
    await page.waitForTimeout(1000);
    let s = await state();
    check(s.full === 'stage', 'the button makes the stage full screen', JSON.stringify(s));
    check(s.locked, 'the page locks Escape in full screen', JSON.stringify(s));

    // A press of Escape: the game's. In the intro it skips to the main menu.
    check(!(await menuShown(page)), 'the intro is on (not the menu)');
    // (held for 100 ms: the game polls the keys' state, and a press down and up between two frames can be missed)
    xdotool('keydown', 'Escape');
    await page.waitForTimeout(100);
    xdotool('keyup', 'Escape');
    await page.waitForTimeout(1500);
    s = await state();
    check(s.full === 'stage', 'a press of Escape leaves the stage full screen', JSON.stringify(s));
    check(s.escapes === 1, 'the press reached the game\'s picture', JSON.stringify(s));
    check(s.game === 'running', 'the game still runs', JSON.stringify(s));
    check(await menuShown(page), 'the game acted on it: the intro gave way to the main menu');

    // Holding Escape: the browser's way out of full screen, which the lock keeps.
    xdotool('keydown', 'Escape');
    await page.waitForTimeout(2500);
    xdotool('keyup', 'Escape');
    await page.waitForTimeout(1000);
    s = await state();
    check(s.full === null, 'holding Escape leaves full screen', JSON.stringify(s));
    check(!s.locked && s.button === 'Full screen (F11)', 'the lock ends with full screen, and the button says so', JSON.stringify(s));

    // Full screen again, left by the button: the lock comes and goes with it.
    await page.click('#fullscreen');
    await page.waitForTimeout(1000);
    s = await state();
    check(s.full === 'stage' && s.locked, 'full screen again, with Escape locked', JSON.stringify(s));
    await page.evaluate(() => document.getElementById('fullscreen').click());
    await page.waitForTimeout(1000);
    s = await state();
    check(s.full === null && !s.locked, 'the button leaves full screen and the lock ends', JSON.stringify(s));
    check(s.game === 'running', 'the game is still running', JSON.stringify(s));

    check(problems.length === 0, 'no page errors, console errors or dialogs', problems.slice(0, 5).join(' | '));
  } finally {
    await browser.close();
    server.close();
  }
  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
