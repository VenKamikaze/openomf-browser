// SPDX-License-Identifier: MIT
// The headless node build (OMF_WASM_HEADLESS): the game sees the host's
// environment (OPENOMF_RESOURCE_PATH and the like), which Emscripten does not
// pass through by itself.
Module.preRun = Module.preRun || [];
Module.preRun.push(function () {
  for (var k in process.env) {
    ENV[k] = process.env[k];
  }
});
