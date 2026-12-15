/*
 * Rooms on a vnet relay: see net_vnet.h. The status API follows the vnet
 * drivers of the Yamagi Quake II and Doom Legacy browser ports
 * (yquake2-browser src/backends/generic/net_vnet.c); the code is this
 * game's own.
 */
#include "game/utils/net_vnet.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "game/utils/settings.h"
#include "utils/log.h"

// vnet's room codes: 6 symbols of this alphabet (no I, O, 0, 1).
static const char room_alphabet[] = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

bool net_room_parse_code(const char *s, char *out) {
    if(s == NULL) {
        return false;
    }
    if((s[0] == 'r' || s[0] == 'R') && (s[1] == 'o' || s[1] == 'O') && (s[2] == 'o' || s[2] == 'O') &&
       (s[3] == 'm' || s[3] == 'M') && s[4] == ':') {
        s += 5;
    }
    if(strlen(s) != NET_ROOM_CODE_LEN) {
        return false;
    }
    for(int i = 0; i < NET_ROOM_CODE_LEN; i++) {
        char c = s[i];
        if(c >= 'a' && c <= 'z') {
            c = (char)(c - 'a' + 'A');
        }
        if(c == '\0' || strchr(room_alphabet, c) == NULL) {
            return false;
        }
        out[i] = c;
    }
    out[NET_ROOM_CODE_LEN] = '\0';
    return true;
}

static bool empty(const char *s) {
    return s == NULL || s[0] == '\0';
}

// --relay: used instead of net_relay_udp, and never written to the settings
// (they are saved during the run too).
static char relay_udp_override[256];

void net_room_set_relay_override(const char *host_port) {
    snprintf(relay_udp_override, sizeof(relay_udp_override), "%s", host_port ? host_port : "");
}

#ifndef __EMSCRIPTEN__
static const char *relay_udp(void) {
    return relay_udp_override[0] ? relay_udp_override : settings_get()->net.net_relay_udp;
}
#endif

#ifdef __EMSCRIPTEN__
// The page's relay (web/page.js, from config.js), in the environment: the
// game has no setting for it, so neither a saved file nor a command line can
// point a player at another relay.
static const char *page_relay(const char *name) {
    const char *v = getenv(name);
    return empty(v) ? NULL : v;
}
#endif

bool net_room_relay_configured(void) {
#ifdef __EMSCRIPTEN__
    return page_relay("OMF_NET_RELAY") || page_relay("OMF_NET_RELAY_WT");
#else
    return !empty(relay_udp());
#endif
}

#ifndef USE_VNET

bool net_room_supported(void) {
    return false;
}

bool net_room_active(void) {
    return false;
}

bool net_room_open(const char *code) {
    (void)code;
    return false;
}

ENetHost *net_room_enet_host_create(const ENetAddress *address, size_t peers, size_t channels) {
    (void)address;
    (void)peers;
    (void)channels;
    return NULL;
}

void net_room_host_address(ENetAddress *out) {
    out->host = ENET_HOST_ANY;
    out->port = NET_ROOM_PORT;
}

net_room_state net_room_get_status(net_room_status *out) {
    if(out) {
        memset(out, 0, sizeof(*out));
        out->relay_rtt_ms = -1;
        out->transport = "";
        snprintf(out->error_text, sizeof(out->error_text), "This build has no rooms (it was built without vnet).");
    }
    return NET_ROOM_OFF;
}

void net_room_release(void) {
}

void net_room_tick(void) {
}

void net_room_shutdown(void) {
}

void net_set_mtu(ENetHost *host) {
    (void)host;
}

#else // USE_VNET

#include <enet_vnet.h>
#include <vnet.h>

#include "platform/web.h"

// Released rooms still used by an ENet host (a match under way).
#define MAX_RELEASED 4

static vnet *room; // the current room's context
static net_room_status status;
static vnet *released[MAX_RELEASED];

bool net_room_supported(void) {
    return true;
}

bool net_room_active(void) {
    for(int i = 0; i < MAX_RELEASED; i++) {
        if(released[i]) {
            return true;
        }
    }
    return room != NULL;
}

