#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// Browser netplay (doc/browser-port/PLAN.md, C5): Chromium pages (Playwright; never run `playwright install`) and the
// native build fight through a local vnet relay by room code.
// Adapted from yquake2-browser tests/web/netplay.js (the relay on ports it picks with -dev-cert, the pages' relay
// knobs, the imitation of a hidden tab).
//
//   node tests/web/netplay.js --list             # the scenarios
//   node tests/web/netplay.js ws hidden-host     # these, one after the other
//   node tests/web/netplay.js                    # all of them
//   NETPLAY_SABOTAGE=nowake node tests/web/netplay.js hidden-host   # a failure proof (below)
//
// Each scenario: one side hosts with --listen (a room: START SERVER in the browser), the other joins by the room's
// code, both pick a pilot and a robot, and the host's player fights (walk, punch twice, three times over, the
// direction alternating as tests/net/test-fight.sh does) while the joiner's stands. The checks: both sides log the
// same "Match over" line (src/game/scenes/arena.c), their game states agreed ("arena hashes agree", no mismatch), and
// nothing went wrong on the way (page errors, crashes, refused datagrams).
//
//   ws           two pages over the relay's WebSocket
//   wt           two pages over WebTransport (the relay's development certificate)
//   hidden-host  over the WebSocket; the host's tab is hidden for NETPLAY_HIDE_SECS (default 5) in the middle of the
//                fight: the match goes on (hidden passes by vnet's wake and the ticker, src/platform/web.c) and ends
//                normally
//   hidden-start the host's tab is hidden right after its click: the game still starts, opens the room and lets
//                the joiner in while hidden (hidden passes before the game's start-up is done)
//   native-joins a native build (NATIVE_BUILD, default build/) joins a page's room over the relay's UDP port
//
// A hidden tab is imitated, as the reference ports do, because headless Chromium never hides a page: document.hidden
// and visibilityState, a visibilitychange event, no animation frames (held, and run when the page is shown again),
// setTimeout and setInterval held to at least NETPLAY_HIDE_MS (default 1000). Network events, MessageChannel messages
// and workers are left alone, as in a hidden tab.
//
// Failure proof (NETPLAY_SABOTAGE=nowake): the host's page gets wakeevery=0&ticker=0 (no wake, no ticker; only the
// throttled timer): hidden-host's "the hidden host kept up" check must FAIL.
//
// Environment: WASM_DIR (another build), NATIVE_BUILD, ASSETS_ZIP (default build-web/site/openomf-assets.zip),
// NETPLAY_FIGHT_SECS (at most this long a fight, default 300), NETPLAY_IMPAIR (vnet impairment on every player,
// for example lat=40,jit=10,loss=3; each player gets its own seed: the host 1, the joiner 2).
'use strict';
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { serve, SITE } = require('../tools/serve.js');

