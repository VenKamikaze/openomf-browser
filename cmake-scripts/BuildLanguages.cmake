if(NOT BUILD_LANGUAGES)
    return()
endif()

# OMF 2097 Epic Challenge Arena
set(LANG_STRCOUNT 1013)
set(OMF_LANGS ENGLISH GERMAN)
# OpenOMF-specific
set(LANG2_STRCOUNT 1)
set(OPENOMF_LANGS DANISH)

if(WIN32)
    set(LANGUAGE_INSTALL_PATH "openomf/resources/")
else()
    set(LANGUAGE_INSTALL_PATH "share/games/openomf/resources/")
endif()

# One rule per output file, rebuilt only when its text or languagetool changes.
# The commands name the languagetool target rather than its file, so that a
# cross build runs it through CMAKE_CROSSCOMPILING_EMULATOR (node, for the
# Emscripten build), and a native build runs it directly as before.
set(BUILD_LANG_OUTPUTS)
set(BUILD_LANG_SOURCES)
function(omf_language_file INPUT OUTPUT COUNT)
    add_custom_command(
        OUTPUT "${OUTPUT}"
        COMMAND languagetool -i "${INPUT}" -o "${OUTPUT}" --check-count ${COUNT}
        DEPENDS "${INPUT}" languagetool
        COMMENT "Building language file ${OUTPUT}"
        VERBATIM
    )
    install(FILES "${OUTPUT}" DESTINATION "${LANGUAGE_INSTALL_PATH}")
    set(BUILD_LANG_OUTPUTS ${BUILD_LANG_OUTPUTS} "${OUTPUT}" PARENT_SCOPE)
    set(BUILD_LANG_SOURCES ${BUILD_LANG_SOURCES} "${INPUT}" PARENT_SCOPE)
endfunction()

foreach(LANG ${OMF_LANGS})
    omf_language_file("${PROJECT_SOURCE_DIR}/resources/${LANG}2.TXT"
        "${CMAKE_CURRENT_BINARY_DIR}/resources/${LANG}.DAT2" ${LANG2_STRCOUNT})
endforeach()
foreach(LANG ${OPENOMF_LANGS})
    omf_language_file("${PROJECT_SOURCE_DIR}/resources/${LANG}.TXT"
        "${CMAKE_CURRENT_BINARY_DIR}/resources/${LANG}.LNG" ${LANG_STRCOUNT})
    omf_language_file("${PROJECT_SOURCE_DIR}/resources/${LANG}2.TXT"
        "${CMAKE_CURRENT_BINARY_DIR}/resources/${LANG}.LNG2" ${LANG2_STRCOUNT})
endforeach()

add_custom_target(build_languages DEPENDS ${BUILD_LANG_OUTPUTS} SOURCES ${BUILD_LANG_SOURCES})
add_dependencies(openomf build_languages)

if(EMSCRIPTEN AND NOT OMF_WASM_HEADLESS)
    # The browser build packages them at /omf/resources, and relinks when they change.
    foreach(OUTPUT ${BUILD_LANG_OUTPUTS})
        get_filename_component(NAME "${OUTPUT}" NAME)
        target_link_options(openomf PRIVATE "SHELL:--preload-file ${OUTPUT}@/omf/resources/${NAME}")
    endforeach()
    set_property(TARGET openomf APPEND PROPERTY LINK_DEPENDS ${BUILD_LANG_OUTPUTS})
endif()
