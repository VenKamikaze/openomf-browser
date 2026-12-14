# VendoredNet.cmake
# USE_VNET: ENet and vnet from the git submodules in ext/, instead of a
# system or vcpkg ENet. Defines openomf::enet and openomf::vnet.
#
# ENet's own operating-system layer (unix.c, win32.c) is still built here;
# the vnet replacement for it comes with doc/browser-port/PLAN.md, D2 and C4.

set(OMF_ENET_DIR "${CMAKE_SOURCE_DIR}/ext/enet")
set(OMF_VNET_DIR "${CMAKE_SOURCE_DIR}/ext/vnet")
if(NOT EXISTS "${OMF_ENET_DIR}/include/enet/enet.h" OR NOT EXISTS "${OMF_VNET_DIR}/CMakeLists.txt")
    message(FATAL_ERROR
        "USE_VNET needs the ext/enet and ext/vnet submodules, which are not checked out.\n"
        "Run: git submodule update --init\n"
        "or configure with -DUSE_VNET=OFF to use the system ENet as upstream OpenOMF does.")
endif()

# ENet, with the configure checks of its own CMakeLists.txt.
include(CheckFunctionExists)
include(CheckStructHasMember)
include(CheckTypeSize)
set(OMF_ENET_DEFINITIONS)
foreach(FUNC fcntl poll getaddrinfo getnameinfo gethostbyname_r gethostbyaddr_r inet_pton inet_ntop)
    string(TOUPPER "${FUNC}" FUNC_UPPER)
    check_function_exists("${FUNC}" OMF_ENET_HAS_${FUNC_UPPER})
    if(OMF_ENET_HAS_${FUNC_UPPER})
        list(APPEND OMF_ENET_DEFINITIONS HAS_${FUNC_UPPER}=1)
    endif()
endforeach()
check_struct_has_member("struct msghdr" "msg_flags" "sys/types.h;sys/socket.h" OMF_ENET_HAS_MSGHDR_FLAGS)
if(OMF_ENET_HAS_MSGHDR_FLAGS)
    list(APPEND OMF_ENET_DEFINITIONS HAS_MSGHDR_FLAGS=1)
endif()
set(CMAKE_EXTRA_INCLUDE_FILES "sys/types.h" "sys/socket.h")
check_type_size("socklen_t" OMF_ENET_SOCKLEN_T BUILTIN_TYPES_ONLY)
unset(CMAKE_EXTRA_INCLUDE_FILES)
if(HAVE_OMF_ENET_SOCKLEN_T)
    list(APPEND OMF_ENET_DEFINITIONS HAS_SOCKLEN_T=1)
endif()

add_library(openomf_enet STATIC
    "${OMF_ENET_DIR}/callbacks.c"
    "${OMF_ENET_DIR}/compress.c"
    "${OMF_ENET_DIR}/host.c"
    "${OMF_ENET_DIR}/list.c"
    "${OMF_ENET_DIR}/packet.c"
    "${OMF_ENET_DIR}/peer.c"
    "${OMF_ENET_DIR}/protocol.c"
    "${OMF_ENET_DIR}/unix.c"
    "${OMF_ENET_DIR}/win32.c"
)
target_include_directories(openomf_enet SYSTEM PUBLIC "${OMF_ENET_DIR}/include")
target_compile_definitions(openomf_enet PRIVATE ${OMF_ENET_DEFINITIONS})
# Third-party code: its warnings are not ours to fix, and Debug builds use -Werror.
if(MSVC)
    target_compile_options(openomf_enet PRIVATE /W0)
else()
    target_compile_options(openomf_enet PRIVATE -w)
endif()
if(WIN32)
    target_link_libraries(openomf_enet PUBLIC ws2_32 winmm)
endif()

add_library(openomf::enet INTERFACE IMPORTED)
target_link_libraries(openomf::enet INTERFACE openomf_enet)

# vnet: only the library (no tests, examples, relay or install rules).
set(VNET_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(VNET_BUILD_SMOKE OFF CACHE BOOL "" FORCE)
set(VNET_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(VNET_BUILD_RELAY OFF CACHE BOOL "" FORCE)
set(VNET_INSTALL OFF CACHE BOOL "" FORCE)
add_subdirectory("${OMF_VNET_DIR}" "${CMAKE_BINARY_DIR}/ext/vnet" EXCLUDE_FROM_ALL)

add_library(openomf::vnet INTERFACE IMPORTED)
target_link_libraries(openomf::vnet INTERFACE vnet::vnet)
target_compile_definitions(openomf::vnet INTERFACE USE_VNET)
