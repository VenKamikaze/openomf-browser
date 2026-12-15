#ifndef ENGINE_H
#define ENGINE_H

#include "utils/path.h"
#include "utils/str.h"

// static tick duration, in ms
#define STATIC_TICKS 10

#define MAX_SNAPSHOTS 16

typedef struct engine_init_flags {
    unsigned int net_mode;
    unsigned int record;
    unsigned int playback;
    char force_renderer[16];
    char force_audio_backend[16];
    path *rec_files;
    str *rec_file_descriptions;
    int warpspeed;
    int speed;
    bool exit_rec_on_assert_fail;
    // --snapshot: frames to save a screenshot of (snapshot_<frame>.png in the
    // state directory). With any, every frame advances the game by one static
    // tick, so the pictures do not depend on the frame rate, and the game quits
    // after the last one.
    int snapshot_frames[MAX_SNAPSHOTS];
    int snapshot_count;
    // --seed: the random numbers start from seed instead of the clock (a REC
    // may still set its own), so that two runs or two builds can be compared.
    bool seed_given;
    uint32_t seed;
} engine_init_flags;

int engine_init(const engine_init_flags *init_flags); // Init window, audiodevice, etc.
void engine_run(const engine_init_flags *init_flags); // Run game
#ifdef __EMSCRIPTEN__
// Runs the game from the browser's event loop, one frame per animation frame.
// It does not return; done() is called once the game has ended.
void engine_run_browser(const engine_init_flags *init_flags, void (*done)(void));
#endif
void engine_close(void); // Kill window, audiodev

#endif // ENGINE_H
