/*
 * Rooms on a vnet relay: see net_vnet.h. The status API follows the vnet
 * drivers of the Yamagi Quake II and Doom Legacy browser ports
 * (yquake2-browser src/backends/generic/net_vnet.c); the code is this
 * game's own.
 */
#include "game/utils/net_vnet.h"

#include <stdio.h>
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

bool net_room_relay_configured(void) {
#ifdef __EMSCRIPTEN__
    return !empty(settings_get()->net.net_relay) || !empty(settings_get()->net.net_relay_wt);
#else
    return !empty(relay_udp());
#endif
}

#ifndef USE_VNET

bool net_room_supported(void) {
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

// Released rooms still used by an ENet host (a match under way).
#define MAX_RELEASED 4

static vnet *room; // the current room's context
static net_room_status status;
static vnet *released[MAX_RELEASED];

bool net_room_supported(void) {
    return true;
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
}

// The failure of a room as a sentence for the player.
static void describe(int err, bool was_ready, char *out, size_t len) {
#ifdef __EMSCRIPTEN__
    const char *hint = "Is the relay running, and does it accept this page?";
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
    const settings_network *net = &settings_get()->net;
    cfg.backend = VNET_BACKEND_RELAY_AUTO;
    cfg.relay = empty(net->net_relay) ? NULL : net->net_relay;
    cfg.relay_wt = empty(net->net_relay_wt) ? NULL : net->net_relay_wt;
    cfg.relay_cert_sha256 = empty(net->net_relay_certhash) ? NULL : net->net_relay_certhash;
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
