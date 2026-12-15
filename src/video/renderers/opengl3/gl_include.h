#ifndef GL_INCLUDE_H
#define GL_INCLUDE_H

// The OpenGL API for the opengl3 renderer: libepoxy on desktop builds,
// Emscripten's OpenGL ES 3.0 (WebGL 2) headers in the browser build.

#ifdef __EMSCRIPTEN__

#include <GLES3/gl3.h>

#else

#include <epoxy/gl.h>

#endif

#endif // GL_INCLUDE_H
