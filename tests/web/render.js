#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// The renderer on WebGL 2 against native (doc/browser-port/PLAN.md, C3 acceptance), in headless Chromium:
//   - the title screen, the main menu and six frames of a recorded fight (testing/recs/crystal-shirro.rec, played with
//     --play) are taken with --snapshot in the browser and by a native build under Xvfb with Mesa's llvmpipe
//     (tests/render/native-snapshots.sh), at the same frames, in a 640x480 picture, with each scaler (none, bilinear,
//     CRT);
//   - with no scaler the title screen and the menu are equal, pixel for pixel. The fight's frames are too, except for
//     under 0.25% of their pixels (768; at most 572 seen), in thin shapes, where two GPUs may decide differently:
//       - a fading sprite (the FIGHT and YOU LOSE texts here) leaves out pixels by a noise of tan() of the row
//         (shaders/palette.frag), and tan() of large arguments differs a little between GPUs: a row of the sprite is
//         drawn in one picture and not in the other;
//       - a shadow's coverage is four samples of a squashed sprite (palette.frag), and a sample right on a texel's edge
//         may fall either way: a pixel at a shadow's edge is a shade darker or lighter.
//     So every patch of touching differing pixels must be at most 3 pixels tall (one row of the 320x200 picture, or
//     one pixel of it, is 2 or 3 rows at 640x480): a missing or wrongly coloured object, even a spark or a digit,
//     is taller than that;
//   - with bilinear and CRT, no channel differs by more than 1 (float rounding), except within 3 pixels (one pixel of
//     the 320x200 picture, which the scalers blend with its neighbours) of a pixel that differs in the same frame with
//     no scaler;
//   - the CRT scaler shows scanlines (about every other row of the picture darker than with no scaler), and bilinear
//     does not;
//   - a browser whose WebGL 2 cannot draw into float textures (EXT_color_buffer_float), or that has no WebGL 2, gets a
//     plain message on the page and no alert();
//   - no page errors, console errors (WebGL's warnings included) or dialogs.
//
//   NATIVE_BUILD=DIR node tests/web/render.js     (after scripts/build-wasm.sh; DIR is a native build, default
//                                                  build/, scripts/build-native.sh; WASM_DIR=DIR tests another browser build)
//   SHOTS_DIR=DIR keeps every picture (browser-*.png, native-*.png).
//
// Uses the Playwright and Chromium installed on this machine (never run `playwright install`).
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');
const { chromium } = require('playwright');
const { serve, SITE, repo } = require('../tools/serve.js');
const { decode } = require('../tools/png.js');

const BUILD = process.env.WASM_DIR ? path.resolve(process.env.WASM_DIR) : SITE;
const NATIVE = path.resolve(process.env.NATIVE_BUILD || path.join(repo, 'build'));
const SHOTS = process.env.SHOTS_DIR || '';
const REC = path.join(repo, 'testing', 'recs', 'crystal-shirro.rec');
const W = 640, H = 480;

const CASES = [
  // frames 700 and 1500: the title screen; 3500: the main menu, after the intro
  { name: 'menu', frames: [700, 1500, 3500], exact: true },
  // the fight: the round start (the FIGHT text fades out), hits, a knock-down, a combo
  { name: 'fight', frames: [300, 800, 1200, 1500, 2000, 2500], rec: true },
];
const SCALERS = ['none', 'bilinear', 'crt'];        // scaling_mode 0, 1, 2

let checks = 0, failures = 0;
function check(ok, what, detail) {
  checks++;
  if (ok) { console.log('  ok   ' + what + (detail ? ' (' + detail + ')' : '')); } else { failures++; console.log('  FAIL ' + what + (detail ? ' (' + detail + ')' : '')); }
  return !!ok;
}

// ---- Pictures ---------------------------------------------------------------------------------------------------

