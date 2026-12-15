/*
 * ENet's operating-system layer on vnet (ext/vnet), in place of ENet's
 * unix.c and win32.c (doc/browser-port/PLAN.md, D2). Every ENet host then
 * sends through a vnet context: natively the default one, a vnet UDP context
 * (real UDP, as ENet's own layer), or a relay room (enet_vnet_use); in the
 * browser only rooms; in tests the loopback backend.
 *
 * Sockets. An ENetSocket is an index into the table below. A socket takes
 * the current context when it is created; ENet binds it (enet_socket_bind)
 * or sends at once (a client's host), and the vnet socket is opened then
 * (port 0 for a client: vnet picks one). Sockets are always non-blocking and
 * options are accepted and ignored.
 *
 * Addresses. ENetAddress.host is the IPv4 address in network order (its
 * bytes in memory are the address's bytes), as with ENet's own layer, and a
 * relay room's members are plain IPv4 addresses (10.0.0.N). Datagrams from
 * an IPv6 sender (none: the default context is IPv4 only) are dropped.
 *
 * Sending gathers ENet's buffers into one datagram of at most
 * VNET_MAX_DATAGRAM (1100) bytes; a larger one is refused and reported (set
 * host->mtu to ENET_VNET_MTU after enet_host_create so that ENet never makes
 * one). Sends that vnet refuses for a moment (EAGAIN, EIO, ENOTCONN while a
 * room is entered) are drops, as a full UDP socket buffer is for ENet.
 * Receiving pumps the context (vnet_poll) once per drain: when the queue is
 * empty the first time, the context is polled and the queue read again.
 * Waiting uses vnet_wait where the backend can wait (UDP, relay over UDP);
 * elsewhere (loopback, the browser) it returns at once.
 *
 * Copyright (C) 2026 the OpenOMF browser port contributors. MIT license,
 * like ENet (ext/enet/LICENSE).
 */

#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#ifdef _WIN32
#include <windows.h>
#endif

#define ENET_BUILDING_LIB 1
#include "enet/enet.h"

#include "enet_vnet.h"

#define MAX_SOCKETS 64
#define DEFAULT_CONTEXT_SOCKETS 32

typedef struct {
    int used;
    vnet *ctx;     /* NULL once forgotten */
    int handle;    /* vnet socket, -1 until opened */
    int polled;    /* the context was polled in this drain */
} slot;

static slot slots[MAX_SOCKETS];
static vnet *current;           /* NULL: the default context */
static vnet *default_ctx;       /* made when first needed */
static int default_failed;      /* made once, failed: not tried again */
static vnet_clock_fn clock_fn;
static void *clock_user;
static enet_vnet_log_fn log_fn;
static enet_uint32 time_base;

static void report(const char *fmt, ...);

/* ------------------------------------------------------------------ */
/* Configuration                                                       */

void enet_vnet_use(vnet *v) {
    current = v;
}

vnet *enet_vnet_current(void) {
    return current ? current : default_ctx;
}

void enet_vnet_forget(vnet *v) {
    int i;
    if(v == NULL) {
        return;
    }
    for(i = 0; i < MAX_SOCKETS; i++) {
        if(slots[i].used && slots[i].ctx == v) {
            slots[i].ctx = NULL;
            slots[i].handle = -1;
        }
    }
    if(current == v) {
        current = NULL;
    }
}

int enet_vnet_sockets_on(const vnet *v) {
    int i, n = 0;
    for(i = 0; i < MAX_SOCKETS; i++) {
        if(slots[i].used && v != NULL && slots[i].ctx == v) {
            n++;
        }
    }
    return n;
}

void enet_vnet_set_clock(vnet_clock_fn clock, void *user) {
    clock_fn = clock;
    clock_user = user;
}

void enet_vnet_set_log(enet_vnet_log_fn log) {
    log_fn = log;
}

#if defined(__GNUC__) || defined(__clang__)
#define EV_PRINTF(f, a) __attribute__((format(printf, f, a)))
#else
#define EV_PRINTF(f, a)
#endif
static void report(const char *fmt, ...) EV_PRINTF(1, 2);

static void report(const char *fmt, ...) {
    char msg[256];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(msg, sizeof(msg), fmt, ap);
    va_end(ap);
    if(log_fn) {
        log_fn(msg);
    } else {
        fprintf(stderr, "enet-vnet: %s\n", msg);
    }
}

