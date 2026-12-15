// ENet over vnet (ext/enet-vnet/enet_vnet.c): two ENet hosts on vnet's
// loopback network, on its virtual clock, with loss, delay and jitter.
#include "common.h"

#ifdef USE_VNET

#include <enet/enet.h>
#include <enet_vnet.h>
#include <string.h>
#include <vnet.h>

#define STEP_MS 5
#define PACKETS 120
#define BIG_SIZE 5000
#define PORT 2097

static int refusals;

static void count_refusal(const char *msg) {
    (void)msg;
    refusals++;
}

static uint64_t net_clock(void *user) {
    return vnet_loopback_network_time(user);
}

typedef struct {
    vnet_loopback_network *net;
    vnet *a, *b; // a: 127.1.0.1 (the server), b: 127.1.0.2
    ENetHost *server, *client;
    ENetPeer *server_peer, *client_peer;
} pair;

static vnet *make_ctx(vnet_loopback_network *net, const char *host, const char *impair) {
    vnet_config cfg;
    int err = 0;
    vnet_config_init(&cfg);
    cfg.backend = VNET_BACKEND_LOOPBACK;
    cfg.loopback_network = net;
    cfg.loopback_host = host;
    cfg.ignore_env = 1;
    cfg.rx_queue_len = 1024;
    cfg.impair_queue_len = 1024;
    if(impair) {
        CU_ASSERT_EQUAL(vnet_impair_parse(impair, &cfg.impair), 0);
    }
    vnet *v = vnet_create(&cfg, &err);
    CU_ASSERT_PTR_NOT_NULL_FATAL(v);
    return v;
}

static void pair_open(pair *p, const char *impair_a, const char *impair_b, int set_mtu) {
    memset(p, 0, sizeof(*p));
    refusals = 0;
    enet_vnet_set_log(count_refusal);
    p->net = vnet_loopback_network_create();
    CU_ASSERT_PTR_NOT_NULL_FATAL(p->net);
    enet_vnet_set_clock(net_clock, p->net);
    enet_time_set(0);
    p->a = make_ctx(p->net, "127.1.0.1", impair_a);
    p->b = make_ctx(p->net, "127.1.0.2", impair_b);

    ENetAddress bind = {ENET_HOST_ANY, PORT};
    enet_vnet_use(p->a);
    p->server = enet_host_create(&bind, 1, 3, 0, 0);
    CU_ASSERT_PTR_NOT_NULL_FATAL(p->server);
    CU_ASSERT_EQUAL(enet_vnet_sockets_on(p->a), 1);

    enet_vnet_use(p->b);
    p->client = enet_host_create(NULL, 1, 3, 0, 0);
    CU_ASSERT_PTR_NOT_NULL_FATAL(p->client);
    enet_vnet_use(NULL);
    if(set_mtu) {
        p->server->mtu = ENET_VNET_MTU;
        p->client->mtu = ENET_VNET_MTU;
    }

    ENetAddress to;
    CU_ASSERT_EQUAL(enet_address_set_host_ip(&to, "127.1.0.1"), 0);
    to.port = PORT;
    p->client_peer = enet_host_connect(p->client, &to, 3, 0);
    CU_ASSERT_PTR_NOT_NULL_FATAL(p->client_peer);
}

static void pair_close(pair *p) {
    if(p->client) {
        enet_host_destroy(p->client);
    }
    if(p->server) {
        enet_host_destroy(p->server);
    }
    CU_ASSERT_EQUAL(enet_vnet_sockets_on(p->a), 0);
    CU_ASSERT_EQUAL(enet_vnet_sockets_on(p->b), 0);
    enet_vnet_forget(p->a);
    enet_vnet_forget(p->b);
    vnet_destroy(p->a);
    vnet_destroy(p->b);
    vnet_loopback_network_destroy(p->net);
    enet_vnet_set_clock(NULL, NULL);
    enet_vnet_set_log(NULL);
    enet_time_set(0);
}

// The events of one service pass of a host (timeout 0: the virtual clock
// does not move while ENet waits).
typedef struct {
    int connects, disconnects, received;
    int next_seq, out_of_order, corrupt, big_ok;
    int service_error;
} events;