const at = (img, x, y) => { const i = (y * img.width + x) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2]]; };
const maxDiff = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
const FIGHT_LIMIT = W * H / 400;                    // 0.25% of the frame (see the top)

// No scaler: the differing pixels (indices), and the height of the tallest patch of touching ones (8-connected).
function compareExact(nat, web) {
  const differ = [], mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (maxDiff(at(nat, x, y), at(web, x, y)) !== 0) { differ.push(y * W + x); mask[y * W + x] = 1; }
    }
  }
  let tallest = 0;
  for (const start of differ) {
    if (mask[start] !== 1) { continue; }
    mask[start] = 2;
    const stack = [start];
    let top = H, bottom = -1;
    while (stack.length) {
      const p = stack.pop(), px = p % W, py = (p - px) / W;
      top = Math.min(top, py); bottom = Math.max(bottom, py);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx, ny = py + dy, q = ny * W + nx;
          if (nx >= 0 && nx < W && ny >= 0 && ny < H && mask[q] === 1) { mask[q] = 2; stack.push(q); }
        }
      }
    }
    tallest = Math.max(tallest, bottom - top + 1);
  }
  return { differ, tallest };
}

// Bilinear, CRT: the pixels that differ by more than 1 in a channel, and those of them more than 3 pixels from a
// differing pixel of the same frame with no scaler.
function compareScaled(nat, web, noneDiffer) {
  const mask = new Uint8Array(W * H);
  for (const p of noneDiffer) {
    const px = p % W, py = (p - px) / W;
    for (let y = Math.max(0, py - 3); y <= Math.min(H - 1, py + 3); y++) {
      for (let x = Math.max(0, px - 3); x <= Math.min(W - 1, px + 3); x++) { mask[y * W + x] = 1; }
    }
  }
  let big = 0, unexplained = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (maxDiff(at(nat, x, y), at(web, x, y)) <= 1) { continue; }
      big++;
      if (!mask[y * W + x]) { unexplained++; }
    }
  }
  return { big, unexplained };
}

// Scanlines: over the lit pixels of the picture with no scaler, how much darker each row is with the scaler. Returns
// the shares of rows that are much darker (> 30) and nearly the same (< 15).
function scanlines(none, scaled) {
  const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  const rows = [];
  for (let y = 0; y < H; y++) {
    let sum = 0, n = 0;
    for (let x = 0; x < W; x++) {
      const l0 = lum(at(none, x, y));
      if (l0 > 60) { sum += l0 - lum(at(scaled, x, y)); n++; }
    }
    if (n >= 20) { rows.push(sum / n); }
  }
  return { rows: rows.length, dark: rows.filter((v) => v > 30).length / rows.length, light: rows.filter((v) => v < 15).length / rows.length };
}

// ---- Native ----------------------------------------------------------------------------------------------------

function nativeSnapshots(work, c, scaling) {
  const out = path.join(work, 'native-' + c.name + '-' + scaling);
  const args = [path.join(repo, 'tests', 'render', 'native-snapshots.sh'), NATIVE, out, String(scaling)];
  if (c.rec) { args.push('--play', REC); }
  c.frames.forEach((f) => args.push('--snapshot', String(f)));
  const r = spawnSync('bash', args, { encoding: 'utf8', timeout: 240000 });     // the script stops the game itself after 150 s
  if (r.status !== 0) { throw new Error('native snapshots failed: ' + (r.stderr || r.error)); }
  const shots = {};
  for (const f of c.frames) {
    const file = path.join(out, 'snapshot_' + f + '.png');
    if (fs.existsSync(file)) {
      shots[f] = fs.readFileSync(file);
      if (SHOTS) { fs.copyFileSync(file, path.join(SHOTS, 'native-' + c.name + '-' + SCALERS[scaling] + '-' + f + '.png')); }
    }
  }
  return shots;
}

// ---- Browser ---------------------------------------------------------------------------------------------------