const root = path.resolve(__dirname, '..', '..');
const BUILD = process.env.WASM_DIR ? path.resolve(process.env.WASM_DIR) : SITE;
const RELAY_BIN = process.env.NETPLAY_RELAY || path.join(root, 'build', 'relay', 'vnet-relay');
const NATIVE_BUILD = path.resolve(process.env.NATIVE_BUILD || path.join(root, 'build'));
const ASSETS_ZIP = process.env.ASSETS_ZIP || path.join(root, 'build-web', 'site', 'openomf-assets.zip');
const FIGHT_SECS = +(process.env.NETPLAY_FIGHT_SECS || 300);
const HIDE_MS = +(process.env.NETPLAY_HIDE_MS || 1000);
const HIDE_SECS = +(process.env.NETPLAY_HIDE_SECS || 5);
const SABOTAGE = process.env.NETPLAY_SABOTAGE || '';
const IMPAIR = process.env.NETPLAY_IMPAIR || '';
const impairFor = (seed) => (IMPAIR ? IMPAIR + ',seed=' + seed : '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();

// What in a game's log is a fault.
const FAULTS = /Aborted|RuntimeError|The game crashed|hash mismatch|mismatch, we had|enet-vnet: refused/m;

let checks = 0, failures = 0;
function check(ok, what, detail) {
  checks++;
  if (!ok) { failures++; }
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && detail ? '\n         ' + String(detail).split('\n').join('\n         ') : ''}`);
  return ok;
}

// ---- processes -------------------------------------------------------------------------------------------------

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omf-netplay-'));
const children = new Set();
function track(child) {
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}
process.on('exit', () => {
  for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch (e) { /* gone */ } }
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) { /* best effort */ }
});
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

async function stopChild(c) {
  if (!c || c.exitCode !== null || c.signalCode !== null) { return; }
  try { process.kill(-c.pid, 'SIGTERM'); } catch (e) { return; }
  for (let i = 0; i < 50 && c.exitCode === null && c.signalCode === null; i++) { await sleep(100); }
  try { process.kill(-c.pid, 'SIGKILL'); } catch (e) { /* gone */ }
}

async function waitFor(f, ms) {
  const t0 = now();
  for (;;) {
    const r = await f();
    if (r) { return r; }
    if (now() - t0 > ms) { return null; }
    await sleep(200);
  }
}

// ---- the relay ---------------------------------------------------------------------------------------------------

// A relay on 127.0.0.1 on ports it picks: UDP (native players), the WebSocket (/vnet) and WebTransport with a
// development certificate (pages). origin: the exact host:port the pages are served from.
async function startRelay(origin) {
  if (!fs.existsSync(RELAY_BIN)) { execFileSync(path.join(root, 'scripts', 'build-relay.sh'), { stdio: 'inherit' }); }
  const args = ['-udp', '127.0.0.1:0', '-http', '127.0.0.1:0', '-wt', '127.0.0.1:0', '-dev-cert', '-origins', origin];
  const child = track(spawn(RELAY_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true }));
  let text = '';
  child.stdout.on('data', (d) => { text += d; });
  child.stderr.on('data', (d) => { text += d; });
  const t0 = now();
  while (!/^LISTEN /m.test(text)) {
    if (child.exitCode !== null) { throw new Error('the relay exited: ' + text); }
    if (now() - t0 > 15000) { throw new Error('the relay did not start: ' + text); }
    await sleep(50);
  }
  const line = /^LISTEN .*$/m.exec(text)[0];
  const port = (key) => { const m = new RegExp(key + '=\\S*:(\\d+)').exec(line); return m ? m[1] : ''; };
  return {
    child, log: () => text,
    udp: '127.0.0.1:' + port('udp'),
    ws: 'ws://127.0.0.1:' + port('http') + '/vnet',
    wt: 'https://127.0.0.1:' + port('wt') + '/vnet',
    cert: (/wt_cert_sha256=(\S+)/.exec(line) || [])[1] || '',
    stop: () => stopChild(child),
  };
}

// ---- pages -------------------------------------------------------------------------------------------------------

let envState = null;
async function env() {
  if (!envState) {
    if (!fs.existsSync(path.join(BUILD, 'openomf.wasm'))) { throw new Error(BUILD + '/openomf.wasm not found: run scripts/build-wasm.sh'); }
    const server = await serve(BUILD, 0);
    const port = server.address().port;
    envState = { server, browser: await chromium.launch(), base: `http://127.0.0.1:${port}/index.html`, origin: `127.0.0.1:${port}` };
  }
  return envState;
}
async function closeEnv() {
  if (!envState) { return; }
  try { await envState.browser.close(); } catch (e) { /* gone */ }
  await new Promise((r) => envState.server.close(r));
  envState = null;
}

// The page's address: the relay (o.transport 'wt': also WebTransport with the development certificate), the room of
// an invite link (o.room) and the game's arguments.
function pageQuery(o) {
  const q = new URLSearchParams({ test: '1', persist: '0' });
  q.set('relay', o.relay.ws);
  if (o.transport === 'wt') { q.set('relay_wt', o.relay.wt); q.set('relay_cert', o.relay.cert); }
  if (o.room) { q.set('room', o.room); }
  if (IMPAIR) { q.set('impair', impairFor(o.room ? 2 : 1)); }
  for (const k of Object.keys(o.query || {})) { q.set(k, o.query[k]); }
  q.set('args', JSON.stringify(['--log-level', 'DEBUG'].concat(o.args || [])));
  return q.toString();
}

