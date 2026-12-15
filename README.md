OpenOMF
=======

[![CI](https://github.com/omf2097/openomf/actions/workflows/compilation.yml/badge.svg?branch=master)](https://github.com/omf2097/openomf/actions/workflows/compilation.yml)

![Flail vs Gargoyle](/docs/flail.png)

OpenOMF is an Open Source remake of "One Must Fall 2097" by Diversions
Entertainment. Since the original DOS game from 1994 uses IPX networking and
is a pain to set up, the community needed a better solution to keep playing
the game we love. Together with networking, we try to make it easier to play
One Must Fall in its original glory on multiple platforms (Linux, Mac OSX,
Windows, BSD to name a few).

For more detailed information about the project, please see
[http://www.openomf.org/](http://www.openomf.org).

Browser port and online play (this fork)
----------------------------------------

This fork also runs in a web browser (Emscripten, WebAssembly) and plays
online through a [vnet](ext/vnet/README.md) relay: a browser tab hosts a
room, and other browsers and the native game join it with a six-character
room code or an invite link. The native build of this fork plays over vnet
too, so browser and native players fight each other. Nothing is hardcoded:
the site's `config.js` names the relay, and the native game's
`net_relay_udp` (or `--relay`); both are empty by default. Start at
[doc/browser-port/README.md](doc/browser-port/README.md):

* [Building and testing](doc/browser-port/building.md)
* [Deploying the site and the relay](doc/browser-port/deploy.md)
* [Playing online](doc/browser-port/playing-online.md)
* [The game data the site serves](doc/browser-port/data-hosting.md)
* [How the port works](doc/browser-port/code-facts.md)

Installation
------------

### AppImage

1. Download the latest .AppImage executable from https://github.com/omf2097/openomf/releases
2. Run `chmod +x OpenOMF-<version>-x86_64.AppImage`
3. Play the game with `./OpenOMF-<version>-x86_64.AppImage`

### Ubuntu

1. Download the latest .deb package from https://github.com/omf2097/openomf/releases
2. Run `sudo apt install ./openomf_<version>_amd64.deb`

### Windows

1. Download the latest windows package from https://github.com/omf2097/openomf/releases
2. Extract the zip file somewhere

### macOS

1. Download the latest `macos15_arm` package from https://github.com/omf2097/openomf/releases
2. Extract `OpenOMF.app` and try to open it
3. If macOS blocks the app, open **System Settings > Privacy & Security**, scroll to the Security section, and click **Open Anyway**

Build
-----
For compiling from sources, please see [BUILD.md](BUILD.md).

Logging channels
----------------
When running a local build, you can limit log output to specific channels by listing the individual channel names you want, separated by commas:

```bash
./openomf --log-trace ai,rec
```

If `--log-trace` is omitted, no channel is enabled.

| Channel | Description |
| --- | --- |
| `ai` | AI state changes, decisions, tactic selection, and scoring |
| `rec` | REC playback/recording, replay controls, and REC assertions |
| `network` | Reserved placeholder for networking |
| `gameplay` | Reserved placeholder for gameplay |
| `video` | Reserved placeholder for video |
| `audio` | Reserved placeholder for audio |

License
-------
OpenOMF is developed under the MIT License. Please read [LICENSE](LICENSE)
for more information.

OpenOMF contains pieces of other software, which have licenses of their own:
- resources/gamecontrollerdb.txt is under [zlib license](resources/gamecontrollerdb/LICENSE.gamecontrollerdb)
- src/vendored/argtable3 is under multiple licenses, please see [LICENSE](src/vendored/argtable/LICENSE.argtable3)
- src/vendored/zip and miniz is under the MIT license, please see [LICENSE](src/vendored/zip/LICENSE.zip)
- src/vendored/fixedptc is under the BSD 2-Clause license, please see [LICENSE](src/vendored/fixedptc/LICENSE.fixedptc)

And finally, the icon resources in resources/icons fall under CC-BY 4.0 license; please see 
[LICENSE](resources/icons/LICENSE) and https://creativecommons.org/licenses/by/4.0/ for details.

Contribute
----------
For guidelines on contributing, please see [CONTRIBUTING.md](CONTRIBUTING.md).

Contact
-------
Discord: https://discord.gg/7CPPzab
