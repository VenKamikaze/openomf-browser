// SPDX-License-Identifier: MIT
//
// The game data for the browser build (doc/browser-port/PLAN.md, D8): the freeware One Must Fall 2097 files, as the
// pinned openomf-assets.zip of config.js (data.assets), downloaded from this site once, checked, kept in the browser's
// IndexedDB and unpacked in the browser. No page code here: page.js shows the progress and the messages and writes the
// files into the game's resource directory.
// Adapted from yquake2-browser web/data.js (SHA-256 with a plain JavaScript fallback, the error kinds, the progress
// download, reading a zip's central directory, inflating with DecompressionStream, CRC-32, the IndexedDB helpers).
//
//   OMFData.load(cfg, hooks, progress)   resolves { fromCache, kept, note, files: [{ name, bytes }] }: the archive from
//                                        the browser's copy, or downloaded (progress), checked (size, SHA-256), kept,
//                                        and its OMF2097/* files unpacked and checked (size, CRC-32)
//   OMFData.forget(hooks)                removes the kept archive
//   OMFData.sha256(bytes), OMFData.errors
//
// A failure is a DataError with `kind` (config, http, network, truncated, size, corrupt, nozip, nodata) and a message in
// plain words, which the page shows as it is. A browser that cannot keep the archive (no IndexedDB, no room) still
// plays: the result's `kept` is false and `note` says why.
//
// The cache is an IndexedDB database of its own, "openomf-data" (the game's settings and saves are IDBFS, elsewhere):
// store "archives", one record { sha256, size, bytes (ArrayBuffer), storedAt }. Only the archive config.js names is kept;
// an older one is removed once a new one is stored.
(function () {
  'use strict';

  var DB_NAME = 'openomf-data';
  // The files the game reads from the archive: OMF2097/NAME, NAME as the game spells it.
  var DATA_ENTRY = /^OMF2097\/([A-Z0-9_]{1,8}\.[A-Z0-9]{1,3})$/;
  // Files the game cannot start without: a sanity check that the archive is the game data at all.
  var REQUIRED = ['MAIN.BK', 'INTRO.BK', 'ENGLISH.DAT', 'SOUNDS.DAT', 'FIGHTR0.AF', 'ARENA0.BK'];

  function DataError(kind, message) {
    var e = new Error(message);
    e.name = 'DataError';
    e.kind = kind;
    return e;
  }
  function mb(n) { return n < 104858 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(n < 10485760 ? 2 : 1) + ' MB'; }
  function fmt(n) { return Number(n).toLocaleString('en-US'); }
  function describe(e) { return (e && (e.message || e.name)) ? (e.message || e.name) : String(e); }
  function noop() {}

  // ---- SHA-256 -----------------------------------------------------------------------------------------
  // crypto.subtle exists only in a secure context (https, localhost); over plain http from a LAN address there is none,
  // so there is a JavaScript version too.
  var K = new Int32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
  function compress(h, w, buf, off) {
    var i, a, b, c, d, e, f, g, hh, t1, t2, x, y;
    for (i = 0; i < 16; i++, off += 4) { w[i] = (buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]; }
    for (; i < 64; i++) {
      x = w[i - 15]; y = w[i - 2];
      w[i] = (w[i - 16] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + w[i - 7] +
              (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) | 0;
    }
    a = h[0]; b = h[1]; c = h[2]; d = h[3]; e = h[4]; f = h[5]; g = h[6]; hh = h[7];
    for (i = 0; i < 64; i++) {
      t1 = (hh + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
  }
  function sha256js(bytes) {
    var h = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    var w = new Int32Array(64);
    var n = bytes.length, full = n - (n % 64), i;
    for (i = 0; i < full; i += 64) { compress(h, w, bytes, i); }
    var tail = new Uint8Array(n - full + 9 <= 64 ? 64 : 128);
    tail.set(bytes.subarray(full));
    tail[n - full] = 0x80;
    var end = tail.length;
    var lo = (n << 3) >>> 0, hi = Math.floor(n / 536870912);       // the length in bits, 64 bits
    tail[end - 8] = (hi >>> 24) & 255; tail[end - 7] = (hi >>> 16) & 255; tail[end - 6] = (hi >>> 8) & 255; tail[end - 5] = hi & 255;
    tail[end - 4] = (lo >>> 24) & 255; tail[end - 3] = (lo >>> 16) & 255; tail[end - 2] = (lo >>> 8) & 255; tail[end - 1] = lo & 255;
    for (i = 0; i < end; i += 64) { compress(h, w, tail, i); }
    var out = '';
    for (i = 0; i < 8; i++) { out += ('00000000' + (h[i] >>> 0).toString(16)).slice(-8); }
    return out;
  }
  function toHex(buf) {
    var b = new Uint8Array(buf), s = '';
    for (var i = 0; i < b.length; i++) { s += (b[i] < 16 ? '0' : '') + b[i].toString(16); }
    return s;
  }
  // Resolves the SHA-256 as 64 lower case hex digits.
  function sha256(bytes, forceJs) {
    if (!forceJs && window.crypto && crypto.subtle && crypto.subtle.digest) {
      return crypto.subtle.digest('SHA-256', bytes).then(toHex);
    }
    return new Promise(function (resolve) { setTimeout(function () { resolve(sha256js(bytes)); }, 0); });
  }

  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) { c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); } t[n] = c >>> 0; }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) { c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8); }
    return (c ^ 0xffffffff) >>> 0;
  }

  // ---- Zip ---------------------------------------------------------------------------------------------
  // A zip's central directory is at its end, found from the end record.

  function u16(dv, o) { return dv.getUint16(o, true); }
  function u32(dv, o) { return dv.getUint32(o, true); }
  function ascii(bytes, at, len) { var s = ''; for (var i = 0; i < len; i++) { s += String.fromCharCode(bytes[at + i]); } return s; }

  // The entries of a zip held in bytes: [{ name, method, csize, usize, crc, offset }] (directories left out), or throws a
  // DataError 'nozip'.
  function zipEntries(bytes, what) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var size = bytes.length, e = -1;
    for (var i = size - 22; i >= Math.max(0, size - 65557); i--) { if (u32(dv, i) === 0x06054b50) { e = i; break; } }
    if (e < 0) { throw DataError('nozip', what + ' is not a zip archive (no end-of-archive record). It may be cut off.'); }
    var count = u16(dv, e + 10), cdLen = u32(dv, e + 12), cdAt = u32(dv, e + 16);
    if (count === 0xffff || cdAt === 0xffffffff) { throw DataError('nozip', what + ' is a zip64 archive, which this page cannot read.'); }
    var delta = e - cdLen - cdAt;
    if (delta < 0 || e - cdLen < 0) { throw DataError('nozip', what + ' is damaged: its directory does not lie inside the file. It may be cut off.'); }
    var at = e - cdLen, out = [];
    for (var n = 0; n < count; n++) {
      if (at + 46 > e || u32(dv, at) !== 0x02014b50) { throw DataError('nozip', what + ' is damaged: its directory is cut off.'); }
      var nameLen = u16(dv, at + 28), more = u16(dv, at + 30) + u16(dv, at + 32);
      var name = ascii(bytes, at + 46, nameLen).replace(/\\/g, '/');
      if (name.charAt(name.length - 1) !== '/') {
        out.push({ name: name, method: u16(dv, at + 10), crc: u32(dv, at + 16), csize: u32(dv, at + 20), usize: u32(dv, at + 24), offset: u32(dv, at + 42) + delta });
      }
      at += 46 + nameLen + more;
    }
    return out;
  }
  // limit: the most bytes the entry may unpack to (its size in the directory); a stream that goes past it is cut off, so a
  // small archive cannot make the page fill its memory
  function inflateRaw(data, limit) {
    if (typeof DecompressionStream !== 'function') {
      return Promise.reject(DataError('nozip', 'This browser cannot unpack zip files (no DecompressionStream). Use a current Chrome, Edge, Firefox or Safari.'));
    }
    var reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    var chunks = [], got = 0;
    return (function pump() {
      return reader.read().then(function (r) {
        if (r.done) { return; }
        chunks.push(r.value); got += r.value.length;
        if (limit !== undefined && got > limit) {
          reader.cancel().catch(noop);
          throw DataError('corrupt', 'A file in the archive unpacks to more than the ' + fmt(limit) + ' bytes it says it has, so the archive is damaged or not what it seems.');
        }
        return pump();
      });
    })().then(function () {
      var out = new Uint8Array(got), at = 0;
      chunks.forEach(function (c) { out.set(c, at); at += c.length; });
      return out;
    });
  }
  // The bytes of one entry, checked against the size and CRC-32 the directory gives.
  function extract(bytes, en, what) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var o = en.offset;
    if (o < 0 || o + 30 > bytes.length || u32(dv, o) !== 0x04034b50) { return Promise.reject(DataError('corrupt', what + ': ' + en.name + ' is damaged (its place in the archive is wrong).')); }
    var at = o + 30 + u16(dv, o + 26) + u16(dv, o + 28);
    if (at + en.csize > bytes.length) { return Promise.reject(DataError('truncated', what + ': ' + en.name + ' is cut off.')); }
    var raw = bytes.subarray(at, at + en.csize);
    var got = en.method === 0 ? Promise.resolve(raw) : en.method === 8 ? inflateRaw(raw, en.usize) :
      Promise.reject(DataError('nozip', what + ': ' + en.name + ' is packed in a way this page cannot read (method ' + en.method + ').'));
    return got.then(function (out) {
      if (out.length !== en.usize) { throw DataError('corrupt', what + ': ' + en.name + ' unpacked to ' + fmt(out.length) + ' bytes, not the ' + fmt(en.usize) + ' it should have.'); }
      if (crc32(out) !== en.crc) { throw DataError('corrupt', what + ': ' + en.name + ' is damaged (its checksum is wrong).'); }
      return out;
    }, function (e) {
      if (e && e.name === 'DataError') { throw e; }
      throw DataError('corrupt', what + ': ' + en.name + ' is damaged and cannot be unpacked (' + describe(e) + ').');
    });
  }

  // ---- The IndexedDB cache -----------------------------------------------------------------------------
  // Every failure here resolves to "not kept": the game is still played, from the download.

  var dbPromise = null;
  function openDb(hooks) {
    if (dbPromise) { return dbPromise; }
    dbPromise = new Promise(function (resolve, reject) {
      var req;
      try {
        if (hooks && hooks.idb === 'off') { throw new Error('IndexedDB is switched off (test)'); }
        if (!window.indexedDB) { throw new Error('IndexedDB is not available'); }
        req = window.indexedDB.open(DB_NAME, 1);
      } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () { req.result.createObjectStore('archives', { keyPath: 'sha256' }); };
      req.onsuccess = function () { var db = req.result; db.onversionchange = function () { db.close(); dbPromise = null; }; resolve(db); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB would not open')); };
      req.onblocked = function () { reject(new Error('the database is blocked by another tab')); };
    });
    dbPromise.catch(function () { dbPromise = null; });
    return dbPromise;
  }
  function tx(hooks, mode, fn) {
    return openDb(hooks).then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction('archives', mode), result;
        var req = fn(t.objectStore('archives'));
        if (req) { req.onsuccess = function () { result = req.result; }; }
        t.oncomplete = function () { resolve(result); };
        t.onerror = function () { reject(t.error || (req && req.error) || new Error('database error')); };
        t.onabort = function () { reject(t.error || new Error('database transaction aborted')); };
      });
    });
  }
  function isQuota(e) { return !!e && (e.name === 'QuotaExceededError' || /quota|storage.*full|no space/i.test(describe(e))); }

  // Keeps the archive and drops every other one. Resolves '' when kept, or a note in plain words when not.
  function keep(bytes, declared, hooks) {
    var buf = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
    var rec = { sha256: declared.sha256.toLowerCase(), size: bytes.length, bytes: buf, storedAt: Date.now() };
    return tx(hooks, 'readwrite', function (s) {
      s.put(rec);
      // the archives of older versions of the page
      var cur = s.openCursor();
      cur.onsuccess = function () {
        var c = cur.result;
        if (!c) { return; }
        if (c.key !== rec.sha256) { c.delete(); }
        c.continue();
      };
      return null;
    }).then(function () { return ''; }, function (e) {
      console.warn('the game data could not be kept in the browser:', e);
      return isQuota(e) ? 'The browser has no room to keep the game data, so it will be downloaded again next time.'
                        : 'The browser would not keep the game data (' + describe(e) + '), so it will be downloaded again next time.';
    });
  }
  function kept(declared, hooks) {
    return tx(hooks, 'readonly', function (s) { return s.get(declared.sha256.toLowerCase()); }).then(function (rec) {
      return rec && rec.size === declared.size ? new Uint8Array(rec.bytes) : null;
    }, function (e) { console.warn('the kept game data could not be read:', e); return null; });
  }
  function forget(hooks) { return tx(hooks, 'readwrite', function (s) { return s.clear(); }); }

  // ---- Download and checks -----------------------------------------------------------------------------

  // The body of a response, with progress.
  function readBody(resp, progress, what) {
    var total = +resp.headers.get('content-length') || 0;
    if (!resp.body || !resp.body.getReader) { return resp.arrayBuffer().then(function (b) { return new Uint8Array(b); }); }
    var reader = resp.body.getReader(), chunks = [], got = 0;
    function pump() {
      return reader.read().then(function (r) {
        if (r.done) { return; }
        chunks.push(r.value); got += r.value.length;
        progress({ phase: 'download', done: got, total: total, text: what + ': ' + mb(got) + (total ? ' of ' + mb(total) : '') });
        return pump();
      });
    }
    return pump().then(function () {
      if (total && got !== total) { throw DataError('truncated', what + ' stopped arriving: ' + fmt(got) + ' of ' + fmt(total) + ' bytes came. Check the connection and try again.'); }
      var out = new Uint8Array(got), at = 0;
      chunks.forEach(function (c) { out.set(c, at); at += c.length; });
      return out;
    });
  }
  function fetchBytes(url, progress, what) {
    return fetch(url, { cache: 'no-store' }).then(function (resp) {
      if (!resp.ok) { throw DataError('http', what + ' could not be downloaded: ' + url + ' answered ' + resp.status + (resp.statusText ? ' ' + resp.statusText : '') + '.'); }
      return readBody(resp, progress, what);
    }, function (e) {
      throw DataError('network', what + ' could not be downloaded (' + describe(e) + '). Check the connection and try again.');
    }).catch(function (e) {
      if (e && e.name === 'DataError') { throw e; }
      throw DataError('network', what + ' stopped arriving (' + describe(e) + '). Check the connection and try again.');
    });
  }

  // config.js must give both the size and the SHA-256, or nothing gets through.
  function declaredOk(d) { return !!d && d.size > 0 && typeof d.url === 'string' && d.url !== '' && /^[0-9a-f]{64}$/i.test(String(d.sha256 || '')); }

  // Checks bytes against config.js's { size, sha256 }: the size first (a short file is cut off), then the SHA-256.
  function check(bytes, declared, what) {
    if (bytes.length < declared.size) {
      return Promise.reject(DataError('truncated', what + ' is incomplete: only ' + fmt(bytes.length) + ' of the ' + fmt(declared.size) + ' bytes it should have. The download looks cut off.'));
    }
    if (bytes.length !== declared.size) {
      return Promise.reject(DataError('size', what + ' is not the file this page expects: it is ' + fmt(bytes.length) + ' bytes, and should be ' + fmt(declared.size) + '.'));
    }
    return sha256(bytes).then(function (hex) {
      if (hex !== String(declared.sha256).toLowerCase()) {
        throw DataError('corrupt', what + ' is damaged, or is not the file this page expects: its SHA-256 is ' + hex + ', not ' + String(declared.sha256).toLowerCase() + '.');
      }
    });
  }

  // The game's files in the archive, unpacked and checked.
  function unpack(bytes, what, progress) {
    var todo = [];
    zipEntries(bytes, what).forEach(function (en) {
      var m = DATA_ENTRY.exec(en.name);
      if (m) { todo.push({ en: en, name: m[1] }); }
    });
    var names = {};
    todo.forEach(function (t) { names[t.name] = true; });
    var missing = REQUIRED.filter(function (n) { return !names[n]; });
    if (missing.length) { return Promise.reject(DataError('nodata', what + ' does not hold the game\'s files (' + missing.join(', ') + ' missing).')); }
    var files = [];
    return todo.reduce(function (p, t, i) {
      return p.then(function () {
        progress({ phase: 'unpack', done: i, total: todo.length, text: 'Unpacking the game data: ' + t.name });
        return extract(bytes, t.en, what).then(function (out) { files.push({ name: t.name, bytes: out }); });
      });
    }, Promise.resolve()).then(function () { return files; });
  }

  // cfg: config.js's data.assets { url, size, sha256 }.
  function load(cfg, hooks, progress) {
    progress = progress || noop;
    var what = 'The game data';
    if (!declaredOk(cfg)) {
      return Promise.reject(DataError('config', what + ' cannot be used: this site\'s config.js does not give the address, the size and the SHA-256 of the file, so the page cannot check it. The site\'s owner needs to fix config.js.'));
    }
    return kept(cfg, hooks).then(function (bytes) {
      if (!bytes) { return null; }
      progress({ phase: 'check', text: 'Checking the game data...' });
      // a damaged copy in the browser is downloaded again
      return check(bytes, cfg, what).then(function () { return bytes; }, function (e) { console.warn('the kept game data is damaged:', describe(e)); return null; });
    }).then(function (bytes) {
      if (bytes) { return { bytes: bytes, fromCache: true, kept: true, note: '' }; }
      return fetchBytes(cfg.url, progress, what).then(function (got) {
        progress({ phase: 'check', text: 'Checking the game data...' });
        return check(got, cfg, what).then(function () { return keep(got, cfg, hooks); }).then(function (note) {
          return { bytes: got, fromCache: false, kept: !note, note: note };
        });
      });
    }).then(function (r) {
      return unpack(r.bytes, what, progress).then(function (files) {
        return { fromCache: r.fromCache, kept: r.kept, note: r.note, files: files };
      });
    });
  }

  window.OMFData = { load: load, forget: forget, sha256: sha256, errors: { DataError: DataError } };
})();
