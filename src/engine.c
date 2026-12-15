#include "engine.h"
#include "audio/audio.h"
#include "console/console.h"
#include "controller/controller.h"
#include "formats/altpal.h"
#include "formats/rec.h"
#include "game/game_player.h"
#include "game/game_state.h"
#include "game/gui/osd/osd.h"
#include "game/utils/net_vnet.h"
#include "game/utils/settings.h"
#include "platform/time.h"
#include "platform/web.h"
#include "resources/languages.h"
#include "resources/modmanager.h"
#include "resources/resource_files.h"
#include "resources/resource_paths.h"
#include "resources/sounds_loader.h"
#include "utils/allocator.h"
#include "utils/log.h"
#include "utils/miscmath.h"
#include "utils/png_writer.h"
#include "utils/time_fmt.h"
#include "video/vga_state.h"
#include "video/video.h"
#include <SDL.h>
#include <stdio.h>
#include <string.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#include <emscripten/eventloop.h>
#endif

#define MAX_TICKS_PER_FRAME 10
#define TICK_EXPIRY_MS 100

static int run = 0;
static int start_timeout = 30;
static int enable_screen_updates = 1;
static int debug_palette_number = 0;

#ifndef __EMSCRIPTEN__
// Used by hotkey. In the browser the page owns full screen (web/page.js takes F11 and Alt+Enter before SDL sees them).
static void toggle_fullscreen(void) {
    video_mode mode = *video_get_mode();
    mode.fs_mode = mode.fs_mode == FULLSCREEN_OFF ? FULLSCREEN_BORDERLESS : FULLSCREEN_OFF;
    if(video_reinit(&mode)) {
        settings_get()->video.fs_mode = mode.fs_mode;
    }
}

static bool is_fullscreen_hotkey(const SDL_KeyboardEvent *key) {
    if(key->keysym.sym == SDLK_F11) {
        return true;
    }
    const bool is_enter = key->keysym.sym == SDLK_RETURN || key->keysym.sym == SDLK_KP_ENTER;
    const bool is_alt = key->keysym.mod & KMOD_ALT;
    return is_enter && is_alt;
}
#endif

int engine_init(const engine_init_flags *init_flags) {
    const settings *setting = settings_get();

    const video_mode mode = video_mode_from_settings(&setting->video);
    const int frequency = setting->sound.sample_rate;
    const int resampler = setting->sound.music_resampler;
    const bool mono = setting->sound.music_mono;
    const float music_volume = setting->sound.music_vol / 10.0;
    const float sound_volume = setting->sound.sound_vol / 10.0;
    const char *player = setting->sound.player;
    const char *renderer = setting->video.renderer;

    if(strlen(init_flags->force_audio_backend) > 0) {
        player = init_flags->force_audio_backend;
    }
    if(strlen(init_flags->force_renderer) > 0) {
        renderer = init_flags->force_renderer;
    }

    // Initialize everything.
    video_scan_renderers();
    audio_scan_backends();
    if(!video_init(renderer, &mode)) {
        goto exit_0;
    }
    if(!audio_init(player, frequency, mono, resampler, music_volume, sound_volume)) {
        goto exit_1;
    }
    if(!sounds_loader_init()) {
        goto exit_2;
    }
    if(!lang_init()) {
        goto exit_3;
    }
    if(!fonts_init()) {
        goto exit_4;
    }
    if(altpals_init()) {
        goto exit_5;
    }
    if(!console_init()) {
        goto exit_6;
    }
    if(!osd_init()) {
        goto exit_7;
    }
    if(!modmanager_init()) {
        goto exit_8;
    }
    vga_state_init();

    // Return successfully
    run = 1;
    log_info("Engine initialization successful.");
    return 0;

    // If something failed, close in correct order
exit_8:
    osd_close();
exit_7:
    console_close();
exit_6:
    altpals_close();
exit_5:
    fonts_close();
exit_4:
    lang_close();
exit_3:
    sounds_loader_close();
exit_2:
    audio_close();
exit_1:
    video_close();
exit_0:
    return 1;
}

