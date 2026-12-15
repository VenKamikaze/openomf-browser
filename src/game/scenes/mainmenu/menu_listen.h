#ifndef MENU_LISTEN_H
#define MENU_LISTEN_H

#include "game/gui/component.h"
#include "game/protos/scene.h"

#include <stdbool.h>

// Waits for an opponent: on an IP port, or (room) in a new room on the vnet
// relay (game/utils/net_vnet.h), showing its code.
component *menu_listen_create(scene *s, bool room);

#endif // MENU_LISTEN_H
