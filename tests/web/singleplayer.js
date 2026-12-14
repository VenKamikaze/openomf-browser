#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// The browser build's single-player bring-up (doc/browser-port/PLAN.md, C2 acceptance), in headless Chromium:
//   - the page loads and downloads the game data once (openomf-assets.zip, checked and kept in IndexedDB);
//   - the game starts from the click, runs in WebGL 2 with audio, and the canvas shows the main menu;
//   - key presses reach the menu (the highlighted row moves);
//   - a setting changed in the menus (the sound volume) is saved when the player quits, and the page ends cleanly;
//   - a reload keeps that setting and takes the game data from IndexedDB, with no second download;
//   - a one-player game reaches the arena (pilot, robot, the VS screen, then the fight against the AI);
//   - no page errors, console errors or dialogs on the way.
//
//   node tests/web/singleplayer.js        (after scripts/build-wasm.sh; WASM_DIR=DIR tests another build)
//
// Uses the Playwright and Chromium installed on this machine (never run `playwright install`).
// Structure adapted from yquake2-browser tests/web/lib.js and tests/web/smoke.js.
'use strict';
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const { serve, SITE } = require('../tools/serve.js');

const BUILD = process.env.WASM_DIR ? path.resolve(process.env.WASM_DIR) : SITE;
const SHOTS = process.env.SHOTS_DIR || '';          // where to keep the screenshots, if set

let checks = 0, failures = 0;
function check(ok, what, detail) {
  checks++;
  if (ok) { console.log('  ok   ' + what); } else { failures++; console.log('  FAIL ' + what + (detail ? ' (' + detail + ')' : '')); }
  return !!ok;
}

// ---- The picture --------------------------------------------------------------------------------------------
// The game draws 320x200 into a 4:3 canvas. The main menu is a box with a blue frame on the right, rows of green text
// in it, the selected row brighter. Positions below are fractions of the canvas, measured on the game's own frame.
// In the arena, the health bars have pure red outlines; the top edge of the right one is a long red line.
const ARENA = { x0: 0.69, x1: 0.96, y0: 0.019, y1: 0.026 };
const MENU = { x0: 0.556, x1: 0.932, row0: 0.084, rowStep: 0.0547, rowHalf: 0.012, rows: 10, frameX0: 0.5, frameX1: 1.0, frameY0: 0.0, frameY1: 0.68 };

// The canvas as the browser composites it (an element screenshot: reading a WebGL canvas directly gives a blank
// picture), analysed in a page of a context of its own (`analyser`, so that the game's page is never in the
// background): { frame (share of frame-blue pixels in the menu area), rows (mean green of each
// menu row), lit (share of non-black pixels) }.
let analyser = null;
async function picture(page, name) {
  const png = await page.locator('#canvas').screenshot({ type: 'png', timeout: 10000 }).catch(async (e) => {
    throw new Error('no picture of the canvas: page state ' + await page.evaluate(() => window.omfState + ': ' + document.getElementById('status').textContent + '\n' + window.omfErr.slice(-12).join('\n')) + '; ' + e.message.split('\n')[0]);
  });
  if (SHOTS && name) { fs.writeFileSync(path.join(SHOTS, name + '.png'), png); }
  return analyser.evaluate(async ([data, M, A]) => {
      const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob());
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext('2d');
      g.drawImage(bmp, 0, 0);
      const W = c.width, H = c.height, px = g.getImageData(0, 0, W, H).data;
      let lit = 0, blue = 0, area = 0, red = 0, redArea = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4, r = px[i], gg = px[i + 1], b = px[i + 2];
          if (Math.max(r, gg, b) > 24) lit++;
          if (x >= W * M.frameX0 && x < W * M.frameX1 && y >= H * M.frameY0 && y < H * M.frameY1) {
            area++;
            if (b > 180 && r < 60 && gg < 60) blue++;
          }
          if (x >= W * A.x0 && x < W * A.x1 && y >= H * A.y0 && y < H * A.y1) {
            redArea++;
            if (r > 150 && gg < 90 && b < 90) red++;
          }
        }
      }
      const rows = [];
      for (let k = 0; k < M.rows; k++) {
        const yc = M.row0 + k * M.rowStep;
        let sum = 0, n = 0;
        for (let y = Math.floor(H * (yc - M.rowHalf)); y < H * (yc + M.rowHalf); y++) {
          for (let x = Math.floor(W * M.x0); x < W * M.x1; x++) { const i = (y * W + x) * 4; if (px[i + 1] > px[i] + 40 && px[i + 1] > px[i + 2] + 40) { sum += px[i + 1]; n++; } }
        }
        rows.push(n ? sum / n : 0);
      }
      return { lit: lit / (W * H), frame: blue / area, bar: red / redArea, rows, width: W, height: H };
  }, [png.toString('base64'), MENU, ARENA]);
}
const menuShown = (p) => p.frame > 0.01 && p.rows.filter((v) => v > 60).length >= 8;
const arenaShown = (p) => p.bar > 0.6;
const selectedRow = (p) => p.rows.indexOf(Math.max.apply(null, p.rows));