static void engine_check_and_replace_game_state(game_state **_gs) {
    game_state *old_gs = *_gs;
    if(old_gs->new_state) {
        // somebody wants to replace the game state
        game_state *new_gs = old_gs->new_state;
        *_gs = new_gs;
        game_state_free(old_gs);
        omf_free(old_gs);

        // apply palette transforms
        game_state_palette_transform(new_gs);
        vga_state_render();
    }
}

void save_screenshot(const irect *r, unsigned char *data, bool flip) {
    char *time = format_time();
    path filename = get_screenshot_filename(time);
    if(write_rgb_png(&filename, r->w, r->h, data, false, flip)) {
        log_info("Got a screenshot: %s", path_c(&filename));
    } else {
        log_error("Screenshot write operation failed (%s)", path_c(&filename));
    }
    omf_free(time);
}

// The name of the next --snapshot picture (set when one is scheduled).
static char snapshot_name[32];

static void save_snapshot(const irect *r, unsigned char *data, bool flip) {
    path filename = get_state_dir();
    path_append(&filename, snapshot_name);
    if(write_rgb_png(&filename, r->w, r->h, data, false, flip)) {
        log_info("Got a snapshot: %s", path_c(&filename));
    } else {
        log_error("Snapshot write operation failed (%s)", path_c(&filename));
    }
}

void save_palette_shot(void) {
    char *time = format_time();
    char *filename = omf_malloc(256);
    snprintf(filename, 256, "debug_palette_%s_%d.png", time, debug_palette_number++);
    path tmp;
    path_from_c(&tmp, filename);
    vga_state_debug_screenshot(&tmp);
    log_info("Palette saved: %s", path_c(&tmp));
    omf_free(filename);
    omf_free(time);
}

void save_rec(game_state *gs) {
    char *time = format_time();
    path filename = get_snapshot_rec_filename(time);
    sd_rec_finish(gs->rec, gs->tick);
    sd_rec_save(gs->rec, &filename);
    log_info("REC saved: %s", path_c(&filename));
    omf_free(time);
}

// The state of the game loop between two frames. Natively engine_run() runs
// the frames in a loop; the browser build runs one per animation frame.
typedef struct engine_loop {
    const engine_init_flags *init_flags;
    game_state *gs;
    bool game_started; // gs was created: the game log has begun
    int debugger_proceed;
    // if mouse_visible_ticks <= 0, hide mouse
    uint64_t mouse_visible_ticks;
    uint64_t frame_start;
    int dynamic_wait;
    int static_wait;
    int frame;          // frames run so far, the countdown's included (for --snapshot)
    int snapshots_left; // --snapshot frames not reached yet
} engine_loop;

static void engine_loop_begin(engine_loop *l, const engine_init_flags *init_flags) {
    memset(l, 0, sizeof(*l));
    l->init_flags = init_flags;
    l->mouse_visible_ticks = 1000;
    l->snapshots_left = init_flags->snapshot_count;

    log_info(" --- BEGIN GAME LOG ---");

    // Game start timeout.
    // Wait a moment so that people are mentally prepared
    // (with the recording software on) for the game to start :)
    if(!settings_get()->video.crossfade_on) {
        start_timeout = 0;
    }
}

// The startup countdown: a few empty frames. Returns false on quit.
static bool engine_countdown_frame(void) {
    SDL_Event e;
    start_timeout--;
    while(SDL_PollEvent(&e)) {
        if(e.type == SDL_QUIT) {
            return false;
        }
    }
    unsigned framebuffer_options = 0;
    video_render_prepare(framebuffer_options);
    video_render_finish();
    return true;
}

// Creates the game state after the countdown. Returns false on failure.
static bool engine_start_game(engine_loop *l) {
    // apply volume settings
    audio_set_sound_volume(settings_get()->sound.sound_vol / 10.0f);

    // Set up game
    l->gs = omf_calloc(1, sizeof(game_state));
    if(game_state_create(l->gs, l->init_flags)) {
        game_state_free(l->gs);
        omf_free(l->gs);
        return false;
    }
    l->game_started = true;

    // Game loop
    l->frame_start = time_ms(); // Set game tick timer
    l->dynamic_wait = 0;
    l->static_wait = 0;
    return true;
}