static void vnet_log(void *user, int level, const char *msg) {
    (void)user;
    if(level <= VNET_LOG_ERROR) {
        report("vnet: %s", msg);
    }
}

static vnet *context_for_new_socket(void) {
    vnet_config cfg;
    int err = VNET_OK;

    if(current) {
        return current;
    }
    if(default_ctx || default_failed) {
        return default_ctx;
    }
    vnet_config_init(&cfg);
    cfg.backend = VNET_BACKEND_UDP;
    cfg.family = VNET_FAMILY_IPV4;
    cfg.max_sockets = DEFAULT_CONTEXT_SOCKETS;
    cfg.log = vnet_log;
    default_ctx = vnet_create(&cfg, &err);
    if(default_ctx == NULL) {
        default_failed = 1;
        report("can't make a UDP network context (%s)", vnet_strerror(err));
    }
    return default_ctx;
}

/* ------------------------------------------------------------------ */
/* Initialisation and time                                             */

int enet_initialize(void) {
    return 0;
}

void enet_deinitialize(void) {
    if(default_ctx) {
        enet_vnet_forget(default_ctx);
        vnet_destroy(default_ctx);
        default_ctx = NULL;
    }
    default_failed = 0;
}

enet_uint32 enet_host_random_seed(void) {
    return (enet_uint32)time(NULL);
}

static enet_uint32 now_ms(void) {
    if(clock_fn) {
        return (enet_uint32)clock_fn(clock_user);
    }
#ifdef _WIN32
    return (enet_uint32)GetTickCount64();
#else
    {
        struct timespec ts;
        clock_gettime(CLOCK_MONOTONIC, &ts);
        return (enet_uint32)((enet_uint32)ts.tv_sec * 1000u + (enet_uint32)(ts.tv_nsec / 1000000));
    }
#endif
}

enet_uint32 enet_time_get(void) {
    return now_ms() - time_base;
}

void enet_time_set(enet_uint32 newTimeBase) {
    time_base = now_ms() - newTimeBase;
}

/* ------------------------------------------------------------------ */
/* Addresses                                                           */

static void to_vnet(const ENetAddress *a, vnet_addr *out) {
    memset(out, 0, sizeof(*out));
    out->family = VNET_AF_IPV4;
    memcpy(out->bytes, &a->host, 4);
    out->port = a->port;
}

/* Dotted quad only. */
int enet_address_set_host_ip(ENetAddress *address, const char *name) {
    unsigned char b[4];
    int i;
    const char *p = name;

    if(name == NULL) {
        return -1;
    }
    for(i = 0; i < 4; i++) {
        unsigned v = 0;
        int digits = 0;
        while(*p >= '0' && *p <= '9' && digits < 4) {
            v = v * 10 + (unsigned)(*p - '0');
            p++;
            digits++;
        }
        if(digits == 0 || digits > 3 || v > 255) {
            return -1;
        }
        b[i] = (unsigned char)v;
        if(i < 3) {
            if(*p != '.') {
                return -1;
            }
            p++;
        }
    }
    if(*p != '\0') {
        return -1;
    }
    memcpy(&address->host, b, 4);
    return 0;
}

/* A dotted quad, else a name looked up with the system resolver (this blocks,
   as ENet's own enet_address_set_host does; the browser has no resolver). */
int enet_address_set_host(ENetAddress *address, const char *name) {
    char host_port[300];
    vnet_addr a;

    if(enet_address_set_host_ip(address, name) == 0) {
        return 0;
    }
    if(name == NULL || strlen(name) > 256 || strchr(name, ':') != NULL) {
        return -1;
    }
    snprintf(host_port, sizeof(host_port), "%s:0", name);
    if(vnet_resolve_host(host_port, VNET_FAMILY_IPV4, &a) != 0 || a.family != VNET_AF_IPV4) {
        return -1;
    }
    memcpy(&address->host, a.bytes, 4);
    return 0;
}

int enet_address_get_host_ip(const ENetAddress *address, char *name, size_t nameLength) {
    const unsigned char *b = (const unsigned char *)&address->host;
    int n = snprintf(name, nameLength, "%u.%u.%u.%u", b[0], b[1], b[2], b[3]);
    return (n < 0 || (size_t)n >= nameLength) ? -1 : 0;
}

