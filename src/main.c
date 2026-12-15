#include "controller/joystick.h"
#include "engine.h"
#include "game/game_state.h"
#include "game/utils/net_vnet.h"
#include "game/utils/settings.h"
#include "game/utils/version.h"
#include "platform/time.h"
#include "resources/resource_files.h"
#include "resources/resource_paths.h"
#include "resources/sgmanager.h"
#include "utils/allocator.h"
#include "utils/c_array_util.h"
#include "utils/c_string_util.h"
#include "utils/log.h"
#include "utils/msgbox.h"
#include "utils/random.h"

#include <assert.h>
#include <enet/enet.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

#if defined(USE_ARGTABLE)
#include <argtable3.h>
#endif

#ifndef SHA1_HASH
static const char *git_sha1_hash = "";
#else
static const char *git_sha1_hash = SHA1_HASH;
#endif

// How far main() got, for main_close(): each stage includes the ones before it.
typedef enum main_stage
{
    STAGE_ARGS,     // arguments parsed
    STAGE_LOG,      // log open
    STAGE_SETTINGS, // settings loaded
    STAGE_TIME,     // timers
    STAGE_JOYSTICK, // joysticks
    STAGE_ENET,     // enet
    STAGE_ENGINE,   // engine initialized
} main_stage;

// What main() frees on its way out. File-level, because the browser build
// finishes after main() has returned (main_browser_done).
static char *ip = NULL;
static char *lobbyaddr = NULL;
static char *oldlobbyaddr = NULL;
static char *relayaddr = NULL;
static char *trace_file = NULL;
static engine_init_flags init_flags;
#if defined(USE_ARGTABLE)
static void *argtable[21];
#endif

static void main_close(main_stage stage) {
    if(stage >= STAGE_ENGINE) {
        engine_close();
    }
    if(stage >= STAGE_ENET) {
        net_room_shutdown();
        enet_deinitialize();
    }
    if(stage >= STAGE_JOYSTICK) {
        joystick_close();
    }
    if(stage >= STAGE_TIME) {
        time_close();
    }
    if(stage >= STAGE_SETTINGS) {
        if(oldlobbyaddr) {
            // we probably don't want to save this override
            settings_get()->net.net_lobby_address = oldlobbyaddr;
        }
        settings_save();
        settings_free();
    }
    if(stage >= STAGE_LOG) {
        log_info("Exit.");
        log_close();
    }
    omf_free(init_flags.rec_files);
    if(init_flags.rec_file_descriptions) {
        for(unsigned i = 0; i < init_flags.playback; i++) {
            str_free(&init_flags.rec_file_descriptions[i]);
        }
        omf_free(init_flags.rec_file_descriptions);
    }
    omf_free(ip);
    omf_free(lobbyaddr);
    omf_free(relayaddr);
    omf_free(trace_file);
#if defined(USE_ARGTABLE)
    arg_freetable(argtable, N_ELEMENTS(argtable));
#endif
}

#if defined(__EMSCRIPTEN__) && !defined(OMF_WASM_HEADLESS)
// The game has ended in the browser: close everything as main() does natively,
// then exit, which the page sees (Module.onExit, web/page.js).
static void main_browser_done(void) {
    main_close(STAGE_ENGINE);
    exit(0);
}
#endif

