/*
 * The browser build only: what passes between the game and the page around
 * it (web/page.js). Adapted from yquake2-browser
 * src/backends/emscripten/web.c (the hidden-tab driver: the wake through a
 * MessageChannel, the ticker worker, the timer, the counters), which follows
 * the Doom Legacy browser port.
 *
 * Hidden tabs (doc/browser-port/PLAN.md, D5). A tab in the background gets no
 * animation frames, so the browser's main loop (engine.c) stops, and its
 * timers run about once a second. A fight is two equal peers: when one side
 * stops, the other predicts its inputs, and after a few seconds ENet's
 * timeouts end the match. So while the page is hidden and a network game is
 * under way (a room being entered or in use, or one still carrying an ENet
 * host: net_room_active), the page runs passes of the game loop itself,
 * engine_web_hidden_pass(), from
 *
 *   - vnet's wake (vnet_config.wake = web_wake): the browser event that
 *     queued a datagram, or changed the relay transport's state, posts a
 *     message through a MessageChannel (not throttled; coalesced: one message
 *     waits at a time), and the message runs a pass. The opponent sends every
 *     tick, so a match has plenty of wakes;
 *   - a ticker: a small worker posts a message every WEB_TICK_MS (a dedicated
 *     worker's timers are not throttled with the page's), so the game and
 *     vnet's own deadlines go on when nothing arrives (a host waiting for its
 *     opponent, a room whose players are both hidden). The worker is the
 *     page's own file (Module.omfTickerUrl, web/ticker.js), else the same
 *     code from a blob: URL; each is tried at most once per page;
 *   - a timer of 250 ms (which the browser stretches) as the last resort.
 *
 * A hidden pass is an ordinary engine frame (events, the static and dynamic
 * ticks, the network), but nothing is drawn (web_hidden_pass()). A
 * single-player game, or a hidden page with no network game, gets no
 * passes: it pauses as before. The page suspends the sound while it is
 * hidden (web/page.js).
 *
 * A network game the page asked for before it is under way (an invite link:
 * Module.omfNetPending, the time of the click) also gets hidden passes, for
 * up to WEB_PENDING_MS or until a room is being entered: a player who clicks
 * and switches to another tab at once must still reach the room, though the
 * game's first frame (an animation frame) never comes while hidden.
 *
 * Module.omfHidden.stat counts what happened, for the tests.
 */
#include "platform/web.h"

#if defined(__EMSCRIPTEN__) && !defined(OMF_WASM_HEADLESS)

#include <emscripten.h>

// The ticker's period: the game's static ticks are 10 ms and its dynamic
// ones about 10 ms at normal speed; 20 ms keeps a hidden side close enough
// to its opponent that the rollback netcode never stalls.
#define WEB_TICK_MS 20

// A requested network game gets hidden passes this long at most before a
// room is being entered (Module.omfNetPending).
#define WEB_PENDING_MS 30000

static bool hidden_pass;

EM_JS_DEPS(web_deps, "$UTF8ToString")

