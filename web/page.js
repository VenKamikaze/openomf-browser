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
//   window.omfTest   FS, audioState, start(), readFile, writeFile, listFiles, syncNow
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
    progressEl.hidden = true;
    startBtn.hidden = true;
    helpEl.hidden = true;
    fullscreenBtn.hidden = true;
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
    }],
    // the game's error message box (it would be an alert()): shown when the game stops
    omfMessage: function (text) {
      gameMessage = text;
      window.omfMessages = (window.omfMessages || []).concat([text]);
    },
    // exit(): the player quit (status 0, src/main.c), or the game could not start (main() returned 1)
    onExit: function (code) {
      window.omfExit = { code: code };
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

  function showProgress(p) {
    showStatus(p.text || '');
    if (p.phase === 'download' && p.total) {
      progressEl.hidden = false;
      progressEl.max = p.total;
      progressEl.value = p.done;
    } else if (p.phase === 'unpack' && p.total) {
      progressEl.hidden = false;
      progressEl.max = p.total;
      progressEl.value = p.done;
    } else {
      progressEl.hidden = true;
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
      window.omfData = { fromCache: data.fromCache, kept: data.kept, files: data.files.length };
      if (data.note) { notes.push(data.note); }
      progressEl.hidden = true;
      startSyncing();
      ready_();
    });
  }
  // A message for the player: on the start screen, or under the picture while the game runs.
  function showNote(text) {
    noteEl.textContent = text;
    noteEl.hidden = !text;
    if (running) { helpEl.textContent = text; helpEl.hidden = false; }
  }
  function ready_() {
    setState('ready');
    showStatus('Ready.');
    if (notes.length) { noteEl.textContent = notes.join('\n'); noteEl.hidden = false; }
    startBtn.hidden = false;
    startBtn.focus();
  }

  function gameArgs() {
    if (!TEST || !params.get('args')) { return []; }
    var a = params.get('args');
    try { var v = JSON.parse(a); if (Array.isArray(v)) { return v.map(String); } } catch (e) { /* plain words */ }
    return a.split(' ').filter(Boolean);
  }

  // The audio context must be made in the click (browsers start audio only from a user's action); SDL uses this one.
  function primeAudio() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { return; }
    try {
      var ctx = new AC();
      if (ctx.state === 'suspended') { ctx.resume().catch(function () {}); }
      Module.SDL2 = Module.SDL2 || {};
      Module.SDL2.audioContext = ctx;
    } catch (e) { console.warn('could not create the audio context in the click:', e); }
  }

  function start() {
    if (running || ended || window.omfState !== 'ready') { return false; }
    startBtn.hidden = true;
    overlay.hidden = true;
    noteEl.hidden = true;
    helpEl.hidden = false;
    stageEl.classList.add('running');
    fullscreenBtn.hidden = !stageEl.requestFullscreen;
    running = true;
    setState('running');
    canvas.focus();
    primeAudio();
    try {
      game.callMain(gameArgs());
    } catch (e) {
      if (e === 'unwind') { return true; }                  // the main loop took over, as it should
      if (e && e.name === 'ExitStatus') { return true; }    // exit(), reported by onExit
      finish('The game could not start: ' + describe(e), true);
    }
    return true;
  }
  startBtn.addEventListener('click', start);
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
    fullscreenBtn.textContent = document.fullscreenElement ? 'Leave full screen (F11)' : 'Full screen (F11)';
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

  // ---- Gamepads ---------------------------------------------------------------------------------------------
  // SDL reads gamepads through the browser's Gamepad API. A pad the browser maps to the "standard" layout works as an
  // SDL game controller; another one is a plain joystick, which the game's input settings can still bind.
  window.addEventListener('gamepadconnected', function (e) {
    var g = e.gamepad;
    console.info('gamepad ' + g.index + ': ' + g.id + (g.mapping === 'standard' ? ' (standard mapping)' : ' (no standard mapping: bind it in the game\'s input settings)'));
  });

  // ---- Test hooks -------------------------------------------------------------------------------------

  if (TEST) {
    testInfoEl.hidden = false;
    testInfoEl.textContent = 'test mode: args=' + JSON.stringify(gameArgs()) + ' persist=' + PERSIST;
    window.omfTest = {
      get FS() { return FS; },
      // the state of SDL's audio context: 'running' once the click made it
      get audioState() { return Module.SDL2 && Module.SDL2.audioContext ? Module.SDL2.audioContext.state : 'none'; },
      start: start,
      readFile: function (name) { try { return FS.readFile(name); } catch (e) { return null; } },
      writeFile: function (name, bytes) { FS.writeFile(name, bytes); },
      listFiles: function (dir) { return FS.readdir(dir).filter(function (n) { return n !== '.' && n !== '..'; }); },
      syncNow: syncNow
    };
  }

  // ---- Load the game ----------------------------------------------------------------------------------

  // Emscripten's loader reports a failed openomf.data or openomf.wasm download as an unhandled rejection (or an
  // error) and then waits for ever: while the page is still loading, either ends it with a message.
  function loadFailed(e) {
    if (window.omfState !== 'loading') { return; }
    finish('The game files could not be loaded (' + describe(e) + '). Check the connection and reload the page.', true);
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
  script.onerror = function () { finish('Could not load openomf.js. Is the page served with the build next to it?', true); };
  document.head.appendChild(script);
})();
