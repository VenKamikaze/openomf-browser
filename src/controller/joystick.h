#ifndef JOYSTICK_H
#define JOYSTICK_H

#include "controller/controller.h"
#include <SDL.h>

typedef struct {
    int x_axis;
    int y_axis;
    int dpad[4];
    int punch;
    int kick;
    int escape;
} joystick_keys;

typedef struct {
    SDL_GameController *joy;
    SDL_Haptic *haptic;
    joystick_keys *keys;
    int rumble;
} joystick;

int joystick_create(controller *ctrl, int joystick_id);
void joystick_free(controller *ctrl);

int joystick_count(void);
int joystick_nth_id(int n);
int joystick_name_to_id(const char *name, int offset);
int joystick_offset(int id, const char *name);

bool joystick_init(void);
void joystick_close(void);
void joystick_menu_poll_all(controller *menu_ctrl, ctrl_event **ev);
// The pad that last moved or pressed something in a menu, unless a key was used in a menu since: its name and its
// offset among pads of that name, as the settings keep them (joy_name1, joy_offset1). false if there is none.
bool joystick_menu_pad(const char **name, int *offset);
// A key was used in a menu: joystick_menu_pad has no pad until a pad is used again.
void joystick_menu_keyboard_used(void);
// The pad behind a controller made by joystick_create, or NULL (another kind, or no pad could be opened).
SDL_GameController *joystick_controller_pad(controller *ctrl);
// The menus' pad itself (see joystick_menu_pad), or NULL.
SDL_GameController *joystick_menu_pad_ref(void);
// A connected gamepad other than `not_this` (NULL: any), as the name and offset _setup_joystick takes.
bool joystick_other_pad(SDL_GameController *not_this, const char **name, int *offset);
void joystick_deviceadded(int sdl_joystick_index);
void joystick_deviceremoved(int sdl_joystick_instance_id);

#endif // JOYSTICK_H
