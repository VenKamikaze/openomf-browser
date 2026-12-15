#ifndef FBO_H
#define FBO_H

#include "video/renderers/opengl3/gl_include.h"

GLuint fbo_create(GLuint texture_id);
void fbo_free(GLuint id);

#endif // FBO_H
