/*
 * The browser build only: what passes between the game and the page around
 * it (web/page.js), and the passes of a hidden tab. See web.c. Elsewhere
 * these do nothing.
 */
#ifndef WEB_H
#define WEB_H

#include <stdbool.h>

#if defined(__EMSCRIPTEN__) && !defined(OMF_WASM_HEADLESS)

// Installs the hidden-tab driver (once, when the browser's main loop starts).
void web_init(void);

// vnet's wake (vnet_config.wake): a browser event queued a datagram or changed
// a relay transport. Schedules a hidden pass if the page is hidden.
void web_wake(void *user);

// The room's status as JSON, sent to the page when it changes
// (Module.omfNet, Module.omfNetStatus). The host's code also goes to
// Module.omfNetRoom once the room is ready.
void web_net_status(const char *json, const char *new_room_code);

// Whether a hidden pass should run now: a network game is under way, or the
// page asked for one that has not started yet (Module.omfNetPending).
bool web_net_game(bool room_active);

// The opponent's ping in ms as the arena shows it (half the ENet round trip),
// whenever the network controller measures it; -1 when the connection ends.
// Goes to Module.omfNetPing (the page's ping meter).
void web_net_ping(int ms);

// True during a hidden pass: run the ticks, draw nothing.
bool web_hidden_pass(void);
void web_set_hidden_pass(bool on);

#else

static inline void web_wake(void *user) {
    (void)user;
}
static inline void web_net_status(const char *json, const char *new_room_code) {
    (void)json;
    (void)new_room_code;
}
static inline bool web_hidden_pass(void) {
    return false;
}
static inline void web_net_ping(int ms) {
    (void)ms;
}

#endif

#endif // WEB_H
