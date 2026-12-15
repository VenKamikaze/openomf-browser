#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Serves the browser build on http://127.0.0.1:PORT/ (default 8000), for
# playing and for the page's ?test=1 hooks.
#
#   scripts/serve-wasm.sh [PORT]
#
# Needs scripts/build-wasm.sh first, and Node.js for the server
# (tests/tools/serve.js). Serves build-web/site (WASM_DIR=DIR serves another
# build). Adapted from yquake2-browser scripts/serve-wasm.sh.
set -euo pipefail
case "${1:-}" in -h|--help) sed -n '4,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;; esac
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec node "$root/tests/tools/serve.js" --port "${1:-8000}"