// A page: m.out() (the game's log so far), m.key(name, ms), m.hidden(), m.room().
async function startPage(name, o) {
  const e = await env();
  const m = { name, kind: 'page', errors: [], lines: [] };
  m.context = await e.browser.newContext({ viewport: { width: 800, height: 700 }, deviceScaleFactor: 1 });
  m.page = await m.context.newPage();
  m.page.on('pageerror', (err) => m.errors.push('pageerror: ' + err.message));
  m.page.on('crash', () => m.errors.push('the page crashed'));
  // The game's whole log, in order: the page keeps only the last 20000 lines of each stream (omfOut, omfErr), which
  // a long fight at the DEBUG level can pass.
  m.page.on('console', (msg) => m.lines.push(msg.text()));
  m.page.on('dialog', (d) => { m.errors.push('dialog: ' + d.message()); d.dismiss().catch(() => {}); });
  const ev = (f, a) => m.page.evaluate(f, a).catch(() => null);
  m.out = async () => m.lines.join('\n');
  m.hidden = () => ev(() => window.omfTest.hidden);
  m.room = () => ev(() => window.omfTest.room);
  m.state = () => ev(() => window.omfState);
  // A press the game's polling is sure to see; the picture keeps the keyboard focus.
  m.key = async (k, ms) => {
    await m.page.keyboard.down(k);
    await sleep(ms || 120);
    await m.page.keyboard.up(k);
  };
  m.waitOut = (re, ms) => waitFor(async () => re.exec(await m.out()), ms);
  m.close = async () => { try { await m.context.close(); } catch (err) { /* gone */ } };
  await m.page.goto(e.base + '?' + pageQuery(o));
  await m.page.waitForFunction(() => ['ready', 'error', 'ended'].indexOf(window.omfState) >= 0, null, { timeout: 120000 });
  await m.page.click('#start');
  // o.hideAtStart: hidden at once, as when the player clicks and switches to another tab.
  if (o.hideAtStart) { await m.page.evaluate(HIDE_SRC(HIDE_MS)); }
  await m.page.waitForFunction(() => window.omfState !== 'ready', null, { timeout: 30000 });
  return m;
}

// The imitation of a hidden tab (see the top). Animation frames asked for while hidden are run when it is shown.
const HIDE_SRC = (floor) => `(function () {
  if (window.__omfHid) { return; }
  var saved = { st: window.setTimeout, si: window.setInterval, raf: window.requestAnimationFrame, frames: [] };
  window.__omfHid = saved;
  Object.defineProperty(document, 'hidden', { configurable: true, get: function () { return true; } });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: function () { return 'hidden'; } });
  window.setTimeout = function (f, ms) { var a = Array.prototype.slice.call(arguments, 2); return saved.st.apply(window, [f, Math.max(+ms || 0, ${floor})].concat(a)); };
  window.setInterval = function (f, ms) { var a = Array.prototype.slice.call(arguments, 2); return saved.si.apply(window, [f, Math.max(+ms || 0, ${floor})].concat(a)); };
  window.requestAnimationFrame = function (f) { saved.frames.push(f); return 0; };
  document.dispatchEvent(new Event('visibilitychange'));
})();`;
const UNHIDE_SRC = `(function () {
  var saved = window.__omfHid;
  if (!saved) { return; }
  delete document.hidden; delete document.visibilityState;
  window.setTimeout = saved.st; window.setInterval = saved.si; window.requestAnimationFrame = saved.raf;
  window.__omfHid = null;
  document.dispatchEvent(new Event('visibilitychange'));
  saved.frames.forEach(function (f) { saved.raf.call(window, f); });
})();`;

// ---- a native player --------------------------------------------------------------------------------------------

