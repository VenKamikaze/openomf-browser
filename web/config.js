// SPDX-License-Identifier: MIT
//
// Settings of a deployed page. Adapted from yquake2-browser web/config.js.
//
// A person hosting the game edits this file in the folder that is served (not build-web/site/config.js, which a build
// overwrites whenever web/config.js has changed).
//
//   data.assets  The One Must Fall 2097 game data (freeware): openomf-assets.zip, served UNMODIFIED from this site, next
//                to the page (scripts/fetch-assets.sh puts it there, with the checks). The page downloads it once with
//                progress, checks its size and SHA-256, keeps it in the browser's IndexedDB and unpacks OMF2097/* for the
//                game, so a reload makes no request for it. url is relative to the page (a full URL only if that site
//                sends CORS headers). size and sha256 must be the pinned ones of scripts/fetch-assets.sh.
//
//   relay        The vnet relay for online play (doc/browser-port/PLAN.md, D9), as its WebSocket URL: wss://HOST/vnet
//                behind TLS (the game then also tries WebTransport at https://HOST/vnet first and falls back to the
//                WebSocket), or ws://HOST:PORT/vnet. The scheme in lower case, at most 255 characters. '' (the default):
//                no online play is offered (START SERVER and CONNECT in the game then say so).
//                When this names a relay, nothing in the page address can change it, not even with ?test=1 (relay=,
//                relay_wt= and relay_cert= are then ignored), and the game has no setting for it. A page whose
//                config.js names none takes relay= only with ?test=1 and only when served from this machine.
//                With a relay, START SERVER in the game's NETWORK PLAY menu makes a room: the panel under the picture
//                shows its code and an invite link (?room=CODE), which joins the room after the click to start.
//
//   testMode     false (the default, and what a public site must keep). With true, a link with ?test=1 turns on the
//                page's test hooks on any host, among them args=, which hands the visitor's game any command line. With
//                false, ?test=1 acts only on a page served from this machine (localhost, 127.x.x.x, ::1:
//                scripts/serve-wasm.sh and the tests); anywhere else it does nothing, and the console says so once.
//
//   layout       'page' (the default): the picture with the page around it, and a button for the browser's full screen.
//                'fill': the picture alone fills the window, as large as it goes at 4:3, from the start panel on: for a
//                window that is the whole screen already, such as an app on a TV that shows the page (an Android TV
//                WebView: tools/android-tv-spike), where no keyboard or mouse can press "Full screen". The online
//                console (room code, invite link, ping) then shows over the bottom of the picture while it has
//                something to say; the Keys and Your files sheets are not offered.
(function () {
  'use strict';

  window.OMF_CONFIG = {
    data: {
      assets: {
        url: 'openomf-assets.zip',
        size: 5984420,
        sha256: 'de472c786adf9e618bf4b71a5f2cb85bb0b090f27da2b3008f305453a8dea67d'
      }
    },
    relay: '',
    layout: 'page',
    testMode: false
  };
})();
