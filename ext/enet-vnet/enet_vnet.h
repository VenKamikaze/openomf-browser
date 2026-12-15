/*
 * ENet's operating-system layer on vnet (ext/vnet): see enet_vnet.c.
 *
 * Copyright (C) 2026 the OpenOMF browser port contributors. MIT license,
 * like ENet (ext/enet/LICENSE).
 */
#ifndef ENET_VNET_H
#define ENET_VNET_H

#include <stdint.h>

#include "vnet.h"

#ifdef __cplusplus
extern "C" {
#endif

/* The largest datagram ENet may send: vnet's limit. Set host->mtu to it
   after every enet_host_create (ENet then fragments larger packets). */
#define ENET_VNET_MTU VNET_MAX_DATAGRAM

/*
 * The context that sockets created from now on use (an ENet host keeps the
 * context its socket was created on). NULL: the default context, a vnet UDP
 * context (IPv4) that enet_vnet.c creates when a socket first needs it and
 * destroys in enet_deinitialize. The caller keeps ownership of v and must
 * call enet_vnet_forget(v) before vnet_destroy(v).
 */
void enet_vnet_use(vnet *v);

/* The context sockets are created on now (the default one may not exist yet:
   then NULL). */
vnet *enet_vnet_current(void);

/* Detaches every socket from v (before v is destroyed): they send nothing and
   receive nothing from then on, so their peers time out. If v is the current
   context, the default one becomes current again. */
void enet_vnet_forget(vnet *v);

/* The number of open ENet sockets on v. */
int enet_vnet_sockets_on(const vnet *v);

/* ENet's clock (enet_time_get): NULL is the system's monotonic clock. Tests
   on the loopback backend pass the loopback network's virtual clock. */
void enet_vnet_set_clock(vnet_clock_fn clock, void *user);

/* Where enet_vnet.c reports refusals (datagrams over ENET_VNET_MTU, a default
   context that cannot be made): NULL is stderr. */
typedef void (*enet_vnet_log_fn)(const char *msg);
void enet_vnet_set_log(enet_vnet_log_fn log);

#ifdef __cplusplus
}
#endif

#endif /* ENET_VNET_H */