// The native build on an X server of its own (Xvfb, no key repeat), joining a room on the relay's UDP port; keys go
// in with xdotool, as tests/net/lib.sh does.
async function startNative(name, relay, code) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, name + '-'));
  for (const d of ['res/resources', 'config', 'state']) { fs.mkdirSync(path.join(dir, d), { recursive: true }); }
  execFileSync('cp', ['-r', path.join(NATIVE_BUILD, 'resources') + '/.', path.join(dir, 'res/resources')]);
  execFileSync('unzip', ['-q', '-j', '-o', ASSETS_ZIP, 'OMF2097/*', '-d', path.join(dir, 'res/resources')]);
  fs.symlinkSync(path.join(NATIVE_BUILD, 'shaders'), path.join(dir, 'res/shaders'));
  fs.writeFileSync(path.join(dir, 'config/openomf.conf'), 'screen_w=640\nscreen_h=480\nfs_mode=0\nvsync=false\n');
  let n = 90;
  while (fs.existsSync(`/tmp/.X${n}-lock`) || fs.existsSync(`/tmp/.X11-unix/X${n}`)) { n++; }
  const display = ':' + n;
  const xvfb = track(spawn('Xvfb', [display, '-screen', '0', '800x600x24', '-nolisten', 'tcp', '-ardelay', '3600000'], { stdio: 'ignore', detached: true }));
  await waitFor(async () => fs.existsSync(`/tmp/.X11-unix/X${n}`), 5000);
  const m = { name, kind: 'native', text: '', display, xvfb };
  m.child = track(spawn(path.join(NATIVE_BUILD, 'openomf'), ['--log-level', 'DEBUG', '--relay', relay.udp, '--connect', 'room:' + code], {
    cwd: dir, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, { DISPLAY: display, OPENOMF_RESOURCE_PATH: path.join(dir, 'res'), OPENOMF_CONFIG_PATH: path.join(dir, 'config') + '/',
      OPENOMF_STATE_PATH: path.join(dir, 'state') + '/', SDL_AUDIODRIVER: 'dummy', LIBGL_ALWAYS_SOFTWARE: '1' }, IMPAIR ? { VNET_IMPAIR: impairFor(2) } : {}),
  }));
  m.child.stdout.on('data', (d) => { m.text += d; });
  m.child.stderr.on('data', (d) => { m.text += d; });
  m.out = async () => m.text.replace(/\x1b\[[0-9;]*m/g, '');
  m.waitOut = (re, ms) => waitFor(async () => re.exec(await m.out()), ms);
  m.key = async (k, ms) => {
    const x = (args) => execFileSync('xdotool', args, { env: Object.assign({}, process.env, { DISPLAY: display }) });
    x(['mousemove', '400', '300']);
    x(['keydown', k === 'Enter' ? 'Return' : k]);
    await sleep(ms || 120);
    x(['keyup', k === 'Enter' ? 'Return' : k]);
  };
  m.close = async () => { await stopChild(m.child); await stopChild(xvfb); };
  m.errors = [];
  return m;
}

// ---- the fight ---------------------------------------------------------------------------------------------------

