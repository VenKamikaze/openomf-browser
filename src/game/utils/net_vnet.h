/*
 * Rooms on a vnet relay for network games (doc/browser-port/PLAN.md, D2
 * and D9).
 *
 * ENet runs on vnet (ext/enet-vnet/enet_vnet.c). A direct-IP or lobby game
 * uses vnet's UDP backend, which enet_vnet.c sets up by itself. A room is a
 * vnet relay context made here: the host creates one and listens on
 * 10.0.0.1:NET_ROOM_PORT; a joiner joins it by its code and, once it is in
 * the room, connects to that address. The ENet hosts of a room are made with
 * net_room_enet_host_create, which puts their socket in the room.
 *
 * One room at a time. A menu that is done with the room calls
 * net_room_release; the room's context then lives on while an ENet host still
 * uses it (the match's net_controller), and is destroyed by net_room_tick
 * once none does.
 *
 * Without USE_VNET (the system ENet) there are no rooms: net_room_supported
 * is false and the rest does nothing.
 */
#ifndef NET_VNET_H
#define NET_VNET_H

#include <enet/enet.h>
#include <stdbool.h>

#define NET_ROOM_PORT 2097
#define NET_ROOM_CODE_LEN 6

typedef enum
{
    NET_ROOM_OFF = 0,    // no room
    NET_ROOM_CONNECTING, // entering the room
    NET_ROOM_READY,      // in the room: code valid
    NET_ROOM_FAILED      // the room failed: error_text says why
} net_room_state;

typedef struct {
    net_room_state state;
    bool hosting;          // this side created the room
    char code[8];          // the room's code: once READY (host), or the one joined
    int max_members;       // once READY, else 0
    int relay_rtt_ms;      // -1 unknown
    const char *transport; // "relay-udp", "relay-ws", "relay-wt" or ""
    int error;             // vnet's VNET_E* code of the failure, 0 if none
    char error_text[200];  // the failure as a sentence for the player, "" if none
} net_room_status;

// Whether this build has rooms at all (USE_VNET).
bool net_room_supported(void);

// Whether a relay is set (net_relay_udp natively; in the browser, the page's
// relay from config.js, in the environment: OMF_NET_RELAY, OMF_NET_RELAY_WT,
// OMF_NET_RELAY_CERTHASH).
bool net_room_relay_configured(void);

// Whether a room is open, or a released one still carries an ENet host: a
// network game is under way (a hidden browser tab keeps running it).
bool net_room_active(void);

// Uses host:port as the relay instead of net_relay_udp for this run, without
// changing the settings (--relay). NULL or "" goes back to the setting.
void net_room_set_relay_override(const char *host_port);

// A room code: "K7M2QX" or "room:K7M2QX", any case. True and the code in out
// (NET_ROOM_CODE_LEN + 1 bytes, upper case) if s is one.
bool net_room_parse_code(const char *s, char *out);

// Creates (code NULL) or joins a room, replacing the current one. False if
// it failed at once; the status then has the reason. A room is entered
// asynchronously: watch net_room_get_status (net_room_tick polls it).
bool net_room_open(const char *code);

// enet_host_create with the host's socket in the current room, and the
// host's mtu set for vnet. NULL without a room, or if ENet fails.
ENetHost *net_room_enet_host_create(const ENetAddress *address, size_t peers, size_t channels);

// The room's host, 10.0.0.1:NET_ROOM_PORT.
void net_room_host_address(ENetAddress *out);

// The status of the current room (state OFF without one).
net_room_state net_room_get_status(net_room_status *out);

// The current room's user is done with it (see the top of this file).
void net_room_release(void);

// Once per frame: polls the current room, notices it becoming ready or
// failing, and destroys released rooms no ENet host uses any more.
void net_room_tick(void);

// At exit, before enet_deinitialize: every room is destroyed.
void net_room_shutdown(void);

// After enet_host_create of a host that is not a room's (direct IP, the
// lobby): the largest datagram vnet carries. Does nothing without USE_VNET.
void net_set_mtu(ENetHost *host);

#endif // NET_VNET_H
