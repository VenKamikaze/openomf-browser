#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Puts the One Must Fall 2097 game data (freeware) next to the browser build:
# the pinned openomf-assets.zip, downloaded once, checked (size and SHA-256)
# and copied unchanged into the site directory. The page downloads it from
# its own site, checks it again, unpacks OMF2097/* in the browser and keeps
# it in IndexedDB (web/data.js; doc/browser-port/PLAN.md, D8).
#
#   scripts/fetch-assets.sh [SITE_DIR]     (default: build-web/site)
#
# Environment:
#   DEPS_DIR     the download cache is DEPS_DIR/assets (default: <repo>/build-deps)
#   ASSETS_ZIP   use this local copy instead of downloading (it is checked the same way)
#
# The pin below and data.assets in web/config.js must name the same file:
# this script stops if config.js does not carry the pinned SHA-256.
set -euo pipefail
case "${1:-}" in -h|--help) sed -n '4,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;; esac

# The pin: file name, URL, size in bytes, SHA-256.
ASSETS_NAME=openomf-assets.zip
ASSETS_URL=https://www.omf2097.com/pub/files/omf/openomf-assets.zip
ASSETS_SIZE=5984420
ASSETS_SHA256=de472c786adf9e618bf4b71a5f2cb85bb0b090f27da2b3008f305453a8dea67d
# omf2097.com refuses clients that do not look like a browser.
USER_AGENT='Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPS_DIR="${DEPS_DIR:-$root/build-deps}"
site="${1:-$root/build-web/site}"
cache="$DEPS_DIR/assets"

if ! grep -q "$ASSETS_SHA256" "$root/web/config.js"; then
	echo "fetch-assets.sh: web/config.js does not name the pinned SHA-256 ($ASSETS_SHA256)" >&2
	exit 1
fi

# check FILE: true when FILE has the pinned size and SHA-256
check() {
	[ -f "$1" ] || return 1
	[ "$(wc -c < "$1" | tr -d ' ')" = "$ASSETS_SIZE" ] || return 1
	[ "$(sha256sum "$1" | cut -d' ' -f1)" = "$ASSETS_SHA256" ]
}

mkdir -p "$cache"
zip="$cache/$ASSETS_NAME"
if ! check "$zip"; then
	rm -f "$zip" "$zip.part"
	if [ -n "${ASSETS_ZIP:-}" ]; then
		cp "$ASSETS_ZIP" "$zip.part"
	else
		echo "fetch-assets.sh: downloading $ASSETS_URL"
		curl -fL --retry 3 -A "$USER_AGENT" -o "$zip.part" "$ASSETS_URL"
	fi
	if ! check "$zip.part"; then
		echo "fetch-assets.sh: $ASSETS_NAME is not the pinned file (want $ASSETS_SIZE bytes, SHA-256 $ASSETS_SHA256)" >&2
		rm -f "$zip.part"
		exit 1
	fi
	mv "$zip.part" "$zip"
fi

mkdir -p "$site"
if ! check "$site/$ASSETS_NAME"; then
	cp "$zip" "$site/$ASSETS_NAME"
fi
echo "fetch-assets.sh: $site/$ASSETS_NAME is in place"