function watch(page, problems) {
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('dialog', (d) => { problems.push('dialog: ' + d.message()); d.dismiss().catch(() => {}); });
  page.on('console', (m) => {
    if (m.type() === 'error' || /WebGL: INVALID|GL_INVALID|GL ERROR/i.test(m.text())) { problems.push('console ' + m.type() + ': ' + m.text()); }
  });
}

// Loads the page with these game arguments and starts the game; resolves once it has ended (or failed).
async function runGame(page, base, args, conf, rec) {
  await page.goto(base + '&persist=0&args=' + encodeURIComponent(JSON.stringify(args)));
  await page.waitForFunction(() => ['ready', 'error', 'ended'].includes(window.omfState), null, { timeout: 60000 });
  // the canvas exactly 640x480, as the native window (the stage's rim is outside it)
  await page.addStyleTag({ content: 'main { width: ' + W + 'px !important; } #stage { width: ' + W + 'px !important; height: ' + H + 'px !important; aspect-ratio: auto !important; }' });
  await page.evaluate(([confText, recBytes]) => {
    window.omfTest.writeFile('/persist/config/openomf.conf', confText);
    if (recBytes) { window.omfTest.writeFile('/persist/state/test.rec', new Uint8Array(recBytes)); }
  }, [conf, rec ? Array.from(rec) : null]);
  await page.click('#start');
  await page.waitForFunction(() => ['ended', 'error'].includes(window.omfState), null, { timeout: 240000, polling: 250 });
  return page.evaluate(() => ({ state: window.omfState, exit: window.omfExit, status: document.getElementById('status').textContent, messages: window.omfMessages || [] }));
}

const confFor = (scaling) => ['screen_w=' + W, 'screen_h=' + H, 'fs_mode=0', 'vsync=false', 'aspect=0', 'fb_scale=1', 'scaling_mode=' + scaling, ''].join('\n');

async function browserSnapshots(page, base, c, scaling) {
  const args = [];
  if (c.rec) { args.push('--play', '/persist/state/test.rec'); }
  c.frames.forEach((f) => args.push('--snapshot', String(f)));
  const end = await runGame(page, base, args, confFor(scaling), c.rec ? fs.readFileSync(REC) : null);
  check(end.state === 'ended' && end.exit && end.exit.code === 0, 'browser: ' + c.name + ' with ' + SCALERS[scaling] + ' runs to its last snapshot and exits', JSON.stringify(end));
  const shots = {};
  for (const f of c.frames) {
    const bytes = await page.evaluate((name) => { const b = window.omfTest.readFile(name); return b ? Array.from(b) : null; }, '/persist/state/snapshot_' + f + '.png');
    if (bytes) {
      shots[f] = Buffer.from(bytes);
      if (SHOTS) { fs.writeFileSync(path.join(SHOTS, 'browser-' + c.name + '-' + SCALERS[scaling] + '-' + f + '.png'), shots[f]); }
    }
  }
  return shots;
}

// ---- The test ---------------------------------------------------------------------------------------------------