/* No reverse lookups: the number. */
int enet_address_get_host(const ENetAddress *address, char *name, size_t nameLength) {
    return enet_address_get_host_ip(address, name, nameLength);
}

/* ------------------------------------------------------------------ */
/* Sockets                                                             */

static slot *slot_of(ENetSocket s) {
    if(s == ENET_SOCKET_NULL || (size_t)s >= MAX_SOCKETS || !slots[(size_t)s].used) {
        return NULL;
    }
    return &slots[(size_t)s];
}

/* Opens the vnet socket on port (0: any) if it is not open yet. */
static int open_slot(slot *sl, enet_uint16 port) {
    int h;
    if(sl->ctx == NULL) {
        return -1;
    }
    if(sl->handle >= 0) {
        return 0;
    }
    h = vnet_open(sl->ctx, port);
    if(h < 0) {
        return -1;
    }
    sl->handle = h;
    return 0;
}

ENetSocket enet_socket_create(ENetSocketType type) {
    size_t i;
    vnet *ctx;

    if(type != ENET_SOCKET_TYPE_DATAGRAM) {
        return ENET_SOCKET_NULL;
    }
    ctx = context_for_new_socket();
    if(ctx == NULL) {
        return ENET_SOCKET_NULL;
    }
    for(i = 0; i < MAX_SOCKETS; i++) {
        if(!slots[i].used) {
            slots[i].used = 1;
            slots[i].ctx = ctx;
            slots[i].handle = -1;
            slots[i].polled = 0;
            return (ENetSocket)i;
        }
    }
    return ENET_SOCKET_NULL;
}

/* The address's host is ignored: a context has one address (any interface
   for UDP, the member's for a room). */
int enet_socket_bind(ENetSocket socket, const ENetAddress *address) {
    slot *sl = slot_of(socket);
    if(sl == NULL || sl->handle >= 0) {
        return -1;
    }
    return open_slot(sl, address ? address->port : 0);
}

int enet_socket_get_address(ENetSocket socket, ENetAddress *address) {
    slot *sl = slot_of(socket);
    vnet_addr a;
    int r;
    if(sl == NULL || open_slot(sl, 0) < 0) {
        return -1;
    }
    r = vnet_local_addr(sl->ctx, sl->handle, &a);
    if(r == 0 && a.family == VNET_AF_IPV4) {
        memcpy(&address->host, a.bytes, 4);
        address->port = a.port;
        return 0;
    }
    if(r == VNET_ENOTCONN) {
        /* A room not entered yet: the member's address is not known. ENet
           keeps the address it bound to (host and port as asked). */
        return 0;
    }
    return -1;
}

int enet_socket_listen(ENetSocket socket, int backlog) {
    (void)socket;
    (void)backlog;
    return -1;
}

ENetSocket enet_socket_accept(ENetSocket socket, ENetAddress *address) {
    (void)socket;
    (void)address;
    return ENET_SOCKET_NULL;
}

int enet_socket_connect(ENetSocket socket, const ENetAddress *address) {
    (void)socket;
    (void)address;
    return -1;
}

int enet_socket_set_option(ENetSocket socket, ENetSocketOption option, int value) {
    (void)option;
    (void)value;
    return slot_of(socket) ? 0 : -1;
}

int enet_socket_get_option(ENetSocket socket, ENetSocketOption option, int *value) {
    if(slot_of(socket) == NULL) {
        return -1;
    }
    *value = (option == ENET_SOCKOPT_NONBLOCK) ? 1 : 0;
    return 0;
}

int enet_socket_shutdown(ENetSocket socket, ENetSocketShutdown how) {
    (void)how;
    return slot_of(socket) ? 0 : -1;
}

void enet_socket_destroy(ENetSocket socket) {
    slot *sl = slot_of(socket);
    if(sl == NULL) {
        return;
    }
    if(sl->ctx && sl->handle >= 0) {
        vnet_close(sl->ctx, sl->handle);
    }
    memset(sl, 0, sizeof(*sl));
    sl->handle = -1;
}

