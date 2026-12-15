#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// The browser half of tests/deploy/check-deploy.sh: the deployed site as visitors meet it (no test hooks, no test
// server). Chromium reaches the site under the host name game.example.org (--host-resolver-rules maps it to
// 127.0.0.1; no proxy), so the page behaves as a public one: ?test=1 does nothing.
//
//   SITE=https://game.example.org:PORT/ [SPKI=base64] EXPECT_VIA='Over WebTransport' \
//     [NATIVE_DIR=DIR NATIVE_ARGS='["--relay","127.0.0.1:PORT","--connect","room:@CODE@"]'] node tests/deploy/deploy.js
//
// SPKI: the SHA-256 of the test certificate's public key, for --ignore-certificate-errors-spki-list (the site's TLS and
// the relay's WebTransport use the same certificate files, as deploy.md sets them up).
// Checks: the page loads with the site's files and nothing else fails; the game data downloads through the page;
// ?test=1 (with args= and relay=) changes nothing; the online part is offered; one page hosts a room and shows its
// code and invite link; a second page opens the invite link and joins; both connect, show the ping and its
// transport (EXPECT_VIA) while a pilot and a robot are picked; the host's ping goes when the joiner leaves; every
// WebSocket goes to the configured relay only; the native game from the package, with the guide's command line
// (NATIVE_ARGS, run in NATIVE_DIR), joins a third page's room. Prints one line per check, exits 0 only if all passed.
//
// Adapted from yquake2-browser tests/deploy/deploy.js.
'use strict';
const { chromium } = require('playwright');
const { spawn, execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SITE = process.env.SITE;
const SPKI = process.env.SPKI || '';
const EXPECT_VIA = process.env.EXPECT_VIA || 'Over WebSocket';
const NATIVE_DIR = process.env.NATIVE_DIR || '';
// RELAY_STATS=http://127.0.0.1:PORT/stats: the relay's counters, read right after the fight
const RELAY_STATS = process.env.RELAY_STATS || '';
async function statsNow() {
  try { return await (await fetch(RELAY_STATS)).json(); } catch (e) { return null; }
}
const NATIVE_ARGS = process.env.NATIVE_ARGS ? JSON.parse(process.env.NATIVE_ARGS) : null;
if (!SITE) { console.error('SITE is not set (tests/deploy/check-deploy.sh does)'); process.exit(2); }
const siteUrl = new URL(SITE);
const HOSTNAME = siteUrl.hostname;
const WS = siteUrl.protocol === 'https:' ? 'wss://' : 'ws://';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FAULTS = /Aborted|RuntimeError|The game crashed|The game stopped|hash mismatch|mismatch, we had|enet-vnet: refused/m;

let checks = 0, failures = 0;
function check(ok, what, detail) {
  checks++;
  if (!ok) { failures++; }
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && detail ? '\n         ' + String(detail).split('\n').join('\n         ') : ''}`);
  return !!ok;
}
async function waitFor(f, ms) {
  const t0 = Date.now();
  for (;;) {
    const r = await f();
    if (r) { return r; }
    if (Date.now() - t0 > ms) { return null; }
    await sleep(200);
  }
}

// ---- processes ---------------------------------------------------------------------------------------------------
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omf-deploy-'));
const children = new Set();
function track(child) { children.add(child); child.on('exit', () => children.delete(child)); return child; }
async function stopChild(c) {
  if (!c || c.exitCode !== null || c.signalCode !== null) { return; }
  try { process.kill(-c.pid, 'SIGTERM'); } catch (e) { return; }
  for (let i = 0; i < 50 && c.exitCode === null && c.signalCode === null; i++) { await sleep(100); }
  try { process.kill(-c.pid, 'SIGKILL'); } catch (e) { /* gone */ }
}
process.on('exit', () => {
  for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch (e) { /* gone */ } }
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) { /* best effort */ }
});
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

// ---- pages -------------------------------------------------------------------------------------------------------
let browser = null;
async function openPage(name, url) {
  const m = { name, errors: [], consoleErrors: [], lines: [], sockets: [], requests: [], bad: [] };
  m.context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  m.page = await m.context.newPage();
  m.page.on('pageerror', (e) => m.errors.push('pageerror: ' + e.message));
  m.page.on('crash', () => m.errors.push('the page crashed'));
  m.page.on('dialog', (d) => { m.errors.push('dialog: ' + d.message()); d.dismiss().catch(() => {}); });
  m.page.on('console', (c) => { m.lines.push(c.text()); if (c.type() === 'error') { m.consoleErrors.push(c.text()); } });
  m.page.on('websocket', (ws) => m.sockets.push(ws.url()));
  m.page.on('request', (r) => m.requests.push(new URL(r.url())));
  m.page.on('response', (r) => { if (r.status() >= 400) { m.bad.push(r.status() + ' ' + new URL(r.url()).pathname); } });
  m.ev = (f, a) => Promise.race([m.page.evaluate(f, a).catch(() => null), sleep(10000).then(() => null)]);
  m.text = (sel) => m.ev((s) => { const e = document.querySelector(s); return e ? e.textContent : null; }, sel);
  m.visible = (sel) => m.ev((s) => { const e = document.querySelector(s); return !!e && !e.closest('[hidden]') && e.getClientRects().length > 0; }, sel);
  m.state = () => m.ev(() => window.omfState);
  m.out = () => m.lines.join('\n');
  m.ready = () => waitFor(async () => { const s = await m.state(); return s === 'ready' || s === 'error' || s === 'ended' ? s : null; }, 120000);
  m.ping = () => m.ev(() => ({
    shown: !document.getElementById('ping').hidden, ms: document.getElementById('pingms').textContent,
    via: document.getElementById('pingvia').textContent, label: document.getElementById('pingbar').getAttribute('aria-valuetext'),
  }));
  m.close = async () => { try { await m.context.close(); } catch (e) { /* gone */ } };
  await m.page.goto(url);
  return m;
}
async function hostRoom(m) {
  await m.page.click('#host', { timeout: 10000 });
  return waitFor(async () => { const c = await m.text('#netstatus .code'); return c && /^[A-HJ-NP-Z2-9]{6}$/.test(c) ? c : null; }, 60000);
}
const relaySockets = (m) => m.sockets.every((u) => u.startsWith(WS + siteUrl.host + '/vnet') || u.startsWith(WS + HOSTNAME + ':'));

// ---- the native game from the package ------------------------------------------------------------------------------
async function startNative(code) {
  const home = fs.mkdtempSync(path.join(tmpRoot, 'home-'));
  const cfg = path.join(home, '.local', 'share', 'OpenOMF');
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, 'openomf.conf'), 'screen_w=640\nscreen_h=480\nfs_mode=0\nvsync=false\n');
  let n = 90;
  while (fs.existsSync(`/tmp/.X${n}-lock`) || fs.existsSync(`/tmp/.X11-unix/X${n}`)) { n++; }
  const display = ':' + n;
  const xvfb = track(spawn('Xvfb', [display, '-screen', '0', '800x600x24', '-nolisten', 'tcp', '-ardelay', '3600000'], { stdio: 'ignore', detached: true }));
  await waitFor(async () => fs.existsSync(`/tmp/.X11-unix/X${n}`), 5000);
  // the guide's arguments, plus the log level the test reads; the environment of a desktop: a fresh home, nothing of
  // OpenOMF's own variables (the package must find its resources beside itself)
  const env = {};
  for (const k of Object.keys(process.env)) { if (!/^(OPENOMF_|XDG_)|proxy/i.test(k)) { env[k] = process.env[k]; } }
  Object.assign(env, { HOME: home, DISPLAY: display, SDL_AUDIODRIVER: 'dummy', LIBGL_ALWAYS_SOFTWARE: '1' });
  const args = NATIVE_ARGS.map((a) => a.replace('@CODE@', code)).concat(['--log-level', 'DEBUG']);
  const m = { text: '', display };
  m.child = track(spawn('./openomf', args, { cwd: NATIVE_DIR, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env }));
  m.child.stdout.on('data', (d) => { m.text += d; });
  m.child.stderr.on('data', (d) => { m.text += d; });
  // a Release build logs to its log file only (in the state directory, here under the fresh home), not to stderr
  const logFile = path.join(cfg, 'openomf.log');
  m.out = () => {
    let log = '';
    try { log = fs.readFileSync(logFile, 'utf8'); } catch (e) { /* not yet */ }
    return (m.text + '\n' + log).replace(/\x1b\[[0-9;]*m/g, '');
  };
  m.waitOut = (re, ms) => waitFor(async () => re.exec(m.out()), ms);
  m.key = async (k) => {
    const x = (a) => execFileSync('xdotool', a, { env: Object.assign({}, process.env, { DISPLAY: display }) });
    x(['mousemove', '400', '300']); x(['keydown', k]); await sleep(120); x(['keyup', k]);
  };
  m.close = async () => { await stopChild(m.child); await stopChild(xvfb); };
  return m;
}

// ---- the checks ---------------------------------------------------------------------------------------------------
async function main() {
  // No proxy for the browser: everything here is loopback, and a proxy variable in the environment would otherwise
  // answer for the mapped host name.
  const env = {};
  for (const k of Object.keys(process.env)) { if (!/proxy/i.test(k)) { env[k] = process.env[k]; } }
  const args = [`--host-resolver-rules=MAP ${HOSTNAME} 127.0.0.1`, '--no-proxy-server'];
  // The test certificate: --ignore-certificate-errors-spki-list lets the page's HTTPS through; WebTransport (QUIC)
  // also refuses a certificate that no public root issued unless --webtransport-developer-mode is given. A real
  // deployment has a Let's Encrypt certificate and needs neither.
  if (SPKI) { args.push('--ignore-certificate-errors-spki-list=' + SPKI, '--webtransport-developer-mode'); }
  browser = await chromium.launch({ args, env });
  const all = [];
  try {
    // ---- the host's page, opened with test hooks that must do nothing ----------------------------------------
    const hook = '?test=1&persist=0&args=' + encodeURIComponent('--listen') + '&relay=' + encodeURIComponent('ws://evil.example.org/vnet');
    const host = await openPage('host', SITE + hook);
    all.push(host);
    const st = await host.ready();
    check(st === 'ready', 'the host page reaches "ready" (the game data is downloaded, checked and kept)', st + ' ' + (await host.text('#status')));
    check(await host.ev(() => typeof window.omfTest) === 'undefined', '?test=1 on a deployed page: no test hooks (window.omfTest is not there)');
    check(host.lines.some((t) => /\?test=1 is ignored/.test(t)), 'the console says that ?test=1 is ignored', host.lines.slice(0, 20).join(' | '));
    check(await host.visible('#start') && await host.state() === 'ready', 'the page waits for the player: a Start button, no game started by args=--listen');
    check(await host.visible('#online'), 'the config.js relay turned online play on: Host a room and Join are offered');
    const paths = host.requests.map((u) => u.pathname);
    check(paths.filter((p) => p === '/openomf-assets.zip').length === 1, 'the page downloaded the game data from the site, once', paths.join(' '));
    for (const f of ['/openomf.wasm', '/openomf.data', '/openomf.js', '/config.js', '/fonts/big-shoulders-display.woff2']) {
      check(paths.includes(f), `the page loaded ${f}`);
    }
    check(host.requests.every((u) => u.host === siteUrl.host || u.protocol === 'data:' || u.protocol === 'blob:'), 'every request went to the site itself', host.requests.map((u) => u.href).filter((h) => !h.startsWith(SITE)).join(' '));
    check(host.bad.length === 0, 'every request to the site was answered (no 4xx or 5xx)', host.bad.join(', '));

    // ---- host a room --------------------------------------------------------------------------------------------
    const code = await hostRoom(host);
    check(!!code, 'Host a room: the console shows a room code', (await host.text('#netstatus')) + '\n' + host.out().slice(-1500));
    if (!code) { return; }
    const link = await host.text('#netlink');
    check(link === `${SITE}?room=${code}`, 'the invite link is the site\'s address with ?room=CODE', link);
    check(/^Room [A-Z2-9]{6} is open\./.test(await host.text('#netstatus')), 'the console says "Room CODE is open."', await host.text('#netstatus'));

    // ---- join by the invite link ----------------------------------------------------------------------------------
    const join = await openPage('joiner', link);
    all.push(join);
    check(await join.ready() === 'ready', 'the joiner page (the invite link) reaches "ready"');
    check(await join.text('#status') === `Ready. You were invited to room ${code}.`, 'the invite link\'s page says it was invited', await join.text('#status'));
    check(await join.text('#start') === `Join room ${code}`, 'and its button reads "Join room CODE"', await join.text('#start'));
    check(join.requests.filter((u) => u.pathname === '/openomf-assets.zip').length === 1, 'a second visitor downloads the game data too (its own browser profile)');
    await join.page.click('#start', { timeout: 10000 });
    check(!!await waitFor(async () => /^In room [A-Z2-9]{6}\. The host is choosing/.test(await join.text('#netstatus') || ''), 60000),
      'the joiner\'s console says "In room CODE. The host is choosing a pilot and a robot."', await join.text('#netstatus'));
    // connected: the game reports the ping from then on
    const both = await waitFor(async () => (await host.ping()).shown && (await join.ping()).shown, 60000);
    check(!!both, 'host and joiner connected: both consoles show the ping', JSON.stringify([await host.ping(), await join.ping()]));
    // a pilot, then a robot, on both sides (Enter selects)
    for (const m of [host, join]) { await m.page.click('#canvas'); }
    for (let i = 0; i < 2; i++) {
      await Promise.all([host.page.keyboard.press('Enter'), join.page.keyboard.press('Enter')]);
      await sleep(1500);
    }
    await sleep(3000);
    for (const m of [host, join]) {
      const p = await m.ping();
      check(p.shown && /^\d+$/.test(p.ms) && /connection, \d+ ms$/.test(p.label || ''), `${m.name}: the ping in the fight: ${p.ms} ms, "${p.label}"`, JSON.stringify(p));
      check(p.via === EXPECT_VIA, `${m.name}: the transport is "${EXPECT_VIA}"`, p.via);
      check(m.sockets.length === 0 || relaySockets(m), `${m.name}: every WebSocket went to the relay named in config.js (${m.sockets.length || 'none: WebTransport'})`, m.sockets.join(' '));
      check(!m.sockets.some((u) => /evil/.test(u)), `${m.name}: relay= in the address opened no connection`);
    }
    // the relay dropped nothing while the two played (read now, with both pages open: once a page closes, datagrams
    // still on their way to it may be counted as drops, which says nothing about the game)
    if (RELAY_STATS) {
      const st = await statsNow();
      const dropped = ['rate_limited', 'ws_queue_drops', 'wt_datagram_drops', 'wt_rx_queue_drops'].filter((k) => st && st[k] !== 0);
      check(!!st && st.data_forwarded > 0 && dropped.length === 0,
        `the relay forwarded the fight's data and dropped none of it (data_forwarded ${st && st.data_forwarded}; rate_limited, ws_queue_drops, wt_datagram_drops, wt_rx_queue_drops 0)`,
        dropped.map((k) => k + '=' + st[k]).join(' '));
    }
    await join.close();
    all.splice(all.indexOf(join), 1);
    check(!!await waitFor(async () => !(await host.ping()).shown, 60000), 'the host\'s ping goes when the joiner leaves');
    for (const m of [host, join]) {
      const f = m.errors.concat(((FAULTS.exec(m.out()) || [])[0]) || []);
      check(f.length === 0, `${m.name}: no page error and no fault in the game's output`, f.join('; ').slice(0, 300));
      check(m.consoleErrors.length === 0, `${m.name}: no console errors`, m.consoleErrors.join('\n').slice(0, 600));
    }
    await host.close();
    all.splice(all.indexOf(host), 1);

    // ---- a native player: the package's game with the guide's command line ---------------------------------------
    if (!NATIVE_DIR || !NATIVE_ARGS) {
      console.log('  note: no NATIVE_DIR: the native join is not run');
    } else if (spawnSync('which', ['Xvfb']).status !== 0 || spawnSync('which', ['xdotool']).status !== 0) {
      check(false, 'the native join needs Xvfb and xdotool (Ubuntu: apt-get install xvfb xdotool)');
    } else {
      const host2 = await openPage('host2', SITE);
      all.push(host2);
      check(await host2.ready() === 'ready', 'a third page is ready');
      const code2 = await hostRoom(host2);
      check(!!code2, 'it hosts a room', await host2.text('#netstatus'));
      const nat = await startNative(code2);
      try {
        check(!!await nat.waitOut(new RegExp('room: in room ' + code2), 30000), `the native game (the guide's line) enters room ${code2} over the relay's UDP port`, nat.out().slice(-1500));
        // It runs with no OPENOMF_* variable, so it found openomf.bk and OMF2097/ beside itself: it could not have
        // reached a room otherwise. (Its "Resource path" line is written before the log file is opened, and a
        // Release build has no other log target, so the line itself cannot be checked.)
        check(/Starting OpenOMF v/.test(nat.out()), 'it started from its own directory and wrote its log file in the fresh home', nat.out().slice(0, 600));
        check(!!await nat.waitOut(/connected to server/, 60000), 'it connects to the page\'s game', nat.out().slice(-1500));
        check(!!await nat.waitOut(/network peer is ready/, 30000), 'the native game says the network peer is ready', nat.out().slice(-1500));
        check(!!await waitFor(async () => (await host2.ping()).shown, 60000), 'the page shows the ping to the native player');
        await host2.page.click('#canvas');
        for (let i = 0; i < 2; i++) { await host2.page.keyboard.press('Enter'); await nat.key('Return'); await sleep(1500); }
        const f = FAULTS.exec(nat.out());
        check(!f, 'no fault in the native game\'s output', f && nat.out().slice(Math.max(0, f.index - 400), f.index + 400));
      } finally {
        await nat.close();
      }
      check(host2.errors.length === 0 && !FAULTS.test(host2.out()), 'host2: no page error and no fault', host2.errors.join('; '));
    }
  } finally {
    for (const m of all) { await m.close(); }
    await browser.close().catch(() => {});
    for (const c of children) { await stopChild(c); }
  }
}

main().then(() => {
  console.log(`deploy.js: ${checks - failures} passed, ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}, (e) => { console.log('  FAIL ' + (e && e.stack || e)); console.log(`deploy.js: ${checks - failures} passed, ${failures + 1} failed`); process.exit(1); });
