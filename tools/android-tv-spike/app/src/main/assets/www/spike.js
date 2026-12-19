// SPDX-License-Identifier: MIT
// The spike pages' helpers: window.AndroidSpike (MainActivity's bridge) with a stand-in for a desktop browser, and a
// D-pad focus mover for a TV remote.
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
    saveReport: function (json) { return A ? call('saveReport', [json], '') : ''; },

    // Up and Down move the focus through the focusable things in `box` in document order; Left and Right do too,
    // except in a text field (the caret). Enter on a button is the browser's click already.
    focusNav: function (box) {
      document.addEventListener('keydown', function (e) {
        var keys = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 };
        if (!(e.key in keys)) { return; }
        var t = document.activeElement;
        if (t && t.tagName === 'INPUT' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { return; }
        var list = Array.prototype.filter.call(box.querySelectorAll('button, input'), function (el) {
          return !el.disabled && el.offsetParent !== null;
        });
        if (!list.length) { return; }
        var i = list.indexOf(t);
        var n = i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + keys[e.key]));
        list[n].focus();
        e.preventDefault();
      });
    }
  };
})();