// Tells the page (web/page.js) about the room when its status changed:
// JSON for Module.omfNet, and the code once a hosted room is ready.
static void publish(void) {
#ifdef __EMSCRIPTEN__
    static const char *names[] = {"off", "connecting", "ready", "failed"};
    static char last[512];
    char json[512], err[sizeof(status.error_text)];
    size_t n = 0;
    // Our own sentences, but keep the JSON valid whatever they hold.
    for(const char *p = status.error_text; *p && n + 1 < sizeof(err); p++) {
        err[n++] = (*p == '"' || *p == '\\' || (unsigned char)*p < ' ') ? ' ' : *p;
    }
    err[n] = '\0';
    snprintf(json, sizeof(json),
             "{\"state\":\"%s\",\"hosting\":%s,\"code\":\"%s\",\"transport\":\"%s\",\"rttMs\":%d,"
             "\"maxMembers\":%d,\"error\":%d,\"errorText\":\"%s\"}",
             names[status.state], status.hosting ? "true" : "false", status.code, status.transport, status.relay_rtt_ms,
             status.max_members, status.error, err);
    if(strcmp(json, last) != 0) {
        bool announce = status.hosting && status.state == NET_ROOM_READY && strstr(last, "\"ready\"") == NULL;
        snprintf(last, sizeof(last), "%s", json);
        web_net_status(json, announce ? status.code : NULL);
    }
#endif
}

void net_set_mtu(ENetHost *host) {
    if(host) {
        host->mtu = ENET_VNET_MTU;
    }
}

static void enet_vnet_report(const char *msg) {
    log_warn("enet-vnet: %s", msg);
}

static void vnet_log(void *user, int level, const char *msg) {
    (void)user;
    if(level <= VNET_LOG_WARN) {
        log_warn("vnet: %s", msg);
    } else if(level == VNET_LOG_INFO) {
        log_info("vnet: %s", msg);
    } else {
        log_debug("vnet: %s", msg);
    }
}

static void destroy_ctx(vnet *v) {
    enet_vnet_forget(v);
    vnet_destroy(v);
}

static void reset_status(void) {
    memset(&status, 0, sizeof(status));
    status.relay_rtt_ms = -1;
    status.transport = "";
}

static void fail(int err, const char *text) {
    status.state = NET_ROOM_FAILED;
    status.error = err;
    snprintf(status.error_text, sizeof(status.error_text), "%s", text);
    log_warn("room: %s", text);
    publish();
}

// The failure of a room as a sentence for the player.
static void describe(int err, bool was_ready, char *out, size_t len) {
#ifdef __EMSCRIPTEN__
    // A player can't fix the relay: tell them what they can do.
    const char *hint = "Check your connection and try again in a minute.";
#else
    const char *hint = "Is net_relay_udp right, and is the relay running?";
#endif
    switch(err) {
        case VNET_ENOROOM:
            snprintf(out, len, "No room has that code. Check the code.");
            break;
        case VNET_EROOMFULL:
            snprintf(out, len, "That room is full.");
            break;
        case VNET_ELIMIT:
            snprintf(out, len, "The relay is busy (too many rooms or players). Try again later.");
            break;
        case VNET_ETIMEDOUT:
        case VNET_ECLOSED:
            if(was_ready || err == VNET_ECLOSED) {
                snprintf(out, len, "Lost connection to the relay.");
            } else {
                snprintf(out, len, "The relay did not answer. %s", hint);
            }
            break;
        case VNET_ECONNREFUSED:
            snprintf(out, len, "Can't reach the relay. %s", hint);
            break;
        default:
            snprintf(out, len, "The room failed: %s.", vnet_strerror(err));
            break;
    }
}

// Moves the current room to the released list (destroyed once unused).
static void release_current(void) {
    if(room == NULL) {
        return;
    }
    enet_vnet_use(NULL);
    if(enet_vnet_sockets_on(room) == 0) {
        destroy_ctx(room);
        room = NULL;
        return;
    }
    for(int i = 0; i < MAX_RELEASED; i++) {
        if(released[i] == NULL) {
            released[i] = room;
            room = NULL;
            return;
        }
    }
    // No space: the oldest goes now (its host then times out).
    destroy_ctx(released[0]);
    memmove(&released[0], &released[1], sizeof(released[0]) * (MAX_RELEASED - 1));
    released[MAX_RELEASED - 1] = room;
    room = NULL;
}