static void drain(ENetHost *h, events *ev, ENetPeer **peer_out) {
    ENetEvent e;
    int r;
    while((r = enet_host_service(h, &e, 0)) > 0) {
        switch(e.type) {
            case ENET_EVENT_TYPE_CONNECT:
                ev->connects++;
                if(peer_out) {
                    *peer_out = e.peer;
                }
                break;
            case ENET_EVENT_TYPE_DISCONNECT:
                ev->disconnects++;
                break;
            case ENET_EVENT_TYPE_RECEIVE: {
                const unsigned char *d = e.packet->data;
                ev->received++;
                if(e.packet->dataLength == BIG_SIZE) {
                    int ok = 1;
                    for(int i = 0; i < BIG_SIZE; i++) {
                        if(d[i] != (unsigned char)(i * 7 + 3)) {
                            ok = 0;
                        }
                    }
                    ev->big_ok += ok;
                    if(!ok) {
                        ev->corrupt++;
                    }
                } else if(e.packet->dataLength >= 4) {
                    int seq = d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24);
                    if(seq != ev->next_seq) {
                        ev->out_of_order++;
                    }
                    ev->next_seq = seq + 1;
                    for(size_t i = 4; i < e.packet->dataLength; i++) {
                        if(d[i] != (unsigned char)(seq + i)) {
                            ev->corrupt++;
                            break;
                        }
                    }
                }
                enet_packet_destroy(e.packet);
                break;
            }
            default:
                break;
        }
    }
    if(r < 0) {
        ev->service_error++;
    }
}

static void run(pair *p, events *sv, events *cl, int ms) {
    for(int t = 0; t < ms; t += STEP_MS) {
        drain(p->server, sv, &p->server_peer);
        drain(p->client, cl, NULL);
        vnet_loopback_network_advance(p->net, STEP_MS);
    }
}

static void send_numbered(ENetPeer *peer, int seq, size_t len) {
    unsigned char buf[1200];
    buf[0] = seq & 0xff;
    buf[1] = (seq >> 8) & 0xff;
    buf[2] = (seq >> 16) & 0xff;
    buf[3] = (seq >> 24) & 0xff;
    for(size_t i = 4; i < len; i++) {
        buf[i] = (unsigned char)(seq + i);
    }
    CU_ASSERT_EQUAL(enet_peer_send(peer, 2, enet_packet_create(buf, len, ENET_PACKET_FLAG_RELIABLE)), 0);
}

static void test_reliable_under_impairment(void) {
    pair p;
    events sv = {0}, cl = {0};
    pair_open(&p, "lat=80,jit=20,loss=5,seed=7", "lat=80,jit=20,loss=5,seed=11", 1);

    run(&p, &sv, &cl, 3000);
    CU_ASSERT_EQUAL_FATAL(sv.connects, 1);
    CU_ASSERT_EQUAL_FATAL(cl.connects, 1);
    CU_ASSERT_PTR_NOT_NULL_FATAL(p.server_peer);
    // The peers agreed on vnet's datagram limit.
    CU_ASSERT_EQUAL(p.client_peer->mtu, ENET_VNET_MTU);
    CU_ASSERT_EQUAL(p.server_peer->mtu, ENET_VNET_MTU);
    // The server saw the client's room-less loopback address.
    char name[32];
    CU_ASSERT_EQUAL(enet_address_get_host_ip(&p.server_peer->address, name, sizeof(name)), 0);
    CU_ASSERT_STRING_EQUAL(name, "127.1.0.2");

    // Numbered packets of growing size (1000 bytes fits one datagram), and
    // one of BIG_SIZE bytes, which ENet fragments under the MTU.
    unsigned char big[BIG_SIZE];
    for(int i = 0; i < BIG_SIZE; i++) {
        big[i] = (unsigned char)(i * 7 + 3);
    }
    for(int i = 0; i < PACKETS; i++) {
        send_numbered(p.client_peer, i, i == 60 ? 1000 : 4 + (size_t)(i * 9) % 900);
        if(i == 30) {
            CU_ASSERT_EQUAL(
                enet_peer_send(p.client_peer, 1, enet_packet_create(big, BIG_SIZE, ENET_PACKET_FLAG_RELIABLE)), 0);
        }
        run(&p, &sv, &cl, 20);
    }
    run(&p, &sv, &cl, 10000);

    CU_ASSERT_EQUAL(sv.received, PACKETS + 1);
    CU_ASSERT_EQUAL(sv.next_seq, PACKETS);
    CU_ASSERT_EQUAL(sv.out_of_order, 0);
    CU_ASSERT_EQUAL(sv.corrupt, 0);
    CU_ASSERT_EQUAL(sv.big_ok, 1);
    CU_ASSERT_EQUAL(sv.service_error, 0);
    CU_ASSERT_EQUAL(cl.service_error, 0);
    CU_ASSERT_EQUAL(refusals, 0);

    // The impairment was there: vnet lost some of the datagrams.
    vnet_stats st;
    vnet_get_stats(p.b, &st);
    CU_ASSERT(st.impair_lost > 0);
    CU_ASSERT(st.tx_datagrams > PACKETS);

    // A clean disconnect reaches the server.
    enet_peer_disconnect(p.client_peer, 0);
    run(&p, &sv, &cl, 3000);
    CU_ASSERT_EQUAL(sv.disconnects, 1);
    CU_ASSERT_EQUAL(cl.disconnects, 1);

    pair_close(&p);
}