// Both sides connected and ready, a pilot and a robot picked, then the host's player fights until the match is over.
// o.during(elapsedSecs): called between rounds (the hidden-host scenario hides the host's tab there).
async function fight(host, join, o) {
  o = o || {};
  check(!!await host.waitOut(/client connected/, 60000), `${host.name}: the joiner connected`, (await host.out()).slice(-1500));
  check(!!await join.waitOut(/connected to server/, 60000), `${join.name}: connected to the host`, (await join.out()).slice(-1500));
  check(!!await host.waitOut(/network peer is ready/, 30000), `${host.name}: the peer is ready`);
  check(!!await join.waitOut(/network peer is ready/, 30000), `${join.name}: the peer is ready`);
  await sleep(1000);
  // A pilot, then a robot, on both sides (Enter is punch, which selects).
  for (let i = 0; i < 2; i++) {
    await Promise.all([host.key('Enter'), join.key('Enter')]);
    await sleep(1500);
  }
  const t0 = now();
  let rounds = 0;
  const over = async () => /Match over/.test(await host.out()) || /Match over/.test(await join.out());
  while (now() - t0 < FIGHT_SECS * 1000 && !await over()) {
    if (o.during) { await o.during((now() - t0) / 1000); }
    const dirs = rounds % 2 === 0 ? ['ArrowRight', 'ArrowRight', 'ArrowLeft'] : ['ArrowLeft', 'ArrowLeft', 'ArrowRight'];
    rounds++;
    for (const d of dirs) {
      await host.key(d, 1000);
      await host.key('Enter'); await sleep(300);
      await host.key('Enter'); await sleep(300);
    }
  }
  if (o.after) { await o.after(); }
  // The other side's verdict comes a moment later.
  const outcome = async (m) => {
    const r = await m.waitOut(/Match over: [^\n]*/, 20000);
    return r ? r[0].trim() : '';
  };
  const ho = await outcome(host), jo = await outcome(join);
  check(!!ho, `${host.name} saw the match end (${ho}) in ${Math.round((now() - t0) / 1000)} s`);
  check(!!jo, `${join.name} saw the match end (${jo})`);
  check(ho && ho === jo, 'both saw the same winner and scores');
  for (const m of [host, join]) {
    const text = await m.out();
    check(/arena hashes agree/.test(text), `${m.name}: the game states agreed`);
    const fault = FAULTS.exec(text);
    check(!fault, `${m.name}: no fault in the log`, fault && text.slice(Math.max(0, fault.index - 400), fault.index + 400));
    check(m.errors.length === 0, `${m.name}: no page errors`, m.errors.join('\n'));
  }
  return { host: ho, join: jo };
}

// ---- scenarios ---------------------------------------------------------------------------------------------------

async function hostRoom(relay, o) {
  const host = await startPage('host', Object.assign({ relay, args: ['--listen'] }, o));
  const code = await waitFor(async () => { const st = await host.room(); return st && st.state === 'ready' && st.hosting ? st.code : null; }, 30000);
  check(!!code, `host: the room is ready (${code})`, JSON.stringify(await host.room()) + '\n' + (await host.out()).slice(-1500));
  return { host, code };
}

async function pagesPair(transport) {
  const e = await env();
  const relay = await startRelay(e.origin);
  const { host, code } = await hostRoom(relay, { transport });
  // The joiner opens the invite link.
  const join = await startPage('join', { relay, transport, room: code });
  try {
    const want = transport === 'wt' ? 'relay-wt' : 'relay-ws';
    const hr = await waitFor(async () => { const st = await host.room(); return st && st.transport ? st : null; }, 10000);
    const jr = await waitFor(async () => { const st = await join.room(); return st && st.state === 'ready' ? st : null; }, 30000);
    check(hr && hr.transport === want, `host: over ${want}`, JSON.stringify(hr));
    check(jr && jr.transport === want && jr.code === code, `join: in room ${code} over ${want}`, JSON.stringify(jr));
    const shown = await host.page.evaluate(() => document.getElementById('netlink').textContent);
    check(new RegExp('[?&]room=' + code + '$').test(shown), `host: the panel shows the invite link (${shown})`);
    await fight(host, join);
  } finally {
    await join.close(); await host.close(); await relay.stop();
  }
}

async function hiddenHost() {
  const e = await env();
  const relay = await startRelay(e.origin);
  const query = SABOTAGE === 'nowake' ? { wakeevery: '0', ticker: '0' } : {};
  const { host, code } = await hostRoom(relay, { query });
  const join = await startPage('join', { relay, room: code });
  let hid = null;
  try {
    await fight(host, join, {
      during: async (secs) => {
        if (hid || secs < 10) { return; }
        // Hidden for HIDE_SECS in the middle of the fight; the joiner's game must not stall for longer than a
        // moment: its frames go on, and its peer (the hidden host) answers.
        const before = await host.hidden() || {};
        const outBefore = (await join.out()).length;
        await host.page.evaluate(HIDE_SRC(HIDE_MS));
        const t = now();
        while (now() - t < HIDE_SECS * 1000) { await sleep(250); }
        const after = await host.hidden() || {};
        await host.page.evaluate(UNHIDE_SRC);
        hid = { secs: (now() - t) / 1000, passes: (after.passes || 0) - (before.passes || 0), byWake: (after.byWake || 0) - (before.byWake || 0),
          byTick: (after.byTick || 0) - (before.byTick || 0), byTimer: (after.byTimer || 0) - (before.byTimer || 0), ticker: after.ticker,
          joinLog: (await join.out()).slice(outBefore) };
      },
    });
    check(!!hid, 'the host was hidden during the fight');
    if (hid) {
      const rate = hid.passes / hid.secs;
      console.log(`  host while hidden: ${hid.passes} passes in ${hid.secs.toFixed(1)} s (${hid.byWake} by a wake, ${hid.byTick} by the ticker, ${hid.byTimer} by the timer; ticker ${hid.ticker})`);
      check(rate >= 25, `the hidden host kept up (${rate.toFixed(0)} passes a second, at least 25)`);
      check(!/disconnect|timed out/i.test(hid.joinLog), 'the joiner did not lose the host while it was hidden', hid.joinLog.slice(-1500));
    }
  } finally {
    await join.close(); await host.close(); await relay.stop();
  }
}

