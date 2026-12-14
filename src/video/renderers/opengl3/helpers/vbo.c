#include "video/renderers/opengl3/helpers/vbo.h"
#include "video/renderers/opengl3/helpers/bindings.h"
#include <stddef.h>

#ifdef __EMSCRIPTEN__
#include "utils/allocator.h"
#include "utils/log.h"
#include <assert.h>
#include <stdlib.h>

// WebGL 2 cannot map buffers. A mapped VBO is a CPU copy instead, uploaded
// with glBufferSubData on unmap. The renderer has one VBO (object_array.c).
#define VBO_SHADOWS 4
typedef struct vbo_shadow {
    GLuint id;
    GLsizeiptr size;
    void *data;
} vbo_shadow;
static vbo_shadow shadows[VBO_SHADOWS];

static vbo_shadow *find_shadow(GLuint id) {
    for(int i = 0; i < VBO_SHADOWS; i++) {
        if(shadows[i].data != NULL && shadows[i].id == id) {
            return &shadows[i];
        }
    }
    return NULL;
}
#endif

GLuint vbo_create(GLsizeiptr size) {
    GLuint id;
    glGenBuffers(1, &id);
    bindings_bind_vbo(id);
    glBufferData(GL_ARRAY_BUFFER, size, NULL, GL_DYNAMIC_DRAW);
#ifdef __EMSCRIPTEN__
    vbo_shadow *shadow = NULL;
    for(int i = 0; shadow == NULL && i < VBO_SHADOWS; i++) {
        if(shadows[i].data == NULL) {
            shadow = &shadows[i];
        }
    }
    if(shadow == NULL) {
        log_error("vbo_create: more than %d VBOs", VBO_SHADOWS);
        abort();
    }
    shadow->id = id;
    shadow->size = size;
    shadow->data = omf_calloc(1, size);
#endif
    return id;
}

void *vbo_map(GLuint id, GLsizei size) {
    bindings_bind_vbo(id);
#ifdef __EMSCRIPTEN__
    vbo_shadow *shadow = find_shadow(id);
    assert(shadow != NULL && size <= shadow->size);
    return shadow->data;
#else
    return glMapBufferRange(GL_ARRAY_BUFFER, 0, size,
                            GL_MAP_WRITE_BIT | GL_MAP_INVALIDATE_BUFFER_BIT | GL_MAP_FLUSH_EXPLICIT_BIT);
#endif
}

void vbo_unmap(GLuint id, GLsizei size) {
    bindings_bind_vbo(id);
#ifdef __EMSCRIPTEN__
    vbo_shadow *shadow = find_shadow(id);
    assert(shadow != NULL && size <= shadow->size);
    if(size > 0) {
        glBufferSubData(GL_ARRAY_BUFFER, 0, size, shadow->data);
    }
#else
    glFlushMappedBufferRange(GL_ARRAY_BUFFER, 0, size);
    glUnmapBuffer(GL_ARRAY_BUFFER);
#endif
}

void vbo_free(GLuint id) {
#ifdef __EMSCRIPTEN__
    vbo_shadow *shadow = find_shadow(id);
    if(shadow != NULL) {
        omf_free(shadow->data);
        shadow->id = 0;
        shadow->size = 0;
    }
#endif
    bindings_unbind_vbo(id);
    glDeleteBuffers(1, &id);
}