// clang-format off
// The page's hidden-tab driver (see the top of this file).
EM_JS(void, web_install, (int tick_ms), {
    if (Module.omfHidden) {
        return;
    }
    var s = Module.omfHidden = {
        stat: {
                wakes: 0,
                wakesLet: 0,
                passes: 0,
                byWake: 0,
                byTick: 0,
                byTimer: 0,
                idle: 0,
                maxGapMs: 0,
                ticker: "",
                tickerTries: 0,
                tickerFailures: []
        },
        posted: false,
        timer: 0,
        worker: null,
        url: "",
        last: 0,
        stopped: false,
        sources: [],
        source: 0
    };
    var chan = new MessageChannel();
    // The ticker's code: the same as web/ticker.js (the period comes in the first message).
    var TICKER = "var t = 0; onmessage = function (e) { clearInterval(t); " +
                 "t = setInterval(function () { postMessage(0); }, +e.data || 20); };";

    if (typeof Module.omfTickerUrl === "string" && Module.omfTickerUrl) {
        s.sources.push(Module.omfTickerUrl);
    }
    s.sources.push("blob");

    function stopTicker() {
        if (s.worker) {
            s.worker.terminate();
            s.worker = null;
        }
        if (s.url) {
            URL.revokeObjectURL(s.url);
            s.url = "";
        }
    }
    // The ticker from this source failed: never again (the next pass tries the next source, if any).
    function tickerFailed(src, why) {
        s.stat.tickerFailures.push(src + ": " + why);
        s.stat.ticker = "none: " + why;
        if (s.sources[s.source] === src) {
            s.source++;
        }
        stopTicker();
    }
    function startTicker() {
        if (s.worker || s.stopped || Module.omfNoTicker || s.source >= s.sources.length) {
            return;
        }
        var src = s.sources[s.source], w;
        s.stat.tickerTries++;
        try {
            if (src === "blob") {
                s.url = URL.createObjectURL(new Blob([TICKER], {
                    type:
                        "text/javascript"
                }));
            }
            w = new Worker(src === "blob" ? s.url : src);
        } catch (e) {
            tickerFailed(src, e && e.message ? e.message : String(e));
            return;
        }
        s.worker = w;
        w.onmessage = function () {
            if (s.worker === w) {
                pass("byTick");
            }
        };
        // a refused or missing script (also after construction)
        w.onerror = function(e) {
            if (e && e.preventDefault) {
                e.preventDefault();
            }
            if (s.worker === w) {
                tickerFailed(src, (e && e.message) || "the worker failed");
            }
        };
        w.postMessage(tick_ms);
        s.stat.ticker = "worker (" + (src === "blob" ? "blob" : "file") + ")";
    }
    // One pass, if the page is hidden: the game decides whether a network game is under way (1: it ran a pass).
    function pass(why) {
        if (s.stopped || !document.hidden) {
            return;
        }
        var t0 = performance.now(), r = 0;
        try {
            r = Module._engine_web_hidden_pass();
        } catch (e) {
            if (e === "unwind") {
                r = 1;
            } else {
                s.stop();
                if (e && e.name === "ExitStatus") {
                    return; // the game ended: Module.onExit says the rest
                }
                // A crash inside a pass: the page's crash path says so (its error handler only
                // reports failures while loading).
                if (typeof Module.onAbort === "function") {
                    Module.onAbort(e);
                    return;
                }
                throw e;
            }
        }
        if (r) {
            s.stat.passes++;
            s.stat[why]++;
            if (s.last && t0 - s.last > s.stat.maxGapMs) {
                s.stat.maxGapMs = t0 - s.last;
            }
            s.last = t0;
            startTicker();
        } else {
            s.stat.idle++;
            stopTicker();
        }
    }
    function timer() {
        s.timer = 0;
        pass("byTimer");
        if (document.hidden && !s.stopped) {
            s.timer = setTimeout(timer, 250);
        }
    }
    function onvis() {
        if (document.hidden) {
            if (!s.timer && !s.stopped) {
                s.timer = setTimeout(timer, 250);
            }
            pass("byTimer");
        } else {
            stopTicker();
            clearTimeout(s.timer);
            s.timer = 0;
            s.last = 0;
        }
    }
    chan.port1.onmessage = function () {
        s.posted = false;
        pass("byWake");
    };
    // vnet's wake: called from a browser event, must not call vnet
    s.wake = function () {
        s.stat.wakes++;
        var every = Module.omfWakeEvery; // test knob: only every Nth wake, 0: none
        if (typeof every === "number" && (every <= 0 || (s.stat.wakes % every) !== 0)) {
            return;
        }
        s.stat.wakesLet++;
        if (!s.posted && !s.stopped && document.hidden) {
            s.posted = true;
            chan.port2.postMessage(0);
        }
    };
    s.stop = function () {
        s.stopped = true;
        stopTicker();
        clearTimeout(s.timer);
        s.timer = 0;
        document.removeEventListener("visibilitychange", onvis);
    };
    document.addEventListener("visibilitychange", onvis);
    if (document.hidden) {
        // Hidden already (a click, then another tab at once): no animation frame will run the game.
        // This runs inside main(), so the first pass comes from a message, after it.
        s.timer = setTimeout(timer, 250);
        s.posted = true;
        chan.port2.postMessage(0);
    }
})

EM_JS(void, web_wake_js, (void), {
    if (Module.omfHidden) {
        Module.omfHidden.wake();
    }
})

// 1 while Module.omfNetPending is set and not older than ms.
EM_JS(int, web_net_pending, (int ms), {
    var t = Module.omfNetPending;
    if (!t) {
        return 0;
    }
    if (performance.now() - t > ms) {
        Module.omfNetPending = 0;
        return 0;
    }
    return 1;
})

EM_JS(void, web_net_pending_done, (void), { Module.omfNetPending = 0; })

// A failure proof of the tests (page.js nogate=1): hidden passes without a network game too.
EM_JS(int, web_no_gate, (void), { return Module.omfNoGate ? 1 : 0; })

EM_JS(void, web_net_status_js, (const char *json, const char *code), {
    var text = UTF8ToString(json), st;
    try {
        st = JSON.parse(text);
    } catch (e) {
        console.warn("bad network status from the game:", text);
        return;
    }
    Module.omfNet = st;
    if (typeof Module.omfNetStatus === "function") {
        Module.omfNetStatus(st);
    }
    if (code && typeof Module.omfNetRoom === "function") {
        Module.omfNetRoom(UTF8ToString(code));
    }
})

EM_JS(void, web_net_ping, (int ms), {
    if (typeof Module.omfNetPing === "function") {
        Module.omfNetPing(ms);
    }
})

// clang-format on

void web_init(void) {
    web_install(WEB_TICK_MS);
}

void web_wake(void *user) {
    (void)user;
    web_wake_js();
}

void web_net_status(const char *json, const char *new_room_code) {
    web_net_status_js(json, new_room_code ? new_room_code : 0);
}

bool web_net_game(bool room_active) {
    if(room_active) {
        web_net_pending_done();
        return true;
    }
    return web_net_pending(WEB_PENDING_MS) || web_no_gate();
}

bool web_hidden_pass(void) {
    return hidden_pass;
}

void web_set_hidden_pass(bool on) {
    hidden_pass = on;
}

#endif