async function main() {
  if (!fs.existsSync(path.join(BUILD, 'openomf.wasm'))) { throw new Error(BUILD + '/openomf.wasm not found: run scripts/build-wasm.sh'); }
  if (!fs.existsSync(path.join(NATIVE, 'openomf'))) { throw new Error(NATIVE + '/openomf not found: set NATIVE_BUILD to a native build directory'); }
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'omf-render-'));
  const server = await serve(BUILD, 0);
  const browser = await chromium.launch();
  const base = `http://127.0.0.1:${server.address().port}/index.html?test=1`;
  const problems = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    watch(page, problems);

    for (const c of CASES) {
      console.log(c.name + ' (frames ' + c.frames.join(', ') + ')');
      const none = {};                                // per frame: { web, differ } with no scaler
      for (let scaling = 0; scaling < SCALERS.length; scaling++) {
        const nat = nativeSnapshots(work, c, scaling);
        const web = await browserSnapshots(page, base, c, scaling);
        for (const f of c.frames) {
          const what = c.name + ' frame ' + f + ', ' + SCALERS[scaling];
          if (!check(nat[f] && web[f], what + ': both builds took it', (nat[f] ? '' : 'no native picture ') + (web[f] ? '' : 'no browser picture'))) { continue; }
          const n = decode(nat[f]), b = decode(web[f]);
          if (!check(n.width === W && n.height === H && b.width === W && b.height === H, what + ': both are ' + W + 'x' + H,
            n.width + 'x' + n.height + ' / ' + b.width + 'x' + b.height)) { continue; }
          if (scaling === 0) {
            const { differ, tallest } = compareExact(n, b);
            none[f] = { nat: n, web: b, differ: differ };
            if (c.exact) {
              check(differ.length === 0, what + ': equal, pixel for pixel', differ.length + ' pixels differ');
            } else {
              check(differ.length <= FIGHT_LIMIT && tallest <= 3, what + ': equal but for fading-sprite rows and shadow-edge pixels',
                differ.length + ' differ, ' + (100 * differ.length / (W * H)).toFixed(2) + '%, tallest patch ' + tallest + ' rows');
            }
          } else {
            const r = compareScaled(n, b, none[f] ? none[f].differ : []);
            check(r.unexplained === 0, what + ': within 1 per channel, but near the pixels that differ with no scaler',
              r.big + ' differ by more, ' + r.unexplained + ' of them away from one');
            if (c.name === 'menu' && f === 3500 && none[f]) {
              for (const [who, s] of [['browser', scanlines(none[f].web, b)], ['native', scanlines(none[f].nat, n)]]) {
                if (scaling === 2) {
                  check(s.dark > 0.3 && s.light > 0.3, who + ': the CRT scaler shows scanlines (rows much darker / about the same)',
                    s.dark.toFixed(2) + ' / ' + s.light.toFixed(2) + ' of ' + s.rows + ' rows');
                } else {
                  check(s.dark < 0.1, who + ': bilinear has no scanlines', s.dark.toFixed(2) + ' of ' + s.rows + ' rows much darker');
                }
              }
            }
          }
        }
      }
    }

    // A browser without what the renderer needs: a message on the page, not an alert() and not a blank picture.
    console.log('missing WebGL features');
    async function withoutFeature(init, expect, what) {
      const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
      const p = await ctx.newPage();
      const own = [];
      p.on('dialog', (d) => { own.push('dialog: ' + d.message()); d.dismiss().catch(() => {}); });
      p.on('pageerror', (e) => own.push('pageerror: ' + e.message));
      await p.addInitScript(init);
      const end = await runGame(p, base, [], confFor(0), null);
      check(end.state === 'error' && expect.test(end.status), what + ': the page says so', end.state + ': ' + end.status.replace(/\s+/g, ' '));
      check(end.messages.length === 1, what + ': the game\'s message reached the page once', JSON.stringify(end.messages));
      check(own.length === 0, what + ': no dialog or page error', own.join('; '));
      await ctx.close();
    }
    await withoutFeature(() => {
      const get = WebGL2RenderingContext.prototype.getExtension;
      WebGL2RenderingContext.prototype.getExtension = function (name) { return /^EXT_color_buffer_float$/i.test(name) ? null : get.call(this, name); };
      const list = WebGL2RenderingContext.prototype.getSupportedExtensions;
      WebGL2RenderingContext.prototype.getSupportedExtensions = function () { return list.call(this).filter((n) => n !== 'EXT_color_buffer_float'); };
    }, /floating-point textures/, 'no EXT_color_buffer_float');
    await withoutFeature(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, attrs) { return type === 'webgl2' ? null : get.call(this, type, attrs); };
    }, /cannot give the game WebGL 2/, 'no WebGL 2');

    check(problems.length === 0, 'no page errors, console errors or dialogs', problems.slice(0, 5).join(' | '));
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