// Schedules the --snapshot picture of this frame, if one is asked for.
// Returns false once the last one has been taken (the game then ends).
static bool engine_snapshot_frame(engine_loop *l) {
    if(l->init_flags->snapshot_count == 0) {
        return true;
    }
    if(l->snapshots_left == 0) {
        return false;
    }
    l->frame++;
    bool wanted = false;
    for(int i = 0; i < l->init_flags->snapshot_count; i++) {
        if(l->init_flags->snapshot_frames[i] == l->frame) {
            wanted = true;
            l->snapshots_left--; // every time it is given, so that a frame given twice still ends the run
        }
    }
    if(wanted) {
        snprintf(snapshot_name, sizeof(snapshot_name), "snapshot_%d.png", l->frame);
        video_schedule_screenshot(save_snapshot);
    }
    return true;
}

// The time the frame advances the game by: the clock's, or one static tick
// with --snapshot.
static uint64_t engine_frame_dt(engine_loop *l) {
    uint64_t frame_dt = time_ms() - l->frame_start;
    l->frame_start = time_ms();
    return l->init_flags->snapshot_count > 0 ? STATIC_TICKS : frame_dt;
}

// Runs one frame: events, the ticks that are due, rendering. Returns false
// when the game has ended (quit, or the game state stopped running).
static bool engine_frame(engine_loop *l) {
    SDL_Event e;

    if(!engine_snapshot_frame(l)) {
        return false;
    }

    if(start_timeout > 0) {
        return engine_countdown_frame();
    }
    if(!l->game_started && !engine_start_game(l)) {
        return false;
    }
    if(!(run && game_state_is_running(l->gs))) {
        return false;
    }

    // A room on the relay: entered, ready, failed (game/utils/net_vnet.h).
    net_room_tick();

    // Handle events
    while(SDL_PollEvent(&e)) {
        // Handle other events
        switch(e.type) {
            case SDL_QUIT:
                run = 0;
                break;
            case SDL_KEYDOWN:
#ifndef __EMSCRIPTEN__
                if(is_fullscreen_hotkey(&e.key)) {
                    if(!e.key.repeat) {
                        toggle_fullscreen();
                    }
                    continue; // Eat event so that ALT+ENTER does not show up as punch.
                }
#endif
                if(e.key.keysym.sym == SDLK_F1) {
                    video_schedule_screenshot(save_screenshot);
                }
                if(e.key.keysym.sym == SDLK_F2) {
                    save_palette_shot();
                }
                if(e.key.keysym.sym == SDLK_F3) {
                    if(l->gs->rec) {
                        save_rec(l->gs);
                    }
                }
                if(e.key.keysym.sym == SDLK_F9) {
                    video_draw_atlas(true);
                }
                if(e.key.keysym.sym == SDLK_F10) {
                    video_draw_atlas(false);
                }
                if(e.key.keysym.sym == SDLK_F5) {
                    l->gs->visual_debugger = !l->gs->visual_debugger;
                }
                if(l->gs->visual_debugger && !console_window_is_open() && e.key.keysym.sym == SDLK_SPACE) {
                    l->dynamic_wait += 20;
                    l->static_wait += 20;
                } else if(l->gs->visual_debugger && !console_window_is_open() &&
                          (e.key.keysym.sym >= SDLK_1 && e.key.keysym.sym <= SDLK_9)) {
                    l->debugger_proceed = 1 + e.key.keysym.sym - SDLK_1;
                }
                if(!console_window_is_open() && e.key.keysym.sym == SDLK_BACKSPACE) {
                    if(game_state_get_player(l->gs, 0)->ctrl->type == CTRL_TYPE_REC) {
                        controller_rewind(game_state_get_player(l->gs, 0)->ctrl);
                        controller_rewind(game_state_get_player(l->gs, 1)->ctrl);
                        // check if we need to replace the game state
                        engine_check_and_replace_game_state(&l->gs);
                        l->gs->visual_debugger = true;
                    }
                }
                if(e.key.keysym.sym == SDLK_F6) {
                    l->gs->debugger_render = !l->gs->debugger_render;
                }
                break;
            case SDL_JOYDEVICEADDED:
                joystick_deviceadded(e.jdevice.which);
                break;
            case SDL_JOYDEVICEREMOVED:
                joystick_deviceremoved(e.jdevice.which);
                break;
            case SDL_MOUSEMOTION:
                l->mouse_visible_ticks = 1000;
                SDL_ShowCursor(1);
                break;
            case SDL_WINDOWEVENT:
                switch(e.window.event) {
                    case SDL_WINDOWEVENT_MINIMIZED:
                        log_debug("MINIMIZED");
                        enable_screen_updates = 0;
                        break;
                    case SDL_WINDOWEVENT_HIDDEN:
                        log_debug("HIDDEN");
                        enable_screen_updates = 0;
                        break;
                    case SDL_WINDOWEVENT_MAXIMIZED:
                        log_debug("MAXIMIZED");
                        enable_screen_updates = 1;
                        break;
                    case SDL_WINDOWEVENT_RESTORED:
                        log_debug("RESTORED");
                        enable_screen_updates = 1;
                        break;
                    case SDL_WINDOWEVENT_SHOWN:
                        enable_screen_updates = 1;
                        log_debug("SHOWN");
                        break;
                }
                break;
        }

        // Console events
        if(e.type == SDL_KEYDOWN) {
            if(console_window_is_open() &&
               (e.key.keysym.scancode == SDL_SCANCODE_GRAVE || e.key.keysym.sym == SDLK_BACKQUOTE ||
                e.key.keysym.sym == SDLK_TAB || e.key.keysym.sym == SDLK_ESCAPE)) {
                console_window_close();
                continue;
            } else if(e.key.keysym.sym == SDLK_TAB || e.key.keysym.sym == SDLK_BACKQUOTE ||
                      e.key.keysym.scancode == SDL_SCANCODE_GRAVE) {
                console_window_open();
                continue;
            }
        }

        // If console windows is open, pass events to console.
        // Otherwise to the objects.
        if(console_window_is_open()) {
            console_event(l->gs, &e);
        } else {
            game_state_handle_event(l->gs, &e);
        }
    }

    // hide mouse after n ticks
    if(l->mouse_visible_ticks > 0) {
        l->mouse_visible_ticks -= time_ms() - l->frame_start;
        if(l->mouse_visible_ticks <= 0) {
            SDL_ShowCursor(0);
        }
    }

    // Render scene
    uint64_t frame_dt = engine_frame_dt(l);
    if(l->gs->visual_debugger) {
        l->dynamic_wait = 0;
        l->static_wait = 0;
        console_tick(l->gs);
    } else {
        l->dynamic_wait += frame_dt;
        l->static_wait += frame_dt;
    }

    // drop ticks if it's been too long since they were due
    l->dynamic_wait = min2(l->dynamic_wait, TICK_EXPIRY_MS);
    l->static_wait = min2(l->static_wait, TICK_EXPIRY_MS);

    // In warp mode, allow more ticks to happen per vsync period.
    bool has_dynamic = true;
    bool has_static = true;
    int tick_limit = MAX_TICKS_PER_FRAME;
    do {
        int dyntick_ms = game_state_ms_per_dyntick(l->gs);
        if(l->debugger_proceed > 0) {
            l->dynamic_wait += dyntick_ms;
            l->static_wait += STATIC_TICKS;
            l->debugger_proceed--;
        }

        // Tick static features. This is a fixed with-rate tick, and is meant for running things
        // that are not dependent on game speed (such as menus).
        has_static = l->static_wait >= STATIC_TICKS;
        if(has_static) {
            game_state_static_tick(l->gs, false);
            // check if we need to replace the game state
            engine_check_and_replace_game_state(&l->gs);
            console_tick(l->gs);
            osd_tick();
            l->static_wait -= STATIC_TICKS;
        }

        // Tick dynamic features. This is a dynamically changing tick, and it depends on things such as
        // hit-pause, hit slowdown and game-speed slider. It is meant for ticking everything that has to do
        // with the actual gameplay stuff.
        has_dynamic = l->dynamic_wait >= dyntick_ms;
        if(has_dynamic) {
            game_state_dynamic_tick(l->gs, false);
            // check if we need to replace the game state
            engine_check_and_replace_game_state(&l->gs);
            l->dynamic_wait -= dyntick_ms;
            if(l->gs->delay > 0) {
                log_debug("applying delay %d", l->gs->delay);
#ifndef __EMSCRIPTEN__
                time_sleep_ms(4);
#endif
                l->gs->delay--;
                l->dynamic_wait -= 4;
            }
        }

        // Ensure any pending palette changes are handled after any ticks are made.
        if(has_dynamic || has_static) {
            game_state_palette_transform(l->gs);
            vga_state_render();
        }
    } while(tick_limit-- && (has_dynamic || has_static));

    // Do the actual video rendering jobs
    // (--snapshot draws every frame, so that a hidden window cannot skip one;
    // a hidden tab's passes draw nothing: platform/web.c)
    if((enable_screen_updates || l->init_flags->snapshot_count > 0) && !web_hidden_pass()) {
        video_render_prepare(game_state_get_framebuffer_options(l->gs));
        game_state_render(l->gs);
        if(l->gs->debugger_render) {
            game_state_debug(l->gs);
        }
        osd_render();
        console_render();
        video_render_finish();
    } else {
        // If screen updates are disabled, then wait (in the browser, the next
        // animation frame is the wait)
#ifndef __EMSCRIPTEN__
        time_sleep_ms(1);
#endif
    }
    return true;
}

