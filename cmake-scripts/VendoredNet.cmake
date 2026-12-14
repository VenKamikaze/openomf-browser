# VendoredNet.cmake
# USE_VNET: ENet and vnet from the git submodules in ext/, instead of a
# system or vcpkg ENet. Defines openomf::enet and openomf::vnet.
#
# ENet's own operating-system layer (unix.c, win32.c) is still built here;
# the vnet replacement for it comes with doc/browser-port/PLAN.md, D2 and C4.

set(OMF_VNET_DIR "${CMAKE_SOURCE_DIR}/ext/vnet")
if(NOT EXISTS "${CMAKE_SOURCE_DIR}/ext/enet/include/enet/enet.h" OR NOT EXISTS "${OMF_VNET_DIR}/CMakeLists.txt")
    message(FATAL_ERROR
        "USE_VNET needs the ext/enet and ext/vnet submodules, which are not checked out.\n"
        "Run: git submodule update --init\n"
        "or configure with -DUSE_VNET=OFF to use the system ENet as upstream OpenOMF does.")
endif()

# Both are third-party code with warning settings of their own, so they are
# built without OpenOMF's warnings-as-errors flags (-Werror in Debug; /WX and
# the /we<N> list on MSVC). The flags are a directory's, so they are changed
# only around the two add_subdirectory calls.
set(OMF_SAVED_C_FLAGS "${CMAKE_C_FLAGS}")
set(OMF_SAVED_C_FLAGS_DEBUG "${CMAKE_C_FLAGS_DEBUG}")
foreach(FLAGS CMAKE_C_FLAGS CMAKE_C_FLAGS_DEBUG)
    string(REGEX REPLACE "(^| )(-Werror|/WX|/we[0-9]+)( |$)" " " ${FLAGS} "${${FLAGS}}")
    string(REGEX REPLACE "(^| )(-Werror|/WX|/we[0-9]+)( |$)" " " ${FLAGS} "${${FLAGS}}")
endforeach()
set(CMAKE_COMPILE_WARNING_AS_ERROR OFF)

add_subdirectory("${CMAKE_SOURCE_DIR}/ext/enet-vnet" "${CMAKE_BINARY_DIR}/ext/enet-vnet")

# vnet: only the library (no tests, examples, relay or install rules).
set(VNET_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(VNET_BUILD_SMOKE OFF CACHE BOOL "" FORCE)
set(VNET_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(VNET_BUILD_RELAY OFF CACHE BOOL "" FORCE)
set(VNET_INSTALL OFF CACHE BOOL "" FORCE)
add_subdirectory("${OMF_VNET_DIR}" "${CMAKE_BINARY_DIR}/ext/vnet" EXCLUDE_FROM_ALL)

set(CMAKE_C_FLAGS "${OMF_SAVED_C_FLAGS}")
set(CMAKE_C_FLAGS_DEBUG "${OMF_SAVED_C_FLAGS_DEBUG}")
unset(CMAKE_COMPILE_WARNING_AS_ERROR)

add_library(openomf::enet INTERFACE IMPORTED)
target_link_libraries(openomf::enet INTERFACE openomf_enet)

add_library(openomf::vnet INTERFACE IMPORTED)
target_link_libraries(openomf::vnet INTERFACE vnet::vnet)
target_compile_definitions(openomf::vnet INTERFACE USE_VNET)