int enet_socket_send(ENetSocket socket, const ENetAddress *address, const ENetBuffer *buffers, size_t bufferCount) {
    unsigned char datagram[VNET_MAX_DATAGRAM];
    size_t len = 0, i;
    vnet_addr to;
    int r;
    slot *sl = slot_of(socket);

    if(sl == NULL) {
        return -1;
    }
    for(i = 0; i < bufferCount; i++) {
        if(buffers[i].dataLength > sizeof(datagram) - len) {
            size_t total = 0;
            for(i = 0; i < bufferCount; i++) {
                total += buffers[i].dataLength;
            }
            report("refused a datagram of %u bytes: the limit is %u (is the host's mtu set to ENET_VNET_MTU?)",
                   (unsigned)total, (unsigned)VNET_MAX_DATAGRAM);
            return -1;
        }
        memcpy(datagram + len, buffers[i].data, buffers[i].dataLength);
        len += buffers[i].dataLength;
    }
    if(sl->ctx == NULL) {
        /* The context is gone (enet_vnet_forget): a drop. */
        return (int)len;
    }
    if(address == NULL || open_slot(sl, 0) < 0) {
        return -1;
    }
    to_vnet(address, &to);
    r = vnet_sendto(sl->ctx, sl->handle, datagram, len, &to);
    if(r >= 0) {
        return r;
    }
    switch(r) {
        case VNET_EAGAIN:
        case VNET_EIO:
        case VNET_ENOTCONN:
            return 0;
        case VNET_EINVAL:
        case VNET_EAFNOSUPPORT:
            /* A destination vnet can't send to (port 0, broadcast): lost,
               as a datagram to nowhere is. */
            return (int)len;
        default:
            return -1;
    }
}

int enet_socket_receive(ENetSocket socket, ENetAddress *address, ENetBuffer *buffers, size_t bufferCount) {
    vnet_addr from;
    int r;
    slot *sl = slot_of(socket);

    if(sl == NULL || bufferCount != 1) {
        return -1;
    }
    if(sl->ctx == NULL || sl->handle < 0) {
        /* Forgotten, or never sent nor bound: nothing can arrive. */
        return 0;
    }
    for(;;) {
        r = vnet_recvfrom(sl->ctx, sl->handle, buffers[0].data, buffers[0].dataLength, &from);
        if(r == VNET_EAGAIN) {
            if(sl->polled) {
                sl->polled = 0;
                return 0;
            }
            vnet_poll(sl->ctx);
            sl->polled = 1;
            continue;
        }
        if(r == VNET_EMSGSIZE) {
            return -2;
        }
        if(r == VNET_EIO) {
            sl->polled = 0;
            return 0;
        }
        if(r < 0) {
            return -1;
        }
        if(from.family != VNET_AF_IPV4) {
            continue;
        }
        if(address) {
            memcpy(&address->host, from.bytes, 4);
            address->port = from.port;
        }
        return r;
    }
}

int enet_socket_wait(ENetSocket socket, enet_uint32 *condition, enet_uint32 timeout) {
    slot *sl = slot_of(socket);
    int r;

    if(sl == NULL) {
        return -1;
    }
    if(*condition & ENET_SOCKET_WAIT_SEND) {
        *condition = ENET_SOCKET_WAIT_SEND;
        return 0;
    }
    if(sl->ctx == NULL) {
        *condition = ENET_SOCKET_WAIT_NONE;
        return 0;
    }
    r = vnet_wait(sl->ctx, (int)(timeout > 0x7fffffffu ? 0x7fffffffu : timeout));
    if(r >= 0 || r == VNET_ENOTSUP) {
        /* Something may be waiting (1); or the wait ended at the timeout or
           at a deadline of the context's own, such as a keepalive or a
           delayed datagram (0); or the backend can't wait (loopback, the
           browser). ENet reads, finds something or nothing, and goes round
           its loop again until its own timeout, which it checks itself.
           Without a real wait that loop spins, so callers in the browser use
           a timeout of 0. */
        *condition = ENET_SOCKET_WAIT_RECEIVE;
        return 0;
    }
    return -1;
}

int enet_socketset_select(ENetSocket maxSocket, ENetSocketSet *readSet, ENetSocketSet *writeSet, enet_uint32 timeout) {
    (void)maxSocket;
    (void)readSet;
    (void)writeSet;
    (void)timeout;
    return -1;
}