// A key press the game's polling is sure to see (a plain press() can be down and up between two frames).
async function tap(page, key) { await page.keyboard.down(key); await page.waitForTimeout(120); await page.keyboard.up(key); await page.waitForTimeout(250); }

async function waitState(page, states, timeout) {
  await page.waitForFunction((l) => l.indexOf(window.omfState) >= 0, [].concat(states), { timeout: timeout || 60000, polling: 100 });
  return page.evaluate(() => window.omfState);
}

// Skips the intro with Escape until the main menu is up. Escape on the menu itself would select QUIT, so the picture
// is checked before every press.
async function toMenu(page) {
  for (let i = 0; i < 20; i++) {
    const p = await picture(page);
    if (menuShown(p)) { return p; }
    if (i >= 2) { await tap(page, 'Escape'); }
    await page.waitForTimeout(700);
  }
  return picture(page, 'no-menu');
}

// Moves the main menu's selection to row `want` with the down arrow.
async function selectRow(page, want) {
  for (let i = 0; i < 12; i++) {
    const s = selectedRow(await picture(page));
    if (s === want) { return true; }
    await tap(page, 'ArrowDown');
  }
  return false;
}

async function main() {
  if (!fs.existsSync(path.join(BUILD, 'openomf.wasm'))) { throw new Error(BUILD + '/openomf.wasm not found: run scripts/build-wasm.sh'); }
  const server = await serve(BUILD, 0);
  const browser = await chromium.launch();
  analyser = await (await browser.newContext()).newPage();
  const base = `http://127.0.0.1:${server.address().port}/index.html?test=1`;
  const problems = [];
  const zipRequests = () => server.requests.filter((r) => r.url === '/openomf-assets.zip').length;
  try {
    // One context: its IndexedDB lives across the reload.
    const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    page.on('dialog', (d) => { problems.push('dialog: ' + d.message()); d.dismiss().catch(() => {}); });
    page.on('console', (m) => { if (m.type() === 'error') { problems.push('console error: ' + m.text()); } });

    console.log('first visit');
    await page.goto(base);
    check(await waitState(page, ['ready', 'error', 'ended']) === 'ready', 'the page gets ready', await page.locator('#status').textContent());
    const data1 = await page.evaluate(() => window.omfData);
    check(data1 && !data1.fromCache && data1.kept && data1.files === 55, 'the game data was downloaded, kept and unpacked (55 files)', JSON.stringify(data1));
    check(zipRequests() === 1, 'openomf-assets.zip was requested once', String(zipRequests()));

    await page.click('#start');
    check(await waitState(page, ['running', 'error', 'ended'], 10000) === 'running', 'the game runs after the click');
    // the game's log is on stderr (window.omfErr)
    await page.waitForFunction(() => window.omfErr.concat(window.omfOut).some((l) => /BEGIN GAME LOG/.test(l)), null, { timeout: 30000 });
    const out = await page.evaluate(() => window.omfErr.concat(window.omfOut).join('\n'));
    check(/Version: OpenGL ES 3\.0 \(WebGL 2\.0/.test(out), 'the renderer runs on WebGL 2');
    check(/Opened audio device/.test(out), 'the audio device opened');
    check(await page.evaluate(() => window.omfTest.audioState) === 'running', 'the audio context runs (made in the click)',
      await page.evaluate(() => window.omfTest.audioState));

    const menu = await toMenu(page);
    check(menuShown(menu), 'the canvas shows the main menu', JSON.stringify(menu));
    await picture(page, 'main-menu');

    // Keys reach the menu: the highlighted row follows the down arrow.
    const before = selectedRow(await picture(page));
    await tap(page, 'ArrowDown');
    const after = selectedRow(await picture(page));
    check(after === (before + 1) % MENU.rows, 'the down arrow moves the menu selection', before + ' -> ' + after);

    // CONFIGURATION (row 4) > AUDIO OPTIONS (the sixth entry) > SOUND one step down, from 5 to 4.
    check(await selectRow(page, 4), 'CONFIGURATION is selected');
    await tap(page, 'Enter');
    for (let i = 0; i < 5; i++) { await tap(page, 'ArrowDown'); }
    await tap(page, 'Enter');
    await picture(page, 'audio-menu');
    await tap(page, 'ArrowLeft');
    await tap(page, 'Escape');                           // leaves AUDIO
    await tap(page, 'Escape');                           // leaves CONFIGURATION
    await picture(page, 'back-to-main');
    // QUIT: the first Escape selects it, the second takes it; Escape skips the credits, and the game ends.
    await tap(page, 'Escape');
    await tap(page, 'Escape');
    for (let i = 0; i < 10 && await page.evaluate(() => window.omfState) === 'running'; i++) {
      await tap(page, 'Escape');
      await page.waitForTimeout(500);
    }
    check(await waitState(page, ['ended', 'error'], 20000) === 'ended', 'quitting ends the game and the page says so',
      await page.locator('#status').textContent());
    check((await page.evaluate(() => window.omfExit || {})).code === 0, 'exit status 0');
    const conf1 = await page.evaluate(() => { const b = window.omfTest.readFile('/persist/config/openomf.conf'); return b ? new TextDecoder().decode(b) : ''; });
    check(/sound_vol\s*=\s*4\b/.test(conf1), 'openomf.conf has the new sound volume', (conf1.match(/sound_vol.*/) || ['none'])[0]);

    console.log('reload');
    await page.reload();
    check(await waitState(page, ['ready', 'error', 'ended']) === 'ready', 'the page gets ready again');
    const data2 = await page.evaluate(() => window.omfData);
    check(data2 && data2.fromCache && data2.files === 55, 'the game data came from IndexedDB', JSON.stringify(data2));
    check(zipRequests() === 1, 'no second download of openomf-assets.zip', String(zipRequests()));
    const conf2 = await page.evaluate(() => { const b = window.omfTest.readFile('/persist/config/openomf.conf'); return b ? new TextDecoder().decode(b) : ''; });
    check(/sound_vol\s*=\s*4\b/.test(conf2), 'the sound volume was kept across the reload', (conf2.match(/sound_vol.*/) || ['none'])[0]);
    await page.click('#start');
    check(await waitState(page, ['running', 'error', 'ended'], 10000) === 'running', 'the game runs again');
    check(menuShown(await toMenu(page)), 'the main menu shows again');

    // ONE PLAYER GAME: Enter picks the pilot and the robot, the VS screen passes, and the fight starts.
    check(await selectRow(page, 0), 'ONE PLAYER GAME is selected');
    await tap(page, 'Enter');
    let arena = null;
    for (let i = 0; i < 24 && !arena; i++) {
      await page.waitForTimeout(700);
      const p = await picture(page);
      if (arenaShown(p)) { arena = p; break; }
      if (i % 2 === 1) { await tap(page, 'Enter'); }
    }
    await picture(page, 'arena');
    check(!!arena, 'a one-player game reaches the arena');

    check(problems.length === 0, 'no page errors, console errors or dialogs', problems.slice(0, 5).join(' | '));
    await context.close();
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
  console.log(`singleplayer: ${checks - failures} passed, ${failures} failed`);
  return failures === 0 ? 0 : 1;
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
