#ifndef VBO_H
#define VBO_H

#include "video/renderers/opengl3/gl_include.h"

GLuint vbo_create(GLsizeiptr size);
void *vbo_map(GLuint id, GLsizei size);
void vbo_unmap(GLuint id, GLsizei size);
void vbo_free(GLuint id);

#endif // VBO_H
