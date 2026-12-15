# ENet from the ext/enet submodule, for USE_VNET (cmake-scripts/VendoredNet.cmake),
# with its operating-system layer (unix.c, win32.c) replaced by enet_vnet.c:
# every ENet host sends through a vnet context (doc/browser-port/PLAN.md, D2).
# Built here rather than with ENet's own CMakeLists.txt for that reason.

set(OMF_ENET_DIR "${CMAKE_SOURCE_DIR}/ext/enet")

add_library(openomf_enet STATIC
    "${OMF_ENET_DIR}/callbacks.c"
    "${OMF_ENET_DIR}/compress.c"
    "${OMF_ENET_DIR}/host.c"
    "${OMF_ENET_DIR}/list.c"
    "${OMF_ENET_DIR}/packet.c"
    "${OMF_ENET_DIR}/peer.c"
    "${OMF_ENET_DIR}/protocol.c"
    "${CMAKE_CURRENT_SOURCE_DIR}/enet_vnet.c"
)
target_include_directories(openomf_enet SYSTEM PUBLIC "${OMF_ENET_DIR}/include")
target_include_directories(openomf_enet PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}")
# vnet::vnet is defined after this directory (VendoredNet.cmake); the name is
# resolved when the build is generated.
target_link_libraries(openomf_enet PUBLIC vnet::vnet)
# ENet's own files are third-party code: their warnings are not ours to fix.
set_source_files_properties(
    "${OMF_ENET_DIR}/callbacks.c" "${OMF_ENET_DIR}/compress.c" "${OMF_ENET_DIR}/host.c"
    "${OMF_ENET_DIR}/list.c" "${OMF_ENET_DIR}/packet.c" "${OMF_ENET_DIR}/peer.c"
    "${OMF_ENET_DIR}/protocol.c"
    PROPERTIES COMPILE_OPTIONS "$<IF:$<C_COMPILER_ID:MSVC>,/W0,-w>")
if(NOT MSVC)
    set_source_files_properties("${CMAKE_CURRENT_SOURCE_DIR}/enet_vnet.c"
        PROPERTIES COMPILE_OPTIONS "-Wall;-Wextra")
endif()
if(WIN32)
    # win32.h includes winsock2.h (its types); GetTickCount64 is kernel32.
    target_link_libraries(openomf_enet PUBLIC ws2_32)
endif()
