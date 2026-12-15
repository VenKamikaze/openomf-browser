#include "utils/msgbox.h"
#include <SDL.h>
#include <stdarg.h>
#include <stdio.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>

// SDL's message box in the browser is alert(), which blocks the page and
// cannot be styled. Give the text to the page instead (Module.omfMessage,
// web/page.js), which shows it when the game stops.
// clang-format off
EM_JS(void, page_error_message, (const char *text), {
    if(typeof Module.omfMessage === 'function') {
        Module.omfMessage(UTF8ToString(text));
    }
})
// clang-format on
#endif

static char err_msgbox_buffer[1024];

void err_msgbox(const char *fmt, ...) {
    va_list args;
    va_list args_copy;
    va_start(args, fmt);
    va_copy(args_copy, args);
    vsnprintf(err_msgbox_buffer, sizeof(err_msgbox_buffer), fmt, args);
    va_end(args);
#ifdef __EMSCRIPTEN__
    page_error_message(err_msgbox_buffer);
    vfprintf(stderr, fmt, args_copy);
    fprintf(stderr, "\n");
    va_end(args_copy);
    return;
#endif
    if(SDL_ShowSimpleMessageBox(SDL_MESSAGEBOX_ERROR, "Error", err_msgbox_buffer, NULL) != 0) {
        // if the message box failed, fallback to fprintf
        vfprintf(stderr, fmt, args_copy);
        fprintf(stderr, "... Exiting\n");
    }
    va_end(args_copy);
}
