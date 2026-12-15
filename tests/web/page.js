#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// The page's states and paths (doc/browser-port/PLAN.md, C6), with a screenshot of each in SHOTS (default
// build-web/screens): loading, ready (the arena behind the panel), the join form's checks, the game running, the keys
// and files sheets, a phone, a room hosted and joined from the start panel with the ping during the match, every room
// error a player can meet (no such room, relay down, room full), and a page that cannot load the game.
// Chromium through Playwright (never run `playwright install`), a local relay for the online part.
//
//   node tests/web/page.js            # all scenarios
//   node tests/web/page.js online     # these
//   node tests/web/page.js --list
//
// Every scenario also checks that the page logged no console error, apart from the browser's own report of a refused
// connection where the scenario makes one on purpose.
'use strict';
const { chromium, devices } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { serve, SITE } = require('../tools/serve.js');

const root = path.resolve(__dirname, '..', '..');
const BUILD = process.env.WASM_DIR ? path.resolve(process.env.WASM_DIR) : SITE;
const RELAY_BIN = process.env.NETPLAY_RELAY || path.join(root, 'build', 'relay', 'vnet-relay');
const SHOTS = path.resolve(process.env.SHOTS || path.join(root, 'build-web', 'screens'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let checks = 0, failures = 0;
function check(ok, what, detail) {
  checks++;
  if (!ok) { failures++; }
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && detail ? '\n         ' + String(detail).split('\n').join('\n         ') : ''}`);
  return ok;
}

// ---- the relay (as in netplay.js) ---------------------------------------------------------------------------------

const children = new Set();
process.on('exit', () => { for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch (e) { /* gone */ } } });
process.on('SIGINT', () => process.exit(130));

async function startRelay(origin, extra) {
  if (!fs.existsSync(RELAY_BIN)) { execFileSync(path.join(root, 'scripts', 'build-relay.sh'), { stdio: 'inherit' }); }
  const args = ['-udp', '127.0.0.1:0', '-http', '127.0.0.1:0', '-wt', '127.0.0.1:0', '-dev-cert', '-origins', origin].concat(extra || []);
  const child = spawn(RELAY_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  children.add(child);
  child.on('exit', () => children.delete(child));
  let text = '';
  child.stdout.on('data', (d) => { text += d; });
  child.stderr.on('data', (d) => { text += d; });
  for (let t = 0; !/^LISTEN /m.test(text); t += 50) {
    if (child.exitCode !== null || t > 15000) { throw new Error('the relay did not start: ' + text); }
    await sleep(50);
  }
  const line = /^LISTEN .*$/m.exec(text)[0];
  return {
    ws: 'ws://127.0.0.1:' + /http=\S*:(\d+)/.exec(line)[1] + '/vnet',
    stop: async () => { try { process.kill(-child.pid, 'SIGTERM'); } catch (e) { /* gone */ } await sleep(200); },
  };
}

// ---- pages -------------------------------------------------------------------------------------------------------

let env = null;
async function setup() {
  if (!fs.existsSync(path.join(BUILD, 'openomf.wasm'))) { throw new Error(BUILD + '/openomf.wasm not found: run scripts/build-wasm.sh'); }
  fs.mkdirSync(SHOTS, { recursive: true });
  const server = await serve(BUILD, 0);
  const port = server.address().port;
  env = { server, browser: await chromium.launch(), base: `http://127.0.0.1:${port}/index.html`, origin: `127.0.0.1:${port}` };
}

// A page in a context of its own. o.query: the address's parameters; o.device: a Playwright device; o.route: set up
// routes before loading. allowed: console errors this scenario causes on purpose.
async function open(name, o) {
  o = o || {};
  const ctxOpts = o.device ? Object.assign({}, devices[o.device]) : { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 };
  const context = await env.browser.newContext(ctxOpts);
  const page = await context.newPage();
  const m = { name, context, page, errors: [], lines: [] };
  page.on('console', (msg) => {
    m.lines.push(msg.text());
    if (msg.type() === 'error' && !(o.allowed && o.allowed.test(msg.text()))) { m.errors.push('console: ' + msg.text()); }
  });
  page.on('pageerror', (e) => m.errors.push('pageerror: ' + e.message));
  if (o.route) { await o.route(page); }
  const q = new URLSearchParams(Object.assign({ test: '1', persist: '0' }, o.query || {}));
  await page.goto((o.base || env.base) + '?' + q.toString());
  m.ready = () => page.waitForFunction(() => ['ready', 'error', 'ended'].indexOf(window.omfState) >= 0, null, { timeout: 120000 })
    .then(() => page.evaluate(() => window.omfState));
  m.shot = async (file, opts) => { await page.screenshot(Object.assign({ path: path.join(SHOTS, file + '.png') }, opts || {})); };
  m.text = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return e ? e.textContent : null; }, sel);
  m.visible = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && !e.closest('[hidden]') && e.getClientRects().length > 0; }, sel);
  m.waitFor = (f, arg, ms) => page.waitForFunction(f, arg, { timeout: ms || 30000 }).then(() => true, () => false);
  m.out = () => m.lines.join('\n');
  m.close = () => context.close().catch(() => {});
  m.noErrors = () => check(m.errors.length === 0, `${name}: no console errors`, m.errors.join('\n'));
  return m;
}

