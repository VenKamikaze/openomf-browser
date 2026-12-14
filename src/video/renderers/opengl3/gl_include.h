#ifndef GL_INCLUDE_H
#define GL_INCLUDE_H

// The OpenGL API for the opengl3 renderer: libepoxy on desktop builds,
// Emscripten's OpenGL ES 3.0 (WebGL 2) headers in the browser build.

#ifdef __EMSCRIPTEN__

#include <GLES3/gl3.h>

// Not in OpenGL ES 3.0; Emscripten maps it to WEBGL_multi_draw. Only call it
// where that extension is enabled (see object_array.c).
void glMultiDrawArrays(GLenum mode, const GLint *first, const GLsizei *count, GLsizei drawcount);

#else

#include <epoxy/gl.h>

#endif

#endif // GL_INCLUDE_H