async function hiddenStart() {
  const e = await env();
  const relay = await startRelay(e.origin);
  const { host, code } = await hostRoom(relay, { hideAtStart: true });
  let join = null;
  try {
    if (code) {
      join = await startPage('join', { relay, room: code });
      check(!!await host.waitOut(/client connected/, 60000), 'host (hidden): the joiner connected', (await host.out()).slice(-1500));
      check(!!await join.waitOut(/network peer is ready/, 30000), 'join: the peer is ready');
      check(!!await host.waitOut(/network peer is ready/, 30000), 'host (hidden): the peer is ready');
    }
    const st = await host.hidden() || {};
    check(st.passes > 0 && await host.page.evaluate(() => document.hidden), `host: hidden the whole time, ${st.passes} passes`, JSON.stringify(st));
    await host.page.evaluate(UNHIDE_SRC);
    for (const m of [host, join].filter(Boolean)) {
      const text = await m.out();
      const fault = FAULTS.exec(text);
      check(!fault, `${m.name}: no fault in the log`, fault && text.slice(Math.max(0, fault.index - 400), fault.index + 400));
      check(m.errors.length === 0, `${m.name}: no page errors`, m.errors.join('\n'));
    }
  } finally {
    if (join) { await join.close(); }
    await host.close(); await relay.stop();
  }
}

async function nativeJoins() {
  if (!fs.existsSync(path.join(NATIVE_BUILD, 'openomf'))) { throw new Error(NATIVE_BUILD + '/openomf not found (NATIVE_BUILD: a native build with USE_VNET)'); }
  if (!fs.existsSync(ASSETS_ZIP)) { throw new Error(ASSETS_ZIP + ' not found (scripts/fetch-assets.sh)'); }
  const e = await env();
  const relay = await startRelay(e.origin);
  const { host, code } = await hostRoom(relay, {});
  const join = await startNative('native', relay, code);
  try {
    check(!!await join.waitOut(/room: in room/, 30000), `native: in room ${code} over the relay's UDP port`, (await join.out()).slice(-1500));
    await fight(host, join);
  } finally {
    await join.close(); await host.close(); await relay.stop();
  }
}

const SCENARIOS = { ws: () => pagesPair('ws'), wt: () => pagesPair('wt'), 'hidden-host': hiddenHost, 'hidden-start': hiddenStart, 'native-joins': nativeJoins };

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--list') { console.log(Object.keys(SCENARIOS).join('\n')); return; }
  const chosen = args.length ? args : Object.keys(SCENARIOS);
  for (const name of chosen) {
    if (!SCENARIOS[name]) { throw new Error('no scenario ' + name + ' (--list)'); }
  }
  try {
    for (const name of chosen) {
      console.log(name + (SABOTAGE ? ` (sabotage: ${SABOTAGE})` : '') + (IMPAIR ? ` (impaired: ${IMPAIR})` : ''));
      try { await SCENARIOS[name](); } catch (e) { check(false, name + ' ran to the end', e.stack || e); }
    }
  } finally {
    await closeEnv();
  }
  console.log(`netplay: ${checks - failures} passed, ${failures} failed`);
  process.exitCode = failures ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exit(2); });
