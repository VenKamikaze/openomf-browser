#include "game/scenes/mainmenu/menu_net.h"
#include "game/scenes/mainmenu/menu_connect.h"
#include "game/scenes/mainmenu/menu_listen.h"
#include "game/scenes/mainmenu/menu_netconfig.h"
#include "game/scenes/mainmenu/menu_widget_ids.h"

#include "game/gui/gui.h"
#include "game/utils/net_vnet.h"

void menu_net_done(component *c, void *userdata) {
    menu_finish(component_get_parent(c));
}

void menu_net_lobby(component *c, void *userdata) {
    scene *s = userdata;
    game_state_set_next(s->gs, SCENE_LOBBY);
}

void menu_net_connect(component *c, void *userdata) {
    scene *s = userdata;
    menu_set_submenu(component_get_parent(c), menu_connect_create(s));
}

void menu_net_listen(component *c, void *userdata) {
    scene *s = userdata;
#ifdef __EMSCRIPTEN__
    // The browser has no IP sockets: a server is a room.
    component *new_menu = menu_listen_create(s, true);
#else
    component *new_menu = menu_listen_create(s, false);
#endif
    if(new_menu != NULL) {
        menu_set_submenu(component_get_parent(c), new_menu);
    }
}

void menu_net_room(component *c, void *userdata) {
    scene *s = userdata;
    component *new_menu = menu_listen_create(s, true);
    if(new_menu != NULL) {
        menu_set_submenu(component_get_parent(c), new_menu);
    }
}

void menu_net_config(component *c, void *userdata) {
    scene *s = userdata;
    menu_set_submenu(component_get_parent(c), menu_netconfig_create(s));
}

component *menu_net_create(scene *s) {
    component *menu = menu_create();
    menu_attach(menu, label_create_title("NETWORK PLAY"));
    menu_attach(menu, filler_create());

#ifndef __EMSCRIPTEN__
    // No lobby in the browser (doc/browser-port/PLAN.md, D10).
    component *lobby = button_create("LOBBY", "Join the OpenOMF network lobby to challenge other players.", false,
                                     false, menu_net_lobby, s);
    component_set_id(lobby, NETWORK_LOBBY_BUTTON_ID);
    menu_attach(menu, lobby);
#endif

#ifdef __EMSCRIPTEN__
    const char *connect_help = "Join an opponent's room by its code.";
    const char *listen_help = "Make a room for an opponent to join by its code.";
#else
    const char *connect_help =
        net_room_relay_configured()
            ? "Connect to a specified IP address, or join a room by its code, to play an opponent."
            : "Connect to a specified IP address to play an opponent.";
    const char *listen_help = "Start a server for other players to connect to.";
#endif
    component *connect = button_create("CONNECT TO SERVER", connect_help, false, false, menu_net_connect, s);
    component_set_id(connect, NETWORK_CONNECT_BUTTON_ID);
    menu_attach(menu, connect);

    component *listen = button_create("START SERVER", listen_help, false, false, menu_net_listen, s);
    component_set_id(listen, NETWORK_LISTEN_BUTTON_ID);
    menu_attach(menu, listen);

#ifndef __EMSCRIPTEN__
    // A room on the relay, for players who can't reach each other directly.
    if(net_room_supported() && net_room_relay_configured()) {
        component *room = button_create("HOST A ROOM", "Make a room on the relay for an opponent to join by its code.",
                                        false, false, menu_net_room, s);
        component_set_id(room, NETWORK_ROOM_BUTTON_ID);
        menu_attach(menu, room);
    }
#endif

    component *config = button_create("CONFIGURATION", "Configure network options.", false, false, menu_net_config, s);
    menu_attach(menu, config);

    menu_attach(menu, button_create("DONE", "Return to main menu.", false, false, menu_net_done, NULL));
    return menu;
}