bool net_room_open(const char *code) {
    vnet_config cfg;
    int err = VNET_OK;
    release_current();
    reset_status();
    status.hosting = (code == NULL);
    if(code) {
        snprintf(status.code, sizeof(status.code), "%s", code);
    }
    enet_vnet_set_log(enet_vnet_report);

    if(!net_room_relay_configured()) {
#ifdef __EMSCRIPTEN__
        fail(VNET_EINVAL, "This page has no relay configured, so it has no rooms.");
#else
        fail(VNET_EINVAL, "No relay is configured: set net_relay_udp to the relay's host:port, or use --relay.");
#endif
        return false;
    }

    vnet_config_init(&cfg);
    cfg.room = code;
    cfg.log = vnet_log;
    cfg.max_sockets = 4;
#ifdef __EMSCRIPTEN__
    // WebTransport first (relay_wt, or derived from a wss:// relay), else the
    // WebSocket. The wake lets a hidden tab run the game from the relay's
    // events (platform/web.c).
    cfg.backend = VNET_BACKEND_RELAY_AUTO;
    cfg.relay = page_relay("OMF_NET_RELAY");
    cfg.relay_wt = page_relay("OMF_NET_RELAY_WT");
    cfg.relay_cert_sha256 = page_relay("OMF_NET_RELAY_CERTHASH");
    cfg.wake = web_wake;
#else
    // A host name is looked up inside vnet_create (it blocks like the
    // game's other lookups, enet_address_set_host).
    cfg.backend = VNET_BACKEND_RELAY_UDP;
    cfg.relay = relay_udp();
#endif
    room = vnet_create(&cfg, &err);
    if(room == NULL) {
        char text[200];
        snprintf(text, sizeof(text), "The relay settings were refused (%s).", vnet_strerror(err));
        fail(err, text);
        return false;
    }
    status.state = NET_ROOM_CONNECTING;
    publish();
    if(code) {
        log_info("room: joining %s", code);
    } else {
        log_info("room: creating a room");
    }
    return true;
}

ENetHost *net_room_enet_host_create(const ENetAddress *address, size_t peers, size_t channels) {
    ENetHost *host;
    if(room == NULL) {
        return NULL;
    }
    enet_vnet_use(room);
    host = enet_host_create(address, peers, channels, 0, 0);
    enet_vnet_use(NULL);
    net_set_mtu(host);
    return host;
}

void net_room_host_address(ENetAddress *out) {
    enet_address_set_host_ip(out, "10.0.0.1");
    out->port = NET_ROOM_PORT;
}

net_room_state net_room_get_status(net_room_status *out) {
    if(out) {
        *out = status;
    }
    return status.state;
}

void net_room_release(void) {
    release_current();
    if(status.state != NET_ROOM_FAILED) {
        reset_status();
    }
    publish();
}

void net_room_tick(void) {
    for(int i = 0; i < MAX_RELEASED; i++) {
        if(released[i] && enet_vnet_sockets_on(released[i]) == 0) {
            destroy_ctx(released[i]);
            released[i] = NULL;
        }
    }
    if(room == NULL) {
        return;
    }

    vnet_status_info info;
    vnet_poll(room);
    int state = vnet_status(room, &info);
    status.transport = info.transport ? info.transport : "";
    status.relay_rtt_ms = info.relay_rtt_ms;
    if(state == VNET_STATUS_READY && status.state == NET_ROOM_CONNECTING) {
        status.state = NET_ROOM_READY;
        snprintf(status.code, sizeof(status.code), "%s", info.room);
        status.max_members = info.max_members;
        if(status.hosting) {
            // The tests and a dedicated host read the code from the log.
            log_info("Room code: %s", status.code);
        } else {
            log_info("room: in room %s", status.code);
        }
    } else if(state == VNET_STATUS_FAILED && status.state != NET_ROOM_FAILED) {
        char text[200];
        describe(info.error, status.state == NET_ROOM_READY, text, sizeof(text));
        fail(info.error, text);
    }
    publish();
}

void net_room_shutdown(void) {
    if(room) {
        destroy_ctx(room);
        room = NULL;
    }
    for(int i = 0; i < MAX_RELEASED; i++) {
        if(released[i]) {
            destroy_ctx(released[i]);
            released[i] = NULL;
        }
    }
    reset_status();
    enet_vnet_set_log(NULL);
}

#endif // USE_VNET