static void engine_loop_end(engine_loop *l) {
    if(!l->game_started) {
        return;
    }
    // Free scene object
    game_state_free(l->gs);
    omf_free(l->gs);

    log_info(" --- END GAME LOG ---");
}

void engine_run(const engine_init_flags *init_flags) {
    engine_loop l;
    engine_loop_begin(&l, init_flags);
    while(engine_frame(&l)) {
    }
    engine_loop_end(&l);
}

#ifdef __EMSCRIPTEN__
static engine_loop browser_loop;
static void (*browser_loop_done)(void);
static bool browser_loop_ended;

static void engine_browser_frame(void *arg) {
    engine_loop *l = arg;
    if(browser_loop_ended) {
        return;
    }
    if(!engine_frame(l)) {
        browser_loop_ended = true;
        emscripten_cancel_main_loop();
        engine_loop_end(l);
        browser_loop_done();
    }
}

#ifndef OMF_WASM_HEADLESS
// A pass of a hidden tab (platform/web.c): one frame that draws nothing, if a
// network game is under way or being started (the start-up countdown and the
// game's start included: a tab hidden right after the click still gets there).
// 1 if it ran.
EMSCRIPTEN_KEEPALIVE int engine_web_hidden_pass(void) {
    if(browser_loop_ended || !web_net_game(net_room_active())) {
        return 0;
    }
    web_set_hidden_pass(true);
    engine_browser_frame(&browser_loop);
    web_set_hidden_pass(false);
    return 1;
}
#endif

void engine_run_browser(const engine_init_flags *init_flags, void (*done)(void)) {
    browser_loop_done = done;
    engine_loop_begin(&browser_loop, init_flags);
#ifndef OMF_WASM_HEADLESS
    web_init();
#endif
    // One frame per animation frame. This does not return: main() ends here
    // and the frames run from the browser's event loop. --snapshot frames do
    // not depend on the clock: run them as fast as they go.
    if(init_flags->snapshot_count > 0) {
        emscripten_set_main_loop_arg(engine_browser_frame, &browser_loop, 0, false);
        emscripten_set_main_loop_timing(EM_TIMING_SETIMMEDIATE, 0);
        emscripten_unwind_to_js_event_loop();
    }
    emscripten_set_main_loop_arg(engine_browser_frame, &browser_loop, 0, true);
}
#endif

void engine_close(void) {
    osd_close();
    console_close();
    altpals_close();
    fonts_close();
    lang_close();
    sounds_loader_close();
    audio_close();
    video_close();
    vga_state_close();
    modmanager_shutdown();
    log_info("Engine deinit successful.");
}