int main(int argc, char *argv[]) {
    // Set up initial state for misc things
    int retval = 1;
    main_stage stage = STAGE_ARGS;
    unsigned short connect_port = 0;
    unsigned short listen_port = 0;

    memset(&init_flags, 0, sizeof(init_flags));
    init_flags.speed = -1;

#if defined(USE_ARGTABLE)
    struct arg_lit *help = arg_lit0("h", "help", "print this help and exit");
    struct arg_lit *vers = arg_lit0("v", "version", "print version information and exit");
    struct arg_lit *listen = arg_lit0("l", "listen", "Start a network game server");
    struct arg_lit *lobby = arg_lit0(NULL, "lobby", "Enter network game lobby");
    struct arg_str *lobbyarg =
        arg_str0(NULL, "lobby-addr", "<lobby server>", "Use <lobby server> as the lobby address to connect to");
    struct arg_str *connect =
        arg_str0("c", "connect", "<host>", "Connect to a remote game (room:CODE joins a room on the relay)");
    struct arg_str *relay = arg_str0(NULL, "relay", "<host:port>",
                                     "Use the vnet relay at <host:port> for rooms; with --listen, host a room");
    struct arg_str *force_audio_backend =
        arg_str0(NULL, "force-audio-backend", "<force-audio-backend>", "Force an audio backend to use");
    struct arg_str *force_renderer = arg_str0(NULL, "force-renderer", "<force-renderer>", "Force a renderer to use");
    struct arg_str *trace = arg_str0("t", "trace", "<file>", "Trace netplay events to file");
    struct arg_int *port = arg_int0("p", "port", "<port>", "Port to connect or listen (default: 2097)");
    struct arg_file *play = arg_filen("P", "play", "<file>", 0, 999, "Play an existing recfile");
    struct arg_file *play_description = arg_filen(NULL, "play-description", "<description>", 0, 999,
                                                  "Descriptions for the played recfiles (for rectests)");
    struct arg_file *rec = arg_file0("R", "rec", "<file>", "Record a new recfile");
    struct arg_lit *warp = arg_lit0(NULL, "warp", "run the game at warp speed");
    struct arg_int *speed = arg_int0(NULL, "speed", "<speed>", "game speed to use: 1-10");
    struct arg_str *log_level = arg_str0(NULL, "log-level", "<level>", "Log level (TRACE, DEBUG, INFO, WARN, ERROR)");
    struct arg_str *trace_channels = arg_str0(NULL, "log-trace", "<channels>",
                                              "Comma-separated log channels to enable "
                                              "(ai,rec)");
    struct arg_int *snapshot = arg_intn(NULL, "snapshot", "<frame>", 0, MAX_SNAPSHOTS,
                                        "Save a screenshot of frame <frame> (fixed time steps; quits after the last)");
    struct arg_int *seed =
        arg_int0(NULL, "seed", "<n>", "Start the random numbers from <n>, not the clock (for comparing runs)");
    struct arg_end *end = arg_end(30);
    void *const args[] = {
        help, vers, listen,           lobby, lobbyarg, connect, relay,     force_audio_backend, force_renderer, trace,
        port, play, play_description, rec,   warp,     speed,   log_level, trace_channels,      snapshot,       seed,
        end};
    static_assert(sizeof(args) == sizeof(argtable), "argtable has room for every argument");
    memcpy(argtable, args, sizeof(argtable));
    const char *progname = "openomf";

    // Make sure everything got allocated
    if(arg_nullcheck(argtable) != 0) {
        fprintf(stderr, "Error: insufficient memory\n");
        err_msgbox("Error: insufficient memory");
        return 1;
    }

    // Parse arguments
    int nerrors = arg_parse(argc, argv, argtable);

    // Handle help & version
    if(help->count > 0) {
        fprintf(stderr, "Usage: %s", progname);
        arg_print_syntax(stderr, argtable, "\n");
        fprintf(stderr, "\nArguments:\n");
        arg_print_glossary(stderr, argtable, "%-25s %s\n");
        goto close;
    }
    if(vers->count > 0) {
        printf("OpenOMF v%s\n", get_version_string());
        printf("Source available at https://github.com/omf2097/ under MIT License\n");
        printf("(C) 2097 Tuomas Virtanen, Andrew Thompson, Hunter and others\n");
        goto close;
    }

    // Handle errors
    if(nerrors > 0) {
        arg_print_errors(stderr, end, progname);
        fprintf(stderr, "Try '%s --help' for more information.\n", progname);
        retval = 1;
        goto close;
    }

    if(lobbyarg->count > 0) {
        lobbyaddr = omf_strdup(lobbyarg->sval[0]);
    }
    if(relay->count > 0) {
#if defined(USE_VNET) && !defined(__EMSCRIPTEN__)
        relayaddr = omf_strdup(relay->sval[0]);
#else
        fprintf(stderr, "--relay: this build has no rooms on a UDP relay\n");
        goto close;
#endif
    }

    // Check other flags
    if(connect->count > 0) {
        init_flags.net_mode = NET_MODE_CLIENT;
        connect_port = 2097;
        ip = omf_strdup(connect->sval[0]);
        if(port->count > 0) {
            connect_port = port->ival[0] & 0xFFFF;
        }
    } else if(listen->count > 0) {
        // With a relay given here, the server is a room on it.
        init_flags.net_mode = relay->count > 0 ? NET_MODE_ROOM : NET_MODE_SERVER;
        listen_port = 2097;
    } else if(lobby->count > 0) {
        init_flags.net_mode = NET_MODE_LOBBY;
    } else if(play->count > 0) {
        if(play_description->count > 0 && play->count != play_description->count) {
            fprintf(stderr, "Mismatched number of --play and --play-description options provided!");
            goto close;
        }
        init_flags.playback = play->count;
        init_flags.rec_files = omf_calloc(play->count, sizeof(path));
        for(int i = 0; i < play->count; i++) {
            path_from_c(&init_flags.rec_files[i], play->filename[i]);
        }

        if(play_description->count > 0) {
            init_flags.rec_file_descriptions = omf_calloc(play_description->count, sizeof(str));
            for(int i = 0; i < play->count; i++) {
                str_from_c(&init_flags.rec_file_descriptions[i], play_description->filename[i]);
            }
        }
    }
    // A network game can be recorded too (each side records the match).
    if(rec->count > 0 && init_flags.playback == 0) {
        init_flags.record = 1;
        init_flags.rec_files = omf_malloc(1 * sizeof(path));
        path_from_c(&init_flags.rec_files[0], rec->filename[0]);
    }

    if(warp->count > 0) {
        init_flags.warpspeed = 1;
    }

    if(speed->count > 0) {
        init_flags.speed = speed->ival[0];
    }

    if(snapshot->count > 0 && init_flags.net_mode != NET_MODE_NONE) {
        fprintf(stderr, "--snapshot runs the game on fixed time steps: it cannot be used with a network game\n");
        goto close;
    }
    for(int i = 0; i < snapshot->count; i++) {
        if(snapshot->ival[i] < 1) {
            fprintf(stderr, "Invalid --snapshot frame %d\n", snapshot->ival[i]);
            goto close;
        }
        init_flags.snapshot_frames[i] = snapshot->ival[i];
    }
    init_flags.snapshot_count = snapshot->count;
    if(seed->count > 0) {
        init_flags.seed_given = true;
        init_flags.seed = (uint32_t)seed->ival[0];
    }

    if(force_renderer->count > 0) {
        strncpy_or_truncate(init_flags.force_renderer, force_renderer->sval[0], sizeof(init_flags.force_renderer));
        init_flags.exit_rec_on_assert_fail = strcmp(init_flags.force_renderer, "NULL") == 0;
    }
    if(force_audio_backend->count > 0) {
        strncpy_or_truncate(init_flags.force_audio_backend, force_audio_backend->sval[0],
                            sizeof(init_flags.force_audio_backend));
    }

    if(port->count > 0) {
        listen_port = port->ival[0] & 0xFFFF;
    }

    if(trace->count > 0) {
        trace_file = omf_strdup(trace->sval[0]);
    }
#endif // defined(USE_ARGTABLE)

    // Init log
    log_init();
    stage = STAGE_LOG;
#if defined(USE_COLORS)
    log_set_colors(true);
#else
    log_set_colors(false);
#endif
#if defined(DEBUGMODE)
    log_add_stderr(LOG_DEBUG, true);
    log_set_level(LOG_DEBUG);
#else
    log_set_level(LOG_INFO); // In release mode, drop debugs.
#if defined(__EMSCRIPTEN__)
    // In the browser the console is where the log can be read (web/page.js).
    log_add_stderr(LOG_INFO, false);
#endif
#endif

#if defined(USE_ARGTABLE)
    if(log_level->count > 0) {
        if(!is_log_level(log_level->sval[0])) {
            fprintf(stderr, "Invalid loging level value %s\n", log_level->sval[0]);
            retval = 1;
            goto close;
        }
        log_set_level(log_level_text_to_enum(log_level->sval[0], LOG_INFO));
    }
    if(trace_channels->count > 0) {
        log_set_channel_filter(log_channels_from_string(trace_channels->sval[0]));
    }
#endif // defined(USE_ARGTABLE)

    // Load file paths
    if(!resource_path_init()) {
        retval = 1;
        goto close;
    }
    resource_path_create_dirs();

    // Initialize logfile writing now that we have the directories.
    const path log_filename = get_log_filename();
    log_add_file(path_c(&log_filename), LOG_INFO);

    // Simple header
    log_info("Starting OpenOMF v%s", get_version_string());
    if(strlen(git_sha1_hash) > 0) {
        log_info("Git SHA1 hash: %s", git_sha1_hash);
    }

    // Random seed. Snapshots are compared between builds: give them the same one.
    rand_seed(init_flags.snapshot_count > 0 ? 0 : init_flags.seed_given ? init_flags.seed : (uint32_t)time(NULL));

    // Init config
    const path settings_filename = get_config_filename();
    if(settings_init(path_c(&settings_filename))) {
        err_msgbox("Failed to initialize settings file");
        log_error("Failed to initialize settings file");
        retval = 1;
        goto close;
    }
    settings_load();
    stage = STAGE_SETTINGS;

    // Network game override stuff
    if(ip) {
        log_debug("Connect IP overridden to %s", ip);
        omf_free(settings_get()->net.net_connect_ip);
        settings_get()->net.net_connect_ip = ip;
        // Set ip to NULL here since it will be freed by the settings.
        ip = NULL;
    }
    if(lobbyaddr) {
        log_debug("Lobby address overridden to %s", lobbyaddr);
        oldlobbyaddr = settings_get()->net.net_lobby_address;
        settings_get()->net.net_lobby_address = lobbyaddr;
    }
    if(relayaddr) {
        // Not through the settings: they are saved during the run as well.
        log_debug("Relay overridden to %s", relayaddr);
        net_room_set_relay_override(relayaddr);
    }

    if(trace_file) {
        omf_free(settings_get()->net.trace_file);
        settings_get()->net.trace_file = trace_file;
        trace_file = NULL;
    }
    if(connect_port > 0 && connect_port < 0xFFFF) {
        log_debug("Connect Port overridden to %u", connect_port & 0xFFFF);
        settings_get()->net.net_connect_port = connect_port;
    }
    if(listen_port > 0 && listen_port < 0xFFFF) {
        log_debug("Listen Port overridden to %u", listen_port & 0xFFFF);
        settings_get()->net.net_listen_port_start = listen_port;
    }

    if(!time_init()) {
        retval = 1;
        goto close;
    }
    stage = STAGE_TIME;

    if(!joystick_init()) {
        retval = 1;
        goto close;
    }
    stage = STAGE_JOYSTICK;

    // Init enet
    if(enet_initialize() != 0) {
        err_msgbox("Failed to initialize enet");
        retval = 1;
        goto close;
    }
    stage = STAGE_ENET;

    // Initialize engine
    if(engine_init(&init_flags)) {
        err_msgbox("Failed to initialize game engine: %s", log_last_error());
        retval = 1;
        goto close;
    }
    stage = STAGE_ENGINE;

    // Run
#if defined(__EMSCRIPTEN__) && !defined(OMF_WASM_HEADLESS)
    // Does not return: the frames run from the browser's event loop, and
    // main_browser_done() closes everything when the game ends.
    engine_run_browser(&init_flags, main_browser_done);
#else
    engine_run(&init_flags);
#endif
    retval = 0;

close:
    main_close(stage);
    return retval;
}
