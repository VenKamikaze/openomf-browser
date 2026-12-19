// SPDX-License-Identifier: MIT
//
// The page around the browser build of OpenOMF (doc/browser-port/PLAN.md, C2).
// Adapted from yquake2-browser web/page.js (the click-to-start overlay, the audio unlock, the IndexedDB sync queue that
// watches the game's file closes, the canvas fit, the browser keys and full screen, the test hooks and the rule that
// ?test=1 acts only on a page served from this machine).
//
// Loads openomf.js, puts the game data (web/data.js) into the game's resource directory /omf/resources (openomf.bk, the
// language files and gamecontrollerdb.txt are already there, packaged with the build), keeps the settings and the state
// (/persist/config, /persist/state: openomf.conf, saved pilots, scores, recordings, screenshots) in IndexedDB (IDBFS),
// starts the game from a click (so that audio may start) and ends in a clear "the game has ended" state.
//
// Test hooks, only with ?test=1, and ?test=1 acts only on a page served from this machine or when config.js has
// testMode: true:
//   args=JSON|TEXT   game arguments (a JSON array, or words split at spaces)
//   persist=0        no IndexedDB for settings and state: they are in memory only
//   idb=off          the data cache fails as a browser without IndexedDB does
//   window.omfState  loading, ready, running, ended, error
//   window.omfOut, omfErr   the game's output lines; window.omfExit {code}; window.omfSyncs (IndexedDB writes done)
//   window.omfMessages  the game's error message boxes (err_msgbox)
//   window.omfEscapeLocked  true while full screen holds Escape for the game (Keyboard Lock)
//   window.omfData   { fromCache, kept, files } of the game data as it was loaded
//   window.omfTest   FS, audioState, start(), readFile, writeFile, listFiles, syncNow, net (the relay), hidden,
//                    room (Module.omfNet), ping (window.omfPing), savedFiles() (the Your files list, as paths)
//   arena=N          the arena behind the start panel (0-4) instead of a random one
//                    (the hidden-tab counters of src/platform/web.c)
//   relay=URL        the vnet relay's WebSocket URL (ws://HOST:PORT/vnet) in place of config.js's relay, which must
//                    name none, and only on a page served from this machine (see "The relay" below)
//   relay_wt=URL     the relay's WebTransport URL (https://HOST:PORT/vnet), tried first; same rules as relay=
//   relay_cert=HEX   the SHA-256 of a development relay's certificate (-dev-cert), 64 hex digits; same rules
//   impair=SPEC      VNET_IMPAIR for the game's relay connections (lat=60,jit=20,loss=2,seed=3)
//   wakeevery=N      let only every Nth wake from the network run a hidden pass (0: none; a failure proof of the
//                    hidden-tab tests); ticker=0: no ticker worker; nogate=1: hidden passes without a network game
//
// Online play (doc/browser-port/PLAN.md, D9, C5 and C6): with a relay, "Host a room" on the start panel (or START
// SERVER in the game's NETWORK PLAY menu) makes a room, and the console under the picture shows its code and an invite
// link, ?room=CODE, which joins it ("Join" with the code does too). During an online game the console shows the ping,
// the number the arena shows (half the round trip to the opponent).
//
// The look (page.css, C6): before the start, an arena from the game's own data fills the picture (drawArena below).
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var CONFIG = window.OMF_CONFIG || {};
  var LOOPBACK_RE = /^(localhost|127(\.[0-9]{1,3}){3}|\[::1\]|::1)$/i;
  var TEST_ASKED = params.get('test') === '1';
  var LOOPBACK = LOOPBACK_RE.test(location.hostname);
  var TEST = TEST_ASKED && (LOOPBACK || CONFIG.testMode === true);
  if (TEST_ASKED && !TEST) { console.info('?test=1 is ignored: this page is not served from this machine and config.js does not allow test mode.'); }
  var PERSIST = !(TEST && params.get('persist') === '0');
  // config.js's layout (with ?test=1 also layout= in the address): 'fill' gives the picture the whole window
  var LAYOUT = (TEST && params.get('layout')) || CONFIG.layout || 'page';
  if (LAYOUT === 'fill') { document.documentElement.classList.add('fill'); }
  else if (LAYOUT !== 'page') { console.warn('config.js: layout is \'page\' or \'fill\', not ' + JSON.stringify(LAYOUT)); }

  // ---- The relay --------------------------------------------------------------------------------------
  // Adapted from yquake2-browser web/page.js. The relay is config.js's (OMF_CONFIG.relay), and nothing else: when it
  // names one, relay=, relay_wt= and relay_cert= in the address are ignored (a page with testMode: true acts on
  // ?test=1, and a crafted link must not send its visitors to another relay). When config.js names none, a test page
  // (?test=1) served from this machine may take one from the address; anywhere else no online play is offered. The
  // game gets the relay in its environment (OMF_NET_RELAY, ...) and has no setting for it (src/game/utils/net_vnet.c).
  var MAX_RELAY = 255;
  // The scheme in lower case: vnet compares it case-sensitively.
  var RELAY_RE = /^wss?:\/\/(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?\/[\x21-\x7e]*$/;
  var NET = { relay: '', relayWt: '', relayCert: '', impair: '', note: '', locked: false };
  (function () {
    var cfg = CONFIG.relay;
    if (cfg) {
      NET.locked = true;
      if (typeof cfg !== 'string') { NET.note = 'config.js: relay must be a string, ws://HOST:PORT/vnet: online play is off.'; }
      else if (cfg.length > MAX_RELAY) { NET.note = 'config.js: relay is ' + cfg.length + ' characters long (at most ' + MAX_RELAY + '): online play is off.'; }
      else if (!RELAY_RE.test(cfg)) { NET.note = 'config.js: relay is not a ws:// or wss:// URL in lower case (wss://HOST/vnet): online play is off.'; }
      else { NET.relay = cfg; }
    }
    if (NET.note) { console.warn(NET.note); }
    if (!TEST) { return; }
    function knob(name, max, re, what) {
      var v = params.get(name);
      if (v === null || v === '') { return ''; }
      if (name !== 'impair') {
        if (!LOOPBACK) { console.warn('Ignored ' + name + '= in the address: it acts only on a page served from this machine (localhost, 127.x.x.x, ::1).'); return ''; }
        if (NET.locked) { console.warn('Ignored ' + name + '= in the address: config.js names a relay, and only it is used.'); return ''; }
      }
      if (v.length > max || !re.test(v)) { console.warn('Ignored ' + name + '= in the address: ' + what); return ''; }
      return v;
    }
    var r = knob('relay', MAX_RELAY, RELAY_RE, 'give the relay as ws://HOST:PORT/vnet or wss://HOST/vnet, the scheme in lower case');
    if (r) { NET.relay = r; }
    NET.relayWt = knob('relay_wt', MAX_RELAY, /^https:\/\/[\x21-\x7e]+$/, 'give the WebTransport address as https://HOST:PORT/vnet');
    NET.relayCert = knob('relay_cert', 64, /^[0-9a-fA-F]{64}$/, 'give the certificate hash as 64 hex digits');
    NET.impair = knob('impair', 120, /^[a-z]+=[0-9.]+(,[a-z]+=[0-9.]+)*$/, 'for example lat=30,jit=10,loss=3,seed=7');
  })();
  var ONLINE = !!(NET.relay || NET.relayWt);

  // An invite link: ?room=CODE joins that room (vnet's codes: 6 symbols, no I, O, 0 or 1).
  var ROOM = (params.get('room') || '').toUpperCase();
  if (ROOM && !/^[A-HJ-NP-Z2-9]{6}$/.test(ROOM)) {
    console.warn('Ignored room= in the address: a room code is 6 letters and digits.');
    ROOM = '';
  }

  var RESOURCE_ROOT = '/omf';                      // OPENOMF_RESOURCE_PATH: the game finds resources/openomf.bk below it
  var RESOURCE_DIR = RESOURCE_ROOT + '/resources';
  var PERSIST_DIR = '/persist';
  var CONFIG_DIR = PERSIST_DIR + '/config';        // openomf.conf
  var STATE_DIR = PERSIST_DIR + '/state';          // openomf.log, SCORES.DAT, save/, rec/, screenshot/
  var CLOSE_DELAY_MS = 10;

  var canvas = document.getElementById('canvas');
  var overlay = document.getElementById('overlay');
  var statusEl = document.getElementById('status');
  var progressEl = document.getElementById('progress');
  var startBtn = document.getElementById('start');
  var stageEl = document.getElementById('stage');
  var fullscreenBtn = document.getElementById('fullscreen');
  var reloadBtn = document.getElementById('reload');
  var helpEl = document.getElementById('help');
  var noteEl = document.getElementById('note');
  var testInfoEl = document.getElementById('testinfo');
  var netEl = document.getElementById('net');
  var netStatusEl = document.getElementById('netstatus');
  var netInviteEl = document.getElementById('netinvite');
  var netLinkEl = document.getElementById('netlink');
  var netCopyBtn = document.getElementById('netcopy');
  var backdropEl = document.getElementById('backdrop');
  var arenaNameEl = document.getElementById('arenaname');
  var meterEl = document.getElementById('meter');
  var onlineEl = document.getElementById('online');
  var hostBtn = document.getElementById('host');
  var joinForm = document.getElementById('joinform');
  var joinCodeEl = document.getElementById('joincode');
  var joinErrorEl = document.getElementById('joinerror');
  var deviceEl = document.getElementById('device');
  var consoleEl = document.getElementById('console');
  var pingEl = document.getElementById('ping');
  var pingMsEl = document.getElementById('pingms');
  var pingBarEl = document.getElementById('pingbar');
  var pingViaEl = document.getElementById('pingvia');
  var keysBtn = document.getElementById('keysbtn');
  var filesBtn = document.getElementById('filesbtn');
  var fileListEl = document.getElementById('filelist');
  var noFilesEl = document.getElementById('nofiles');

  var FS = null;
  var game = null;                                 // the module instance createOpenOMF resolves
  var running = false;
  var ended = false;
  var notes = [];
  var gameMessage = '';                            // the game's error message box text (err_msgbox, src/utils/msgbox.c)

  window.omfOut = [];
  window.omfErr = [];
  window.omfSyncs = 0;
  setState('loading');

  function setState(s) { window.omfState = s; }
  function showStatus(text, isError) {
    statusEl.textContent = text;
    statusEl.className = isError ? 'error' : '';
  }
  function describe(e) { return (e && (e.message || e.name)) ? (e.message || e.name) : String(e); }
  function capped(arr, max) { if (arr.length > max) { arr.splice(0, max / 2); } return arr; }

  // The end: a message and a reload button, never a frozen picture.
  function finish(message, isError) {
    if (ended) { return; }
    ended = true;
    running = false;
    stopSyncing();
    setState(isError ? 'error' : 'ended');
    overlay.hidden = false;
    stageEl.classList.remove('running');
    meterEl.hidden = true;
    startBtn.hidden = true;
    onlineEl.hidden = true;
    helpEl.hidden = true;
    fullscreenBtn.hidden = true;
    consoleEl.hidden = true;
    closeSheets(false);
    if (document.fullscreenElement) { document.exitFullscreen().catch(function () {}); }
    if (document.pointerLockElement) { document.exitPointerLock(); }
    showStatus(message, isError);
    reloadBtn.hidden = false;
    reloadBtn.focus();
  }
  reloadBtn.addEventListener('click', function () { location.reload(); });

  var Module = {
    canvas: canvas,
    print: function (text) {
      console.log(text);
      capped(window.omfOut, 20000).push(text);
    },
    printErr: function (text) {
      console.warn(text);
      capped(window.omfErr, 20000).push(text);
    },
    preRun: [function (m) {
      // the environment is read when the game starts (src/resources/resource_paths.c)
      m.ENV.OPENOMF_RESOURCE_PATH = RESOURCE_ROOT;
      m.ENV.OPENOMF_CONFIG_PATH = CONFIG_DIR;
      m.ENV.OPENOMF_STATE_PATH = STATE_DIR;
      // SDL takes keys only while the picture has the focus: the page's own buttons and the browser keep theirs
      m.ENV.SDL_EMSCRIPTEN_KEYBOARD_ELEMENT = '#canvas';
      // The relay (above): the game reads it when it opens a room.
      if (NET.relay) { m.ENV.OMF_NET_RELAY = NET.relay; }
      if (NET.relayWt) { m.ENV.OMF_NET_RELAY_WT = NET.relayWt; }
      if (NET.relayCert) { m.ENV.OMF_NET_RELAY_CERTHASH = NET.relayCert; }
      if (NET.impair) { m.ENV.VNET_IMPAIR = NET.impair; }
    }],
    // The hidden-tab ticker, a file of the site's own (src/platform/web.c).
    omfTickerUrl: 'ticker.js',
    // The room's status, whenever it changes (src/game/utils/net_vnet.c): the panel under the picture.
    omfNetStatus: function (st) { showRoom(st); },
    // The code of a room this player hosts, once it is ready.
    omfNetRoom: function (code) { console.info('Room code ' + code + ': invite link ' + inviteLink(code)); },
    // The opponent's ping in ms (-1: the connection ended).
    omfNetPing: function (ms) { onPing(ms); },
    // the game's error message box (it would be an alert()): shown when the game stops
    omfMessage: function (text) {
      gameMessage = text;
      window.omfMessages = (window.omfMessages || []).concat([text]);
    },
    // exit(): the player quit (status 0, src/main.c), or the game could not start (main() returned 1)
    onExit: function (code) {
      window.omfExit = { code: code };
      if (Module.omfHidden) { Module.omfHidden.stop(); }
      var msg = code === 0 ? 'The game has ended.' :
        gameMessage ? 'The game stopped: ' + gameMessage :
        'The game stopped with an error (exit status ' + code + '). The browser console has its log.';
      msg += '\nReload the page to play again.';
      stopSyncing();
      syncNow().then(function () { finish(msg, code !== 0); },
                     function () { finish(msg + '\n(Saving to the browser failed.)', code !== 0); });
    },
    onAbort: function (what) {
      // still loading: openomf.js could not fetch or compile openomf.wasm
      if (window.omfState === 'loading') { loadFailed(what); return; }
      if (Module.omfHidden) { Module.omfHidden.stop(); }
      var msg = 'The game crashed: ' + describe(what) + '\nReload the page to try again.';
      stopSyncing();
      syncNow().then(function () { finish(msg, true); }, function () { finish(msg, true); });
    }
  };

  // ---- Files --------------------------------------------------------------------------------------------

  function exists(path) { try { FS.stat(path); return true; } catch (e) { return false; } }
  function mkdirs(path) {
    var at = '';
    path.split('/').filter(Boolean).forEach(function (part) {
      at += '/' + part;
      if (!exists(at)) { FS.mkdir(at); }
    });
  }
  function syncfs(populate) {
    return new Promise(function (resolve, reject) {
      FS.syncfs(populate, function (err) { if (err) { reject(err); } else { resolve(); } });
    });
  }

  // What is in the persisted folders, without the log (the game keeps it open and writes it all the time).
  function walk(dir, out) {
    FS.readdir(dir).forEach(function (name) {
      if (name === '.' || name === '..') { return; }
      var p = dir + '/' + name;
      var st;
      try { st = FS.stat(p); } catch (e) { return; }
      if (FS.isDir(st.mode)) { walk(p, out); } else if (name !== 'openomf.log') { out.push(p + ':' + st.size + ':' + (+st.mtime)); }
    });
    return out;
  }
  function persistSignature() { return walk(PERSIST_DIR, []).sort().join('|'); }

  // The IndexedDB sync queue: a request that arrives while a write is running is not dropped, one more write follows
  // it (several requests share that one), and the promise settles when the write that covers this request has finished.
  var lastSignature = '';
  var writing = false;
  var current = Promise.resolve();
  var queued = null;
  var syncTimer = 0;
  var closeTimer = 0;

  function run() {
    writing = true;
    var sig = persistSignature();
    current = syncfs(false).then(function () { lastSignature = sig; window.omfSyncs++; writing = false; },
      function (e) { writing = false; console.warn('Saving to the browser failed:', e); throw e; });
    return current;
  }
  function syncNow() {
    if (!PERSIST || !FS) { return Promise.resolve(); }
    if (!writing) { return run(); }
    if (!queued) {
      var go = function () { queued = null; return run(); };
      queued = current.then(go, go);
    }
    return queued;
  }
  // Only once startSyncing() has run: before that, IndexedDB is still being read into /persist, and a write of a half
  // loaded folder would delete from IndexedDB everything not read yet.
  // A write that failed (a full disk) is not tried again until something else changes.
  var failedSignature = null;
  function syncIfChanged() {
    if (!syncing) { return; }
    var sig = persistSignature();
    if (sig === lastSignature || sig === failedSignature) { return; }
    syncNow().then(function () { failedSignature = null; }, function () {
      if (failedSignature === null) { showNote('Your settings and saved pilots could not be kept in this browser (its storage refused them).'); }
      failedSignature = sig;
    });
  }

  // The game writes its files with plain C file calls (settings_save, sg_save, scores_write, recordings): watch the
  // closes of files opened for writing in the persisted folders, and write to IndexedDB a moment after the last one.
  // This replaces the C hook PLAN.md D7 planned; it covers every writer without touching them.
  var syncing = false;
  function startSyncing() {
    if (!PERSIST || syncing) { return; }
    syncing = true;
    lastSignature = persistSignature();
    var realClose = FS.close;
    FS.close = function (stream) {
      var path = stream && stream.path;
      var wrote = stream && (stream.flags & 3) !== 0;
      var r = realClose.apply(FS, arguments);
      if (wrote && path && path.indexOf(PERSIST_DIR + '/') === 0 && !/\/openomf\.log$/.test(path)) {
        clearTimeout(closeTimer);
        closeTimer = setTimeout(syncIfChanged, CLOSE_DELAY_MS);
      }
      return r;
    };
    // A safety net for anything changed without a close.
    syncTimer = setInterval(syncIfChanged, 1000);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') { syncIfChanged(); } });
    window.addEventListener('pagehide', syncIfChanged);
  }
  function stopSyncing() { clearInterval(syncTimer); }

  // Download and unpacking progress: a stat bar, as on the pilot screen.
  function showProgress(p) {
    showStatus(p.text || '');
    if ((p.phase === 'download' || p.phase === 'unpack') && p.total) {
      meterEl.hidden = false;
      progressEl.max = p.total;
      progressEl.value = p.done;
    } else {
      meterEl.hidden = true;
    }
  }

  // ---- The arena behind the start panel --------------------------------------------------------------------
  // One of the five arenas, from the game's own data (ARENAn.BK, src/formats/bk.c): the header (file id, a byte, the
  // width and height), then the animations, each starting with the file offset of the next and its number (50 or more
  // ends them), then the 8-bit background image and the palettes (6-bit VGA colours; the first one is the arena's).
  var ARENAS = ['Stadium', 'Danger Room', 'Power Plant', 'Fire Pit', 'Desert'];
  function bkBackground(bytes) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var w = dv.getUint16(5, true), h = dv.getUint16(7, true);
    var pos = 9, found = false;
    for (var guard = 0; guard < 64 && !found; guard++) {
      if (pos + 5 > bytes.length) { return null; }
      var next = dv.getUint32(pos, true);
      if (bytes[pos + 4] >= 50) { pos += 5; found = true; break; }
      if (next <= pos) { return null; }
      pos = next;
    }
    if (!found) { return null; }
    if (w !== 320 || h !== 200 || pos + w * h + 1 + 768 > bytes.length) { return null; }
    var pixels = bytes.subarray(pos, pos + w * h);
    var pal = bytes.subarray(pos + w * h + 1, pos + w * h + 1 + 768);
    return { w: w, h: h, pixels: pixels, pal: pal };
  }
  function drawArena(files) {
    try {
      var pick = Math.floor(Math.random() * ARENAS.length);
      if (TEST && /^[0-4]$/.test(params.get('arena') || '')) { pick = +params.get('arena'); }
      var f = files.filter(function (x) { return x.name === 'ARENA' + pick + '.BK'; })[0];
      var bg = f && bkBackground(f.bytes);
      if (!bg) { return; }
      var ctx = backdropEl.getContext('2d');
      var img = ctx.createImageData(bg.w, bg.h);
      for (var i = 0; i < bg.pixels.length; i++) {
        var c = bg.pixels[i] * 3;
        img.data[i * 4] = (bg.pal[c] & 63) * 255 / 63;
        img.data[i * 4 + 1] = (bg.pal[c + 1] & 63) * 255 / 63;
        img.data[i * 4 + 2] = (bg.pal[c + 2] & 63) * 255 / 63;
        img.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      arenaNameEl.textContent = ARENAS[pick];
      arenaNameEl.hidden = false;
      stageEl.classList.add('lit');
      window.omfArena = ARENAS[pick];
    } catch (e) {
      console.warn('no arena behind the start panel:', e);
    }
  }

  // Before main(): the settings and state from IndexedDB, the game data into the resource directory.
  function prepare() {
    FS = game.FS;
    mkdirs(RESOURCE_DIR);
    mkdirs(PERSIST_DIR);
    var ready = Promise.resolve();
    if (PERSIST) {
      FS.mount(game.IDBFS, {}, PERSIST_DIR);
      showStatus('Loading saved settings...');
      // Private windows and blocked site data can make IndexedDB fail: play without keeping anything.
      ready = syncfs(true).catch(function (e) {
        PERSIST = false;
        notes.push('Settings and saved pilots will not be kept: this browser would not let the page use its storage (' + describe(e) + ').');
        console.warn('IndexedDB unavailable:', e);
      });
    }
    return ready.then(function () {
      mkdirs(CONFIG_DIR);
      mkdirs(STATE_DIR);
      var hooks = { idb: TEST ? params.get('idb') : null };
      return OMFData.load((CONFIG.data || {}).assets, hooks, showProgress);
    }).then(function (data) {
      data.files.forEach(function (f) { FS.writeFile(RESOURCE_DIR + '/' + f.name, f.bytes); });
      drawArena(data.files);
      window.omfData = { fromCache: data.fromCache, kept: data.kept, files: data.files.length };
      if (data.note) { notes.push(data.note); }
      meterEl.hidden = true;
      startSyncing();
      ready_();
    });
  }
  // A message for the player: on the start screen, or under the picture while the game runs.
  function showNote(text) {
    noteEl.textContent = text;
    noteEl.hidden = !text;
    if (running) { helpNote = true; helpEl.textContent = text; helpEl.hidden = false; }
  }
  function ready_() {
    setState('ready');
    showStatus(ROOM && ONLINE ? 'Ready. You were invited to room ' + ROOM + '.' : 'Ready.');
    if (ROOM && ONLINE) {
      startBtn.textContent = 'Join room ' + ROOM;
    } else if (ONLINE) {
      onlineEl.hidden = false;
    } else if (ROOM) {
      notes.push('This page has no relay for online play, so the room in the link (' + ROOM + ') cannot be joined.');
    }
    if (NET.note) { notes.push(NET.note); }
    if (notes.length) { noteEl.textContent = notes.join('\n'); noteEl.hidden = false; }
    // Phones and tablets: the game wants keys (or a gamepad); say so, and still let them start.
    deviceEl.hidden = !(window.matchMedia && window.matchMedia('(pointer: coarse)').matches &&
      !window.matchMedia('(any-pointer: fine)').matches);
    startBtn.hidden = false;
    startBtn.focus();
  }

  function testArgs() {
    if (!TEST || !params.get('args')) { return []; }
    var a = params.get('args');
    try { var v = JSON.parse(a); if (Array.isArray(v)) { return v.map(String); } } catch (e) { /* plain words */ }
    return a.split(' ').filter(Boolean);
  }
  // An invite link joins its room, and the start panel's Host and Join buttons give theirs (online); the test hook's
  // arguments come after.
  var chosenArgs = null;
  function gameArgs() {
    var a = chosenArgs || ((ROOM && ONLINE) ? ['--connect', 'room:' + ROOM] : []);
    return a.concat(testArgs());
  }

  // ---- The room panel ---------------------------------------------------------------------------------
  function inviteLink(code) {
    var u = new URL(location.href);
    u.search = '';
    u.hash = '';
    u.searchParams.set('room', code);
    return u.toString();
  }
  var shownRoom = '';
  var helpNote = false;                            // the console's help line carries a note (showNote)
  var lastTransport = '';
  function showRoom(st) {
    if (st.transport) { lastTransport = st.transport; }
    var key = [st.state, st.hosting, st.code, st.transport, st.errorText].join('|');
    if (key === shownRoom) { return; }
    shownRoom = key;
    var text = '', link = '';
    netStatusEl.className = '';
    netStatusEl.textContent = '';
    if (st.state === 'connecting') {
      text = st.hosting ? 'Opening a room...' : 'Joining room ' + st.code + '...';
    } else if (st.state === 'ready' && st.hosting) {
      netStatusEl.appendChild(document.createTextNode('Room '));
      var c = document.createElement('span');
      c.className = 'code';
      c.textContent = st.code;
      netStatusEl.appendChild(c);
      netStatusEl.appendChild(document.createTextNode(' is open. Give your opponent the code or this invite link:'));
      link = inviteLink(st.code);
    } else if (st.state === 'ready') {
      text = 'In room ' + st.code + '. The host is choosing a pilot and a robot.';
    } else if (st.state === 'failed') {
      text = st.errorText || 'The room failed.';
      netStatusEl.className = 'error';
    }
    if (text) { netStatusEl.textContent = text; }
    netEl.className = st.state === 'off' && !text ? 'idle' : '';
    netInviteEl.hidden = !link;
    netLinkEl.textContent = link;
    netLinkEl.href = link || '#';
    // the console's first cell: the room while there is one, else the keyboard hint
    if (!helpNote && running) { helpEl.hidden = netEl.className !== 'idle'; }
  }

  // ---- The ping ---------------------------------------------------------------------------------------------
  // The game reports the opponent's ping (src/controller/net_controller.c, the arena's number) every heartbeat, and
  // -1 when the connection ends. The console shows it at most twice a second, with five bars.
  var PING_BARS = [40, 70, 110, 170];     // at most this many ms for 5, 4, 3 and 2 bars; more: 1
  var pingLatest = -1, pingTimer = 0;
  window.omfPing = { ms: -1, shown: -1, reports: 0 };
  function pingBars(ms) {
    for (var i = 0; i < PING_BARS.length; i++) { if (ms <= PING_BARS[i]) { return 5 - i; } }
    return 1;
  }
  function showPing() {
    pingTimer = 0;
    var ms = pingLatest;
    window.omfPing.shown = ms;
    if (ms < 0) { pingEl.hidden = true; return; }
    var bars = pingBars(ms);
    var words = bars >= 4 ? 'good' : bars === 3 ? 'fair' : 'poor';
    pingMsEl.textContent = String(ms);
    pingBarEl.className = 'segments ' + words;
    var cells = pingBarEl.children;
    for (var i = 0; i < cells.length; i++) { cells[i].className = i < bars ? 'on' : ''; }
    pingBarEl.setAttribute('aria-valuenow', String(bars));
    pingBarEl.setAttribute('aria-valuetext', 'A ' + words + ' connection, ' + ms + ' ms');
    pingViaEl.textContent = lastTransport === 'relay-wt' ? 'Over WebTransport' :
      lastTransport === 'relay-ws' ? 'Over WebSocket' : '';
    pingEl.hidden = false;
  }
  function onPing(ms) {
    pingLatest = ms;
    window.omfPing.ms = ms;
    window.omfPing.reports++;
    if (ms < 0) { clearTimeout(pingTimer); showPing(); return; }
    if (!pingTimer) { pingTimer = setTimeout(showPing, pingEl.hidden ? 0 : 500); }
  }

  // Without the clipboard API (a page on plain http away from this machine) the link is selected for Ctrl+C.
  var copyTimer = 0;
  function selectLink() {
    var r = document.createRange();
    r.selectNodeContents(netLinkEl);
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
  netCopyBtn.addEventListener('click', function () {
    var link = netLinkEl.textContent;
    if (!link) { return; }
    var said = function (t) {
      netCopyBtn.textContent = t;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(function () { netCopyBtn.textContent = 'Copy invite link'; }, 2500);
    };
    if (!navigator.clipboard) { selectLink(); said('Selected: press Ctrl+C'); return; }
    navigator.clipboard.writeText(link).then(function () { said('Copied'); },
      function () { selectLink(); said('Selected: press Ctrl+C'); });
  });
  netLinkEl.addEventListener('click', function (e) { e.preventDefault(); });

  // The audio context must be made in the click (browsers start audio only from a user's action); SDL uses this one.
  function primeAudio() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { return; }
    try {
      var ctx = new AC();
      if (ctx.state === 'suspended') {
        ctx.resume().catch(function () {});
        // started without a click (a gamepad's button is no user action to the browser): the next key or click wakes it
        var wake = function () {
          ctx.resume().then(function () {
            ['pointerdown', 'keydown'].forEach(function (t) { window.removeEventListener(t, wake, true); });
          }, function () {});
        };
        ['pointerdown', 'keydown'].forEach(function (t) { window.addEventListener(t, wake, true); });
      }
      Module.SDL2 = Module.SDL2 || {};
      Module.SDL2.audioContext = ctx;
    } catch (e) { console.warn('could not create the audio context in the click:', e); }
  }

  // args: the start panel's Host (--listen) or Join (--connect room:CODE); none for Start or an invite link.
  function start(args) {
    if (running || ended || window.omfState !== 'ready') { return false; }
    if (Array.isArray(args)) { chosenArgs = args; }
    startBtn.hidden = true;
    onlineEl.hidden = true;
    overlay.hidden = true;
    noteEl.hidden = true;
    helpEl.hidden = false;
    stageEl.classList.add('running');
    consoleEl.hidden = false;
    fullscreenBtn.hidden = !stageEl.requestFullscreen;
    running = true;
    setState('running');
    canvas.focus();
    primeAudio();
    // A network game asked for (an invite link, a test's --listen or --connect): a tab hidden at once still gets it
    // under way (src/platform/web.c).
    var args = gameArgs();
    if (args.indexOf('--connect') >= 0 || args.indexOf('--listen') >= 0) { Module.omfNetPending = performance.now(); }
    try {
      game.callMain(args);
    } catch (e) {
      if (e === 'unwind') { return true; }                  // the main loop took over, as it should
      if (e && e.name === 'ExitStatus') { return true; }    // exit(), reported by onExit
      finish('The game could not start: ' + describe(e), true);
    }
    return true;
  }
  startBtn.addEventListener('click', function () { start(); });

  // ---- A gamepad on the start panel --------------------------------------------------------------------------
  // A pad's buttons make no key events (the browser gives them to the Gamepad API only), so with nothing but a pad, as
  // on a TV, nothing could press Start. While the panel is up, a pad with the standard mapping works it: A or Start
  // presses the focused button (Start if none), the D-pad moves between the panel's buttons. In the game, SDL has the pad.
  var padHeld = {};
  function padPress(b) {
    var list = Array.prototype.filter.call(overlay.querySelectorAll('button, input'), function (el) {
      return !el.disabled && el.offsetParent !== null;
    });
    var i = list.indexOf(document.activeElement);
    if (b === 0 || b === 9) {
      var el = i >= 0 ? list[i] : (startBtn.hidden ? list[0] : startBtn);
      if (!el) { return; }
      if (el.tagName === 'INPUT') { el.focus(); } else { el.click(); }
    } else if (list.length) {
      list[Math.max(0, Math.min(list.length - 1, (i < 0 ? 0 : i) + (b === 12 || b === 14 ? -1 : 1)))].focus();
    }
  }
  function padPanel() {
    var pads = navigator.getGamepads ? navigator.getGamepads() || [] : [];
    for (var i = 0; i < pads.length; i++) {
      var p = pads[i];
      if (!p || p.mapping !== 'standard') { continue; }
      for (var k = 0; k < PAD_PANEL_BUTTONS.length; k++) {
        var b = PAD_PANEL_BUTTONS[k], key = p.index + ':' + b, down = !!(p.buttons[b] && p.buttons[b].pressed);
        if (down && !padHeld[key] && !running && !overlay.hidden) { padPress(b); }
        padHeld[key] = down;
      }
    }
    if (running) { setTimeout(padPanel, 500); } else { requestAnimationFrame(padPanel); }
  }
  var PAD_PANEL_BUTTONS = [0, 9, 12, 13, 14, 15]; // A, Start, the D-pad
  requestAnimationFrame(padPanel);

  // Online from the start panel: host a room, or join one by its code (vnet's codes: 6 symbols, no I, O, 0 or 1).
  var CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
  hostBtn.addEventListener('click', function () { start(['--listen']); });
  joinForm.addEventListener('submit', function (e) {
    e.preventDefault();
    // a code read out in halves ("M48 MVR", "M48-MVR"), or a pasted invite link
    var v = joinCodeEl.value, fromLink = /[?&]room=([A-Za-z0-9]+)/.exec(v);
    var code = (fromLink ? fromLink[1] : v).replace(/[\s-]/g, '').toUpperCase();
    if (!CODE_RE.test(code)) {
      joinErrorEl.textContent = code ? 'A room code is 6 letters and digits, without I, O, 0 or 1. Check it with your opponent.' :
        'Enter the room code your opponent gave you.';
      joinErrorEl.hidden = false;
      joinCodeEl.setAttribute('aria-invalid', 'true');
      joinCodeEl.focus();
      return;
    }
    joinErrorEl.hidden = true;
    joinCodeEl.removeAttribute('aria-invalid');
    start(['--connect', 'room:' + code]);
  });

  // ---- Sheets over the picture: the keys, your files --------------------------------------------------------
  // One at a time. Closing one gives the keyboard back to the game.
  var sheets = { keys: keysBtn, files: filesBtn };
  function closeSheets(refocus) {
    Object.keys(sheets).forEach(function (id) {
      document.getElementById(id).hidden = true;
      sheets[id].setAttribute('aria-expanded', 'false');
    });
    revokeFiles();
    if (refocus && running) { canvas.focus(); }
  }
  function toggleSheet(id) {
    var el = document.getElementById(id), open = el.hidden;
    closeSheets(!open);
    if (!open) { return; }
    if (id === 'files') { listSavedFiles(); }
    el.hidden = false;
    sheets[id].setAttribute('aria-expanded', 'true');
    el.querySelector('h2').setAttribute('tabindex', '-1');
    el.querySelector('h2').focus();
  }
  keysBtn.addEventListener('click', function () { toggleSheet('keys'); });
  filesBtn.addEventListener('click', function () { toggleSheet('files'); });
  Array.prototype.forEach.call(document.querySelectorAll('.sheet .close'), function (b) {
    b.addEventListener('click', function () { closeSheets(true); });
  });
  Array.prototype.forEach.call(document.querySelectorAll('.sheet'), function (el) {
    el.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); closeSheets(true); } });
  });

  // Screenshots (F1: state/screenshot/*.png) and recordings (state/rec/*.rec), newest first, as downloads.
  var fileUrls = [];
  function revokeFiles() { fileUrls.forEach(function (u) { URL.revokeObjectURL(u); }); fileUrls = []; }
  function kb(n) { return n < 1024 ? n + ' bytes' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  function listSavedFiles() {
    revokeFiles();
    fileListEl.textContent = '';
    var found = [];
    [['screenshot', 'image/png'], ['rec', 'application/octet-stream']].forEach(function (d) {
      var dir = STATE_DIR + '/' + d[0];
      if (!FS || !exists(dir)) { return; }
      FS.readdir(dir).forEach(function (name) {
        if (name === '.' || name === '..') { return; }
        try {
          var st = FS.stat(dir + '/' + name);
          if (FS.isFile(st.mode)) { found.push({ path: dir + '/' + name, name: name, type: d[1], size: st.size, mtime: +st.mtime }); }
        } catch (e) { /* gone */ }
      });
    });
    found.sort(function (a, b) { return b.mtime - a.mtime; });
    found.forEach(function (f) {
      var li = document.createElement('li');
      var a = document.createElement('a');
      var url = URL.createObjectURL(new Blob([FS.readFile(f.path)], { type: f.type }));
      fileUrls.push(url);
      a.href = url;
      a.download = f.name;
      a.textContent = f.name;
      var meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = (f.type === 'image/png' ? 'Screenshot, ' : 'Recording, ') + kb(f.size) + ', ' +
        new Date(f.mtime).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      li.appendChild(a);
      li.appendChild(meta);
      fileListEl.appendChild(li);
    });
    noFilesEl.hidden = found.length > 0;
    window.omfFiles = found.map(function (f) { return f.path; });
    return window.omfFiles;
  }
  // A click on the picture gives the game the keyboard again (after a click on the page's buttons, say).
  canvas.addEventListener('mousedown', function () { if (running) { canvas.focus(); } });

  // ---- Keys the browser would use --------------------------------------------------------------------------
  // SDL takes keys only while the picture has the focus (SDL_EMSCRIPTEN_KEYBOARD_ELEMENT), and stops the default of the
  // keys it handles there: the arrows do not scroll, F1 to F10 and Tab stay the game's. F11 is the page's full screen,
  // below. F12 (developer tools) and Ctrl+R, Ctrl+L stay the browser's: SDL never sees them.
  function browserKey(e) {
    return e.code === 'F12' || ((e.ctrlKey || e.metaKey) && (e.code === 'KeyR' || e.code === 'KeyL'));
  }
  ['keydown', 'keyup', 'keypress'].forEach(function (type) {
    window.addEventListener(type, function (e) {
      if (!running || e.target !== canvas) { return; }
      if (e.code === 'F11' || ((e.code === 'Enter' || e.code === 'NumpadEnter') && e.altKey)) {
        e.stopImmediatePropagation(); e.preventDefault();
        if (type === 'keydown' && !e.repeat) { toggleFullscreen(); }
        return;
      }
      if (browserKey(e)) { e.stopImmediatePropagation(); }
    }, true);
  });

  // ---- Full screen ------------------------------------------------------------------------------------------
  // The stage (the picture) alone on the screen, by the button under it, F11 or Alt+Enter, which also leave it.
  // Escape is the game's (back, in every menu), and a browser leaves full screen on it before the page sees the key.
  // Where the browser has the Keyboard Lock API (Chrome, Edge, Opera), the page locks Escape while the stage is full
  // screen: a press goes to the game, and holding Escape leaves full screen (the browser says so when it starts).
  // Firefox and Safari have no such API: there Escape still leaves full screen.
  function lockEscape() {
    if (!navigator.keyboard || !navigator.keyboard.lock) { return; }
    navigator.keyboard.lock(['Escape']).then(function () { window.omfEscapeLocked = true; },
      function (e) { console.info('Escape stays the browser\'s in full screen: ' + describe(e)); });
  }
  function toggleFullscreen() {
    if (document.fullscreenElement) { document.exitFullscreen().catch(function () {}); return; }
    if (!stageEl.requestFullscreen) { return; }
    stageEl.requestFullscreen({ navigationUI: 'hide' }).then(function () { lockEscape(); canvas.focus(); },
      function (e) { console.warn('full screen refused:', describe(e)); });
  }
  fullscreenBtn.addEventListener('click', function () { toggleFullscreen(); canvas.focus(); });
  document.addEventListener('fullscreenchange', function () {
    fullscreenBtn.textContent = document.fullscreenElement ? 'Leave full screen' : 'Full screen';
    if (!document.fullscreenElement) {
      // the browser drops the lock as full screen ends; say so for the tests, and unlock in case one does not
      window.omfEscapeLocked = false;
      if (navigator.keyboard && navigator.keyboard.unlock) { navigator.keyboard.unlock(); }
    }
  });
  // SDL reads the canvas's CSS size again only on a window resize, which does not come when the stage alone changes
  // size (full screen in an already full-screen browser, a layout change): send one then.
  if (window.ResizeObserver) {
    var lastStage = '';
    new ResizeObserver(function () {
      var r = stageEl.getBoundingClientRect(), key = Math.round(r.width) + 'x' + Math.round(r.height);
      if (key !== lastStage) { lastStage = key; if (running) { window.dispatchEvent(new Event('resize')); } }
    }).observe(stageEl);
  }

  // ---- A hidden tab --------------------------------------------------------------------------------------
  // The game keeps a network game going while the tab is hidden (src/platform/web.c); nobody listens then, so the
  // sound is suspended until the page is shown again.
  document.addEventListener('visibilitychange', function () {
    var ctx = Module.SDL2 && Module.SDL2.audioContext;
    if (!running || !ctx) { return; }
    if (document.hidden) { ctx.suspend().catch(function () {}); } else { ctx.resume().catch(function () {}); }
  });

  // ---- Gamepads ---------------------------------------------------------------------------------------------
  // SDL reads gamepads through the browser's Gamepad API. A pad the browser maps to the "standard" layout works as an
  // SDL game controller; another one is a plain joystick, which the game's input settings can still bind.
  window.addEventListener('gamepadconnected', function (e) {
    var g = e.gamepad;
    console.info('gamepad ' + g.index + ': ' + g.id + (g.mapping === 'standard' ? ' (standard mapping)' : ' (no standard mapping: bind it in the game\'s input settings)'));
  });

  // ---- Test hooks -------------------------------------------------------------------------------------

  if (TEST) {
    // Failure proofs of the hidden-tab tests (src/platform/web.c): fewer or no wakes, no ticker worker, no gate.
    if (params.get('wakeevery') !== null) { Module.omfWakeEvery = +params.get('wakeevery') | 0; }
    if (params.get('ticker') === '0') { Module.omfNoTicker = true; }
    if (params.get('nogate') === '1') { Module.omfNoGate = true; }
    testInfoEl.hidden = false;
    testInfoEl.textContent = 'test mode: args=' + JSON.stringify(gameArgs()) + ' persist=' + PERSIST +
      (NET.relay ? ' relay=' + NET.relay : '') + (NET.relayWt ? ' relay_wt=' + NET.relayWt : '') + (NET.impair ? ' impair=' + NET.impair : '');
    window.omfTest = {
      get FS() { return FS; },
      // the state of SDL's audio context: 'running' once the click made it
      get audioState() { return Module.SDL2 && Module.SDL2.audioContext ? Module.SDL2.audioContext.state : 'none'; },
      start: start,
      readFile: function (name) { try { return FS.readFile(name); } catch (e) { return null; } },
      writeFile: function (name, bytes) { FS.writeFile(name, bytes); },
      listFiles: function (dir) { return FS.readdir(dir).filter(function (n) { return n !== '.' && n !== '..'; }); },
      syncNow: syncNow,
      net: NET,
      get hidden() { return Module.omfHidden ? Module.omfHidden.stat : null; },
      get room() { return Module.omfNet || null; },
      get ping() { return window.omfPing; },
      savedFiles: listSavedFiles
    };
  }

  // ---- Load the game ----------------------------------------------------------------------------------

  // Emscripten's loader reports a failed openomf.data or openomf.wasm download as an unhandled rejection (or an
  // error) and then waits for ever: while the page is still loading, either ends it with a message.
  function loadFailed(e) {
    if (window.omfState !== 'loading') { return; }
    console.warn('loading the game failed:', e);
    finish('The game files could not be loaded. Check your connection and reload the page.', true);
  }
  window.addEventListener('unhandledrejection', function (ev) { loadFailed(ev.reason); });
  window.addEventListener('error', function (ev) { loadFailed(ev.error || ev.message); });

  var script = document.createElement('script');
  script.src = 'openomf.js';
  script.onload = function () {
    showStatus('Starting...');
    createOpenOMF(Module).then(function (instance) {
      game = instance;
      return prepare();
    }).catch(function (e) { finish('Could not start: ' + describe(e), true); });
  };
  script.onerror = function () {
    console.warn('openomf.js did not load: is the page served with the build next to it?');
    finish('The game files could not be loaded. Check your connection and reload the page.', true);
  };
  document.head.appendChild(script);
})();