// ---- scenarios -----------------------------------------------------------------------------------------------------

async function loading() {
  // The game data comes slowly (a second server that sends it in 64 KB pieces): the download's stat bar.
  const slow = await serve(BUILD, 0, { slow: /openomf-assets\.zip$/, slowMs: 60 });
  const m = await open('loading', { base: `http://127.0.0.1:${slow.address().port}/index.html` });
  try {
    check(await m.waitFor(() => !document.getElementById('meter').hidden && document.getElementById('progress').value > 0, null, 60000),
      'loading: the stat bar shows the download', await m.text('#status'));
    check(/game data: [0-9.]+ [KM]B of/.test(await m.text('#status')), 'loading: the status says how much has come', await m.text('#status'));
    await m.shot('01-loading');
    check(await m.ready() === 'ready', 'loading: then ready');
    check(!await m.visible('#meter'), 'loading: the bar goes once the data is in');
    m.noErrors();
  } finally { await m.close(); slow.close(); }
}

async function landing() {
  // Without a relay: no online part. With one: Host and Join.
  const m = await open('landing', { query: { arena: '3' } });
  try {
    check(await m.ready() === 'ready', 'landing: ready');
    check(await m.page.evaluate(() => window.omfArena) === 'Fire Pit', 'landing: the arena asked for is drawn (Fire Pit)');
    const lit = await m.page.evaluate(() => {
      const c = document.getElementById('backdrop').getContext('2d').getImageData(0, 0, 320, 200).data;
      let n = 0;
      for (let i = 0; i < c.length; i += 4) { if (c[i] + c[i + 1] + c[i + 2] > 60) { n++; } }
      return n;
    });
    check(lit > 20000, `landing: the backdrop holds the arena (${lit} lit pixels of 64000)`);
    check(await m.page.evaluate(() => document.activeElement && document.activeElement.id) === 'start', 'landing: Start has the focus');
    check(!await m.visible('#online'), 'landing: no online part without a relay');
    await m.page.evaluate(() => document.fonts.ready);
    check(await m.page.evaluate(() => ['Big Shoulders Display', 'Chakra Petch'].every((fam) =>
      Array.from(document.fonts).some((f) => f.family.replace(/"/g, '') === fam && f.status === 'loaded'))),
    'landing: the page fonts are loaded');
    await sleep(1500);   // the lights come up
    await m.shot('02-ready');
    m.noErrors();
  } finally { await m.close(); }
}

async function joinForm() {
  const m = await open('join form', { query: { arena: '0', relay: 'ws://127.0.0.1:9/vnet' }, allowed: /WebSocket connection to .* failed|ERR_CONNECTION_REFUSED/ });
  try {
    check(await m.ready() === 'ready', 'join form: ready');
    check(await m.visible('#online'), 'join form: Host and Join are offered with a relay');
    await sleep(1400);
    await m.shot('03-ready-online');
    await m.page.click('#joinform button');
    check(await m.visible('#joinerror') && /Enter the room code/.test(await m.text('#joinerror')), 'join form: an empty code is refused', await m.text('#joinerror'));
    await m.page.fill('#joincode', 'io01ab');
    await m.page.press('#joincode', 'Enter');
    check(/6 letters and digits/.test(await m.text('#joinerror')), 'join form: a code with I, O, 0, 1 is refused', await m.text('#joinerror'));
    check(await m.page.evaluate(() => document.getElementById('joincode').getAttribute('aria-invalid')) === 'true', 'join form: the field is marked invalid');
    check(await m.page.evaluate(() => window.omfState) === 'ready', 'join form: the game did not start');
    await m.page.fill('#joincode', 'WWWWWW');
    check(await m.page.evaluate(() => { const e = document.getElementById('joincode'); return e.scrollWidth <= e.clientWidth; }),
      'join form: six of the widest letters fit in the field');
    await m.page.fill('#joincode', 'io01ab');
    await m.shot('04-join-refused');
    // A code read out in halves joins (the relay here is down: only the code the game was given matters).
    await m.page.fill('#joincode', 'abc-def');
    await m.page.click('#joinform button');
    check(await m.waitFor(() => window.omfTest.room && window.omfTest.room.code === 'ABCDEF', null, 30000), 'join form: "abc-def" joins room ABCDEF',
      JSON.stringify(await m.page.evaluate(() => window.omfTest.room)));
    m.noErrors();
  } finally { await m.close(); }
}

async function running() {
  const m = await open('running', { query: { arena: '2' } });
  try {
    check(await m.ready() === 'ready', 'running: ready');
    await m.page.click('#start');
    check(await m.waitFor(() => window.omfState === 'running'), 'running: the game runs');
    check(await m.visible('#console') && await m.visible('#help') && !await m.visible('#ping'), 'running: the console shows the keyboard hint, no ping offline');
    await sleep(4000);
    await m.shot('05-running');
    // The keys sheet: opened by its button, closed by Escape, and the keyboard goes back to the game.
    await m.page.click('#keysbtn');
    check(await m.visible('#keys') && await m.page.evaluate(() => document.getElementById('keysbtn').getAttribute('aria-expanded')) === 'true',
      'running: Keys opens its sheet');
    await m.shot('06-keys');
    await m.page.keyboard.press('Escape');
    check(!await m.visible('#keys') && await m.page.evaluate(() => document.activeElement.id) === 'canvas', 'running: Escape closes it and gives the game the keys');
    // A screenshot (F1) and the files sheet.
    await m.page.keyboard.press('F1');
    check(await m.waitFor(() => window.omfTest.savedFiles().some((p) => /screenshot\/.*\.png$/.test(p)), null, 10000),
      'running: F1 saves a screenshot', JSON.stringify(await m.page.evaluate(() => window.omfTest.savedFiles())));
    await m.page.click('#filesbtn');
    const link = await m.page.evaluate(() => { const a = document.querySelector('#filelist a'); return a && { href: a.href, download: a.download }; });
    check(link && /^blob:/.test(link.href) && /\.png$/.test(link.download), 'running: Your files offers it as a download', JSON.stringify(link));
    if (link) {
      const [dl] = await Promise.all([m.page.waitForEvent('download'), m.page.click('#filelist a')]);
      const p = await dl.path();
      const head = fs.readFileSync(p).subarray(0, 8).toString('hex');
      check(head === '89504e470d0a1a0a', 'running: the download is the PNG');
    }
    await m.shot('07-files');
    await m.page.click('#files .close');
    check(!await m.visible('#files'), 'running: the sheet closes');
    m.noErrors();
  } finally { await m.close(); }
}

async function phone() {
  const m = await open('phone', { device: 'Pixel 7', query: { arena: '4' } });
  try {
    check(await m.ready() === 'ready', 'phone: ready');
    check(await m.visible('#device'), 'phone: the page says a keyboard or gamepad is needed', await m.text('#device'));
    check(await m.visible('#start'), 'phone: Start is still offered (a gamepad works)');
    await sleep(1400);
    await m.shot('08-phone');
    m.noErrors();
  } finally { await m.close(); }
}

// Host from the start panel, join with the code from the other's start panel: the console, the invite link, the
// ping on both sides during the match.
async function online() {
  const relay = await startRelay(env.origin);
  const q = { relay: relay.ws, args: JSON.stringify(['--log-level', 'DEBUG']) };
  const host = await open('host', { query: Object.assign({ arena: '1' }, q) });
  let join = null;
  try {
    check(await host.ready() === 'ready', 'online: the host is ready');
    await host.page.click('#host');
    check(await host.waitFor(() => window.omfTest.room && window.omfTest.room.state === 'ready'), 'online: the room is open');
    const code = await host.page.evaluate(() => window.omfTest.room.code);
    check(await host.text('#netstatus .code') === code && /\?room=/.test(await host.text('#netlink')), `online: the console shows the code ${code} and the invite link`);
    check(!await host.visible('#help'), 'online: the room replaces the keyboard hint');
    await host.shot('09-room-open', { clip: { x: 180, y: 740, width: 920, height: 120 } });
    await host.shot('09-room-open-full');

    join = await open('join', { query: Object.assign({ arena: '1' }, q) });
    check(await join.ready() === 'ready', 'online: the joiner is ready');
    await join.page.fill('#joincode', code.toLowerCase());
    await join.page.click('#joinform button');
    check(await host.waitFor(() => window.omfTest.ping.ms >= 0, null, 60000) && await join.waitFor(() => window.omfTest.ping.ms >= 0, null, 60000),
      'online: both sides measure a ping');
    for (const m of [host, join]) { await m.page.click('#canvas'); }
    for (let i = 0; i < 2; i++) {
      await Promise.all([host.page.keyboard.press('Enter'), join.page.keyboard.press('Enter')]);
      await sleep(1500);
    }
    check(await host.waitFor(() => !document.getElementById('ping').hidden, null, 10000), 'online: the host shows the ping');
    const shown = await host.page.evaluate(() => ({
      ms: document.getElementById('pingms').textContent, bars: document.querySelectorAll('#pingbar i.on').length,
      label: document.getElementById('pingbar').getAttribute('aria-valuetext'), via: document.getElementById('pingvia').textContent,
      reported: window.omfTest.ping.ms,
    }));
    check(/^\d+$/.test(shown.ms) && shown.bars >= 1 && /connection, \d+ ms/.test(shown.label), `online: ${shown.ms} ms, ${shown.bars} bars, "${shown.label}"`, JSON.stringify(shown));
    check(shown.via === 'Over WebSocket', 'online: and the transport', shown.via);
    check(await join.waitFor(() => !document.getElementById('ping').hidden, null, 10000), 'online: the joiner shows it too');
    await sleep(3000);
    await host.shot('10-match-ping');
    await host.shot('10-match-ping-console', { clip: { x: 180, y: 740, width: 920, height: 120 } });
    // The joiner leaves: the host's ping goes away once its game notices (ENet times out the peer).
    await join.close();
    join = null;
    check(await host.waitFor(() => document.getElementById('ping').hidden, null, 60000), 'online: the host\'s ping goes once the opponent has left');
    host.noErrors();
  } finally {
    if (join) { await join.close(); }
    await host.close();
    await relay.stop();
  }
}

// What a player meets when a room can't be had: the console says it in plain words.
async function roomErrors() {
  const refused = /WebSocket connection to .* failed|ERR_CONNECTION_REFUSED/;
  // No room has the code (a valid code nobody made).
  let relay = await startRelay(env.origin);
  let m = await open('no such room', { query: { relay: relay.ws } });
  try {
    await m.ready();
    await m.page.fill('#joincode', 'ABCDEF');
    await m.page.click('#joinform button');
    check(await m.waitFor(() => window.omfTest.room && window.omfTest.room.state === 'failed'), 'errors: joining a code nobody made fails');
    const t = await m.text('#netstatus');
    check(/No room has that code/.test(t) && await m.page.evaluate(() => document.getElementById('netstatus').className) === 'error', `errors: "${t}"`);
    await m.shot('11-error-no-room', { clip: { x: 180, y: 740, width: 920, height: 120 } });
    m.noErrors();
  } finally { await m.close(); await relay.stop(); }

  // The relay is down: hosting fails with what to do.
  m = await open('relay down', { query: { relay: 'ws://127.0.0.1:9/vnet' }, allowed: refused });
  try {
    await m.ready();
    await m.page.click('#host');
    check(await m.waitFor(() => window.omfTest.room && window.omfTest.room.state === 'failed', null, 60000), 'errors: hosting with the relay down fails');
    const t = await m.text('#netstatus');
    check(/relay/.test(t) && /Check your connection/.test(t), `errors: "${t}"`);
    await m.shot('12-error-relay-down', { clip: { x: 180, y: 740, width: 920, height: 120 } });
    m.noErrors();
  } finally { await m.close(); }

  // The room is full: a relay with rooms of two, a host, a joiner, and a third.
  relay = await startRelay(env.origin, ['-max-members', '2']);
  const pages = [];
  try {
    const host = await open('full: host', { query: { relay: relay.ws } });
    pages.push(host);
    await host.ready();
    await host.page.click('#host');
    await host.waitFor(() => window.omfTest.room && window.omfTest.room.state === 'ready');
    const code = await host.page.evaluate(() => window.omfTest.room.code);
    for (const name of ['full: second', 'full: third']) {
      const p = await open(name, { query: { relay: relay.ws, room: code } });
      pages.push(p);
      await p.ready();
      await p.page.click('#start');
      await p.waitFor(() => window.omfTest.room && (window.omfTest.room.state === 'ready' || window.omfTest.room.state === 'failed'));
    }
    const third = pages[2];
    const t = await third.text('#netstatus');
    check(/That room is full/.test(t), `errors: a third player is told "${t}"`);
    await third.shot('13-error-room-full', { clip: { x: 180, y: 740, width: 920, height: 120 } });
    third.noErrors();
  } finally { for (const p of pages) { await p.close(); } await relay.stop(); }
}

async function loadFailure() {
  const m = await open('load failure', { route: (page) => page.route('**/openomf.wasm', (route) => route.fulfill({ status: 404, body: 'gone' })),
    allowed: /404|Failed to load resource|wasm|both async and sync fetching/i });
  try {
    check(await m.ready() === 'error', 'load failure: the page ends in its error state');
    check(/could not be loaded|Could not start/.test(await m.text('#status')) && await m.visible('#reload'), 'load failure: it says so and offers a reload', await m.text('#status'));
    await m.shot('14-load-failure');
  } finally { await m.close(); }
}

const SCENARIOS = { loading, landing, 'join-form': joinForm, running, phone, online, 'room-errors': roomErrors, 'load-failure': loadFailure };

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--list') { console.log(Object.keys(SCENARIOS).join('\n')); return; }
  const chosen = args.length ? args : Object.keys(SCENARIOS);
  for (const n of chosen) { if (!SCENARIOS[n]) { throw new Error('no scenario ' + n + ' (--list)'); } }
  await setup();
  try {
    for (const n of chosen) {
      console.log(n);
      try { await SCENARIOS[n](); } catch (e) { check(false, n + ' ran to the end', e.stack || e); }
    }
  } finally {
    await env.browser.close();
    env.server.close();
  }
  console.log(`page: ${checks - failures} passed, ${failures} failed (screenshots in ${SHOTS})`);
  process.exitCode = failures ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exit(2); });
