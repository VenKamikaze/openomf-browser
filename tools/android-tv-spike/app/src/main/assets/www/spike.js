// SPDX-License-Identifier: MIT
// The spike pages' helpers: window.AndroidSpike (MainActivity's bridge) with a stand-in for a desktop browser, and
// moving the focus with a TV remote or a gamepad.
//
// On Android, MainActivity moves the focus: it calls window.spikeNav('up' | 'down' | 'left' | 'right' | 'select') for
// the remote's D-pad and centre, a pad's D-pad, left stick and A, so the pages do not depend on what the WebView makes
// of those keys. The DOM's own arrow keys then move nothing (they would move twice). In a desktop browser the arrows
// and Enter do it.
(function () {
  'use strict';
  var A = window.AndroidSpike;
  var mem = {};
  function call(name, args, dflt) {
    if (!A || typeof A[name] !== 'function') { return dflt; }
    try { return A[name].apply(A, args || []); } catch (e) { console.warn('AndroidSpike.' + name, e); return dflt; }
  }
  window.Spike = {
    android: !!A,
    info: function () { try { return JSON.parse(call('info', [], '{}')); } catch (e) { return {}; } },
    pref: function (k) { return A ? call('getPref', [k], '') : (mem[k] || ''); },
    setPref: function (k, v) { if (A) { call('setPref', [k, v]); } else { mem[k] = v; } },
    remap: function () { return A ? call('getRemap', [], 'native') : (mem.remap || 'native'); },
    setRemap: function (m) { if (A) { call('setRemap', [m]); } else { mem.remap = m; } },
    open: function (url) { if (A) { call('openUrl', [url]); } else { location.href = url; } },
    exit: function () { if (A) { call('exit'); } else { window.close(); } },
    saveReport: function (json, quietly) { return A ? call(quietly ? 'saveReportQuietly' : 'saveReport', [json], '') : ''; },
    onNav: null, // the page's mover: function (dir)

    // Up and Down move the focus through the focusable things in `box` in document order; Left and Right do too,
    // except in a text field (the caret). Enter on a button is the browser's click already.
    focusNav: function (box) {
      // rows: each child of `box` with something focusable in it (a .row holds a text field and its button);
      // Up and Down go from row to row, Left and Right within one
      function rows() {
        return Array.prototype.map.call(box.children, function (c) {
          var els = c.matches('button, input') ? [c] : Array.prototype.slice.call(c.querySelectorAll('button, input'));
          return els.filter(function (el) { return !el.disabled && el.offsetParent !== null; });
        }).filter(function (r) { return r.length; });
      }
      function move(dir) {
        var rs = rows(), t = document.activeElement, r = -1, c = -1;
        if (!rs.length) { return; }
        rs.forEach(function (row, i) { var j = row.indexOf(t); if (j >= 0) { r = i; c = j; } });
        if (r < 0) { rs[0][0].focus(); return; }
        if (dir === 'up' || dir === 'down') {
          rs[Math.max(0, Math.min(rs.length - 1, r + (dir === 'up' ? -1 : 1)))][0].focus();
        } else {
          rs[r][Math.max(0, Math.min(rs[r].length - 1, c + (dir === 'left' ? -1 : 1)))].focus();
        }
      }
      window.Spike.onNav = move;
      document.addEventListener('keydown', function (e) {
        if (!/^Arrow(Up|Down|Left|Right)$/.test(e.key)) { return; }
        var t = document.activeElement;
        if (t && t.tagName === 'INPUT' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { return; }
        e.preventDefault();
        if (!A) { move(e.key.slice(5).toLowerCase()); }
      });
    }
  };

  // "select" clicks the focused element, unless the WebView's own Enter or click did it already: MainActivity calls
  // this before the WebView gets the key, so wait a moment and look.
  var lastSelect = -1e9;
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { lastSelect = performance.now(); }
  }, true);
  document.addEventListener('click', function () { lastSelect = performance.now(); }, true);
  window.spikeNav = function (dir) {
    if (dir !== 'select') { if (window.Spike.onNav) { window.Spike.onNav(dir); } return; }
    var asked = performance.now();
    setTimeout(function () {
      if (lastSelect > asked - 300) { return; }
      var el = document.activeElement;
      if (el && el !== document.body) { el.click(); }
    }, 200);
  };
})();
