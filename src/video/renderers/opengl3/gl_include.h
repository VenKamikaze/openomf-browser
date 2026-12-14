#ifndef GL_INCLUDE_H
#define GL_INCLUDE_H

// The OpenGL API for the opengl3 renderer: libepoxy on desktop builds,
// Emscripten's OpenGL ES 3.0 (WebGL 2) headers in the browser build.

#ifdef __EMSCRIPTEN__

#include <GLES3/gl3.h>

// Stopgaps that only let the browser build compile and link; the WebGL 2
// renderer work replaces each use (doc/browser-port/PLAN.md, D4 and C3).

// 16-bit normalized formats are not in OpenGL ES 3.0 (EXT_texture_norm16).
#ifndef GL_RGBA16
#define GL_RGBA16 0x805B
#endif

// Not in OpenGL ES 3.0; Emscripten maps it to WEBGL_multi_draw.
void glMultiDrawArrays(GLenum mode, const GLint *first, const GLsizei *count, GLsizei drawcount);

#else

#include <epoxy/gl.h>

#endif

#endif // GL_INCLUDE_H
