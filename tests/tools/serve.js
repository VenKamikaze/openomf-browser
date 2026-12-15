#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// A static file server for the browser build: serves build-web/site (the page, openomf.{js,wasm,data} and the game
// data, openomf-assets.zip). 127.0.0.1 only. Used by the browser tests and by scripts/serve-wasm.sh.
// Adapted from yquake2-browser tests/tools/serve.js.
//
//   node tests/tools/serve.js [--port N] [--root DIR]
//
// Every response is logged to the server's `requests` list ({ url, status }), which the tests read to see what the page
// downloaded.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Transform } = require('stream');

const repo = path.resolve(__dirname, '..', '..');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8', '.json': 'application/json', '.zip': 'application/zip',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png',
};

function makeHandler(root, requests, opts) {
  return (req, res) => {
    let url;
    try { url = decodeURIComponent(req.url.split('?')[0]); } catch (e) { url = null; }
    if (url === null || url.indexOf('\0') >= 0) { res.writeHead(400); res.end('bad url'); requests.push({ url: req.url, status: 400 }); return; }
    const rel = path.normalize(url === '/' ? '/index.html' : url);
    const file = path.join(root, rel);
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); res.end(); requests.push({ url, status: 403 }); return; }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); res.end('not found'); requests.push({ url, status: 404 }); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store' });
      const body = fs.createReadStream(file, opts.slow && opts.slow.test(url) ? { highWaterMark: 65536 } : {});
      if (opts.slow && opts.slow.test(url)) {
        // A slow download (opts.slow: the URLs it applies to), so that a test can see the page's progress: one 64 KB
        // piece every opts.slowMs (default 40) ms.
        body.pipe(new Transform({ transform(chunk, enc, done) { setTimeout(() => done(null, chunk), opts.slowMs || 40); } })).pipe(res);
      } else {
        body.pipe(res);
      }
      requests.push({ url, status: 200 });
    });
  };
}

// Resolves the listening server; server.requests lists what was served. opts.slow: a RegExp of URLs to send slowly.
function serve(root, port, opts) {
  const requests = [];
  const server = http.createServer(makeHandler(path.resolve(root), requests, opts || {}));
  server.requests = requests;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port || 0, '127.0.0.1', () => resolve(server));
  });
}
const SITE = path.join(repo, 'build-web', 'site');
module.exports = { serve, repo, SITE };

if (require.main === module) {
  let port = 8000, root = process.env.WASM_DIR ? path.resolve(process.env.WASM_DIR) : SITE;
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--port') port = +a[++i];
    else if (a[i] === '--root') root = path.resolve(a[++i]);
    else { console.error('unknown option ' + a[i]); process.exit(2); }
  }
  if (!fs.existsSync(path.join(root, 'openomf.wasm'))) { console.error(root + '/openomf.wasm not found: run scripts/build-wasm.sh'); process.exit(1); }
  serve(root, port).then((s) => {
    console.log(`serving ${root}\nopen http://127.0.0.1:${s.address().port}/`);
  }, (e) => { console.error(e.message); process.exit(1); });
}
