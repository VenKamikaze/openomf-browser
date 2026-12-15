#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Lighthouse's accessibility score of the page (doc/browser-port/PLAN.md, C6: at least 90), on the plain page and on
# a page with the online part (a test relay address; nothing connects to it before a click).
# Needs network access to npm once (npx fetches Lighthouse) and the build in build-web/site.
#
#   tests/web/lighthouse.sh            # prints the scores, fails below MIN (default 90); exit 77 when npx cannot fetch it
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MIN="${MIN:-90}"
PORT="${PORT:-8123}"
CHROME_PATH="${CHROME_PATH:-/opt/pw-browsers/chromium/chrome-linux64/chrome}"
[ -x "$CHROME_PATH" ] || CHROME_PATH="$(ls /opt/pw-browsers/chromium-*/chrome-linux64/chrome 2>/dev/null | head -1)"
export CHROME_PATH
# Lighthouse comes from npm (once, then npx's cache): without it this test cannot run here, which is a skip, not a pass.
command -v npx > /dev/null || { echo "SKIPPED: npx (npm) is not installed"; exit 77; }
npx --yes lighthouse@12 --version > /dev/null 2>&1 || { echo "SKIPPED: npx could not fetch Lighthouse 12 (no access to the npm registry?)"; exit 77; }
work="$(mktemp -d)"
node -e "require('$root/tests/tools/serve.js').serve(require('$root/tests/tools/serve.js').SITE, $PORT)" &
server=$!
trap 'kill $server 2>/dev/null; rm -rf "$work"' EXIT
sleep 1
status=0
for q in "" "?test=1&persist=0&relay=ws://127.0.0.1:9/vnet"; do
	npx --yes lighthouse@12 "http://127.0.0.1:$PORT/index.html$q" --only-categories=accessibility \
		--chrome-flags="--headless=new --no-sandbox" --output=json --output-path="$work/r.json" --quiet
	score="$(node -e "const r=require('$work/r.json'); console.log(Math.round(r.categories.accessibility.score*100));
		for (const a of Object.values(r.audits)) if (a.score !== null && a.score < 1 && a.scoreDisplayMode === 'binary') console.error('  - ' + a.id + ': ' + a.title);")"
	echo "lighthouse: accessibility $score on index.html$q"
	[ "$score" -ge "$MIN" ] || status=1
done
exit $status