// Without the host's mtu set to ENET_VNET_MTU, ENet makes datagrams larger
// than vnet carries: they are refused and reported, not cut.
static void test_oversize_refused(void) {
    pair p;
    events sv = {0}, cl = {0};
    pair_open(&p, NULL, NULL, 0);
    run(&p, &sv, &cl, 500);
    CU_ASSERT_EQUAL_FATAL(sv.connects, 1);
    CU_ASSERT_EQUAL(refusals, 0);
    send_numbered(p.client_peer, 0, 1200);
    run(&p, &sv, &cl, 100);
    CU_ASSERT(refusals > 0);
    CU_ASSERT(cl.service_error > 0);
    CU_ASSERT_EQUAL(sv.received, 0);
    pair_close(&p);
}

// A context forgotten under a live host (it left its room): the host sends
// and receives nothing, its peer times out, nothing crashes.
static void test_forgotten_context(void) {
    pair p;
    events sv = {0}, cl = {0};
    pair_open(&p, NULL, NULL, 1);
    run(&p, &sv, &cl, 500);
    CU_ASSERT_EQUAL_FATAL(cl.connects, 1);

    enet_vnet_forget(p.b);
    CU_ASSERT_EQUAL(enet_vnet_sockets_on(p.b), 0);
    send_numbered(p.client_peer, 0, 100);
    run(&p, &sv, &cl, 40000);
    CU_ASSERT_EQUAL(sv.received, 0);
    CU_ASSERT_EQUAL(sv.disconnects, 1); // timed out
    CU_ASSERT_EQUAL(cl.service_error, 0);
    pair_close(&p);
}

static void test_addresses(void) {
    ENetAddress a;
    char name[32];
    CU_ASSERT_EQUAL(enet_address_set_host_ip(&a, "10.0.0.1"), 0);
    const unsigned char *b = (const unsigned char *)&a.host;
    CU_ASSERT(b[0] == 10 && b[1] == 0 && b[2] == 0 && b[3] == 1);
    CU_ASSERT_EQUAL(enet_address_get_host_ip(&a, name, sizeof(name)), 0);
    CU_ASSERT_STRING_EQUAL(name, "10.0.0.1");
    CU_ASSERT_EQUAL(enet_address_set_host(&a, "192.168.10.200"), 0);
    CU_ASSERT_EQUAL(enet_address_get_host(&a, name, sizeof(name)), 0);
    CU_ASSERT_STRING_EQUAL(name, "192.168.10.200");
    CU_ASSERT_EQUAL(enet_address_set_host(&a, "localhost"), 0);
    CU_ASSERT_EQUAL(enet_address_get_host_ip(&a, name, sizeof(name)), 0);
    CU_ASSERT_STRING_EQUAL(name, "127.0.0.1");
    CU_ASSERT_NOT_EQUAL(enet_address_set_host_ip(&a, "256.0.0.1"), 0);
    CU_ASSERT_NOT_EQUAL(enet_address_set_host_ip(&a, "1.2.3"), 0);
    CU_ASSERT_NOT_EQUAL(enet_address_set_host_ip(&a, "1.2.3.4.5"), 0);
    CU_ASSERT_NOT_EQUAL(enet_address_set_host_ip(&a, "1.2.3.4x"), 0);
    CU_ASSERT_NOT_EQUAL(enet_address_set_host(&a, "1.2.3.4:5"), 0);
    CU_ASSERT_NOT_EQUAL(enet_address_get_host_ip(&a, name, 4), 0);
}

void enet_vnet_test_suite(CU_pSuite suite) {
    ADD_TEST("Addresses", test_addresses);
    ADD_TEST("Reliable data under loss, delay and jitter", test_reliable_under_impairment);
    ADD_TEST("Datagrams over the limit are refused", test_oversize_refused);
    ADD_TEST("A forgotten context", test_forgotten_context);
}

#else

void enet_vnet_test_suite(CU_pSuite suite) {
    (void)suite;
}

#endif
