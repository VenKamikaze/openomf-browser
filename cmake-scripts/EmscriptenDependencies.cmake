# EmscriptenDependencies.cmake
# The browser build's replacement for the find_package part of
# Dependencies.cmake: the same openomf:: targets, from
#  - Emscripten's sdl2 port (-sUSE_SDL=2) for SDL2,
#  - the static libraries scripts/fetch-deps.sh builds into OMF_WASM_PREFIX
#    for SDL2_mixer, libxmp, libconfuse, libpng and zlib,
#  - Emscripten's own OpenGL ES 3.0 (WebGL 2) instead of libepoxy.
# ENet and vnet come from VendoredNet.cmake, as natively with USE_VNET.

set(OMF_WASM_PREFIX "${CMAKE_SOURCE_DIR}/build-deps/wasm-prefix" CACHE PATH
    "Where scripts/fetch-deps.sh installed the browser build's libraries")

function(omf_wasm_library TARGET LIBNAME)
    set(LIB "${OMF_WASM_PREFIX}/lib/lib${LIBNAME}.a")
    if(NOT EXISTS "${LIB}")
        message(FATAL_ERROR "${LIB} not found: run scripts/fetch-deps.sh (or set OMF_WASM_PREFIX)")
    endif()
    add_library(${TARGET} STATIC IMPORTED)
    set_target_properties(${TARGET} PROPERTIES
        IMPORTED_LOCATION "${LIB}"
        INTERFACE_INCLUDE_DIRECTORIES "${OMF_WASM_PREFIX}/include")
endfunction()

# Emscripten's sdl2 port comes from the SDL 2 checkout scripts/setup-emsdk.sh
# made (EMCC_LOCAL_PORTS, set by build-deps/env.sh): without it, emcc
# downloads a GitHub archive. The value seen at configure time is kept and
# passed to every compile and link, so that a build started from a shell
# without env.sh (an IDE, or CMake re-running itself) uses it too; a
# configure with env.sh sourced takes its current value.
set(OMF_EMCC_LOCAL_PORTS "" CACHE STRING
    "EMCC_LOCAL_PORTS for every emcc call (scripts/setup-emsdk.sh writes it to build-deps/env.sh)")
if(DEFINED ENV{EMCC_LOCAL_PORTS} AND NOT "$ENV{EMCC_LOCAL_PORTS}" STREQUAL "${OMF_EMCC_LOCAL_PORTS}")
    set(OMF_EMCC_LOCAL_PORTS "$ENV{EMCC_LOCAL_PORTS}" CACHE STRING "" FORCE)
endif()
if(OMF_EMCC_LOCAL_PORTS)
    set(CMAKE_C_COMPILER_LAUNCHER
        "${CMAKE_COMMAND}" -E env "EMCC_LOCAL_PORTS=${OMF_EMCC_LOCAL_PORTS}" ${CMAKE_C_COMPILER_LAUNCHER})
    set(CMAKE_C_LINKER_LAUNCHER
        "${CMAKE_COMMAND}" -E env "EMCC_LOCAL_PORTS=${OMF_EMCC_LOCAL_PORTS}" ${CMAKE_C_LINKER_LAUNCHER})
else()
    message(WARNING "EMCC_LOCAL_PORTS is not set (source build-deps/env.sh): emcc will download "
        "Emscripten's sdl2 port from GitHub")
endif()

# SDL2: the port's headers are <SDL.h> through -isystem .../include/SDL2.
# SDL2main has nothing to do in the browser.
add_library(openomf::SDL2 INTERFACE IMPORTED)
target_compile_options(openomf::SDL2 INTERFACE -sUSE_SDL=2)
target_link_options(openomf::SDL2 INTERFACE -sUSE_SDL=2)
add_library(openomf::SDL2main INTERFACE IMPORTED)
target_link_libraries(openomf::SDL2main INTERFACE openomf::SDL2)

if(OMF_USE_SDL_AUDIO_DRIVER)
    omf_wasm_library(omf_wasm_SDL2_mixer SDL2_mixer)
    add_library(openomf::SDL2_mixer INTERFACE IMPORTED)
    target_link_libraries(openomf::SDL2_mixer INTERFACE omf_wasm_SDL2_mixer openomf::SDL2)
    target_include_directories(openomf::SDL2_mixer INTERFACE "${OMF_WASM_PREFIX}/include/SDL2")
endif()

omf_wasm_library(omf_wasm_xmp xmp)
add_library(openomf::xmp INTERFACE IMPORTED)
target_link_libraries(openomf::xmp INTERFACE omf_wasm_xmp)

if(USE_ARGTABLE)
    add_library(openomf::argtable INTERFACE IMPORTED)
    target_include_directories(openomf::argtable INTERFACE "${CMAKE_SOURCE_DIR}/src/vendored/argtable")
    target_compile_definitions(openomf::argtable INTERFACE USE_ARGTABLE)
endif()

if(USE_ZIP)
    add_library(openomf::zip INTERFACE IMPORTED)
    target_include_directories(openomf::zip INTERFACE "${CMAKE_SOURCE_DIR}/src/vendored/zip")
endif()

if(USE_CONFUSE)
    omf_wasm_library(omf_wasm_confuse confuse)
    add_library(openomf::confuse INTERFACE IMPORTED)
    target_link_libraries(openomf::confuse INTERFACE omf_wasm_confuse)
    target_compile_definitions(openomf::confuse INTERFACE USE_CONFUSE)
endif()

if(USE_LIBPNG)
    omf_wasm_library(omf_wasm_zlib z)
    omf_wasm_library(omf_wasm_png png16)
    add_library(openomf::png INTERFACE IMPORTED)
    target_link_libraries(openomf::png INTERFACE omf_wasm_png omf_wasm_zlib)
    target_compile_definitions(openomf::png INTERFACE PNG_FOUND)
endif()

# WebGL 2 through Emscripten's GL library: nothing to link here, the
# headers are found through gl_include.h and the version is a link option
# of the game (CMakeLists.txt).
if(OMF_USE_OPENGL_RENDERER)
    add_library(openomf::epoxy INTERFACE IMPORTED)
endif()
