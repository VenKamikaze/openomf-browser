# Game data: what the site serves and why

OpenOMF is an engine: it needs the data files of One Must Fall 2097 (the robots, arenas, music, sounds and texts) to
run. This file records where the browser port takes them from, under what terms, and how the page and the native
package use them. The decision is `PLAN.md`, D8, and section 0, item 4.

## The file

| | |
|---|---|
| Name | `openomf-assets.zip` |
| Source | `https://www.omf2097.com/pub/files/omf/openomf-assets.zip`, the archive the OpenOMF project publishes for its own builds (upstream `BUILD.md`, "Data Files") |
| Size | 5 984 420 bytes (56 files under `OMF2097/`, 13 MB unpacked) |
| SHA-256 | `de472c786adf9e618bf4b71a5f2cb85bb0b090f27da2b3008f305453a8dea67d` |
| Pinned in | `scripts/fetch-assets.sh` (`ASSETS_*`) and `web/config.js` (`data.assets`); the fetch script refuses a `config.js` that names another file, and `scripts/package-release.sh` refuses a site whose archive differs |

`scripts/fetch-assets.sh` downloads it once into `build-deps/assets/` (the server refuses clients that do not look
like a browser, so it sends a browser User-Agent, as upstream's CI does), checks the size and the SHA-256, and copies
it unchanged into the site (`build-web/site/`). `ASSETS_ZIP=FILE` uses a copy you already have, checked the same
way.

## The terms

- **One Must Fall 2097 is freeware.** Upstream's `BUILD.md` says so ("Since One Must Fall 2097 is freeware, the files
  are obtainable for free from www.omf2097.com"), and the OpenOMF project serves this archive from that site for that
  purpose.
- **OpenOMF redistributes the same files:** upstream's AppImage unpacks this archive into the image
  (`.github/actions/build_appimage/action.yaml`), and its releases ship them.
- **The archive carries no licence file.** No text of the original release's terms is in it, so this file and
  `deploy.md` record the status instead: freeware, redistributed unmodified, the way the OpenOMF project does.
- **The user's decision (14 Dec 2026, `PLAN.md` section 0, item 4):** that is enough; the deployed site serves the
  data.

What follows from it:

- The site serves the archive **unmodified**, as one file, from its own origin. Nothing is repacked, converted or
  added, so anyone can compare it with the published archive by its SHA-256 (`MANIFEST.txt` names it).
- The native package carries the same files, unpacked, in `resources/`.
- **A site operator who would rather not host it** can serve the page from a site that has the archive elsewhere:
  `data.assets.url` in `config.js` may be a full URL of another site that sends CORS headers
  (`Access-Control-Allow-Origin`) for it; `size` and `sha256` stay the pinned ones (the page refuses any other file).
  omf2097.com itself sends no CORS headers and checks the User-Agent, so the page cannot load it from there.

## How the page uses it

1. **Download, once.** On the first visit the page downloads `openomf-assets.zip` from its own site
   (`cache: 'no-store'`, so the HTTP cache keeps no second copy) with a progress bar, then checks its size and its
   SHA-256 against `config.js`. A file that differs is refused with a message saying so ("is not the file this page
   expects", "is damaged").
2. **Keep it.** The archive goes into the browser's IndexedDB (database `openomf-data`, one record keyed by its
   SHA-256; an older record is removed). A returning visitor makes no request for it. A browser that cannot keep it
   (no IndexedDB, or no room left) still plays from the download, and downloads it again next time; the page says
   why. The browser may also clear it under storage pressure, like any site data: the page then downloads it again.
3. **Unpack it for the game.** Before the game starts, the page unpacks `OMF2097/*` (with the browser's
   `DecompressionStream`, checking each file's size and CRC-32) into the game's in-memory file system at
   `/omf/resources`, next to the files the build packs into `openomf.data` (`openomf.bk`, `gamecontrollerdb.txt`, the
   language files, the shaders).

The game never fetches anything from the network itself, and nothing the player does is uploaded.

## The player's own files

Settings (`openomf.conf`), saved pilots (`save/*.CHR`), the high scores (`SCORES.DAT`), match recordings (`rec/`),
screenshots (`screenshot/`) and the log live in the browser (IndexedDB, through Emscripten's IDBFS at `/persist`),
saved shortly after the game writes them and when the tab is hidden or closed. They never leave the browser; "Your
files" on the page offers the screenshots and recordings as downloads. Clearing the site's data in the browser removes
them.

## Updating the pin

If the OpenOMF project publishes a new archive: change `ASSETS_URL`, `ASSETS_SIZE` and `ASSETS_SHA256` in
`scripts/fetch-assets.sh` and `data.assets` in `web/config.js` together, run the tests (the determinism check and the
rectests replay recordings against the data), and redeploy; the page then downloads the new archive once and removes
the old one from IndexedDB.
