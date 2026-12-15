# Playing online

How players host and join fights, in a browser and in the native game, and what every message means. Online play
needs a site whose `config.js` names a relay (`deploy.md`, section 3); a page without one offers single player only.

## How it works, in short

A fight is two players. One **hosts a room** on the site's relay and gets a six-character **room code** (letters and
digits, never I, O, 0 or 1, so `K7M2QX` reads the same aloud); the other **joins** with that code. The relay passes the
game's packets between the two, so neither player needs an open port, a public address or a router setting. The
game itself is OpenOMF's own peer-to-peer netcode (ENet, rollback): both games simulate the fight, each predicts the
other's inputs and corrects when they arrive, and both compare the game state every few ticks.

Browsers reach the relay over **WebTransport** (UDP-like, best for fights) or a **WebSocket** (TCP, works everywhere,
a lost packet briefly holds up the ones behind it); the page picks WebTransport when the site offers it and falls back
by itself. Native games reach it over UDP. All of them meet in the same rooms.

## In a browser

### Host

1. Open the site and wait for "Ready." (the first visit downloads the game data, about 6 MB, once; it is then kept in
   the browser).
2. Press **Host a room**. The game starts, and the console under the picture says "Opening a room...", then
   **"Room K7M2QX is open. Give your opponent the code or this invite link:"** with the link and **Copy invite link**.
3. Send the code or the link to your opponent. Once they are in, the game goes to the pilot and robot selection;
   pick yours (Enter, or your punch key).

The game's own menu does the same: NETWORK PLAY > START SERVER makes a room and shows "Room code K7M2QX" in the
game.

### Join

- **With the invite link:** open it. The page says "Ready. You were invited to room K7M2QX." and its button reads
  **Join room K7M2QX**: press it.
- **With the code:** on the site, type the code in the start panel's **Join** field and press Join. Lower case,
  spaces and dashes are fine (`k7m-2qx`), and a pasted invite link works too. The page refuses anything that cannot be a
  code before the game starts.
- **In the game:** NETWORK PLAY > CONNECT TO SERVER, type the code (the port field is not used for a code).

The joiner's console says **"In room K7M2QX. The host is choosing a pilot and a robot."**, then both pick.

### During the fight

The console shows the **ping** to the opponent (the same number the game shows in the arena: half the round trip),
with five bars (green is good, yellow fair, red poor: 40, 70, 110 and 170 ms are the steps) and the transport
("Over WebTransport" or "Over WebSocket"). It goes away when the connection ends.

- **Switching tabs is fine.** A hidden tab keeps the fight running (its game runs without drawing, from network
  wake-ups and a background timer), so a host can look at another tab. A tab the browser freezes entirely (a
  phone, an operating system putting the browser to sleep) drops out after a few seconds of silence, as a lost
  connection.
- **Keys:** the **Keys** button lists both players' default keys and the page's own (Esc for the game's menus, F1 for
  a screenshot, F11 for full screen). The game's OPTIONS > INPUT CONFIG changes them; they are kept in the browser.
- **Your files:** screenshots and match recordings (`.REC`, replayable in OpenOMF with `--play`) are offered as
  downloads under **Your files**.

## In the native game

The native game of this repository (the release's `openomf-browser-linux-*.tar.gz`, or `scripts/build-native.sh`)
joins and hosts rooms on a relay's UDP port. The site's operator tells you the relay's `HOST:PORT`.

```bash
./openomf --relay relay.example.org:7777 --connect room:K7M2QX    # join a room (a browser's or a native game's)
./openomf --relay relay.example.org:7777 --listen                 # host one: the game shows the code
```

Or set it once in `~/.local/share/OpenOMF/openomf.conf` (`$XDG_CONFIG_HOME/openomf.conf` instead when
`XDG_CONFIG_HOME` is set) (`net_relay_udp="relay.example.org:7777"`), then:

- NETWORK PLAY > **HOST A ROOM**: "Connecting to the relay...", then "Room code K7M2QX — Your opponent enters it in
  CONNECT TO SERVER."
- NETWORK PLAY > **CONNECT TO SERVER**: type the code (or `room:K7M2QX`). With a relay set, a bare six-character code
  is a room; without one, only `room:CODE` is (so a host name such as `server` still works for direct play).

START SERVER and an IP address in CONNECT TO SERVER still play directly by IP as upstream OpenOMF does, and the LOBBY
works as upstream's, all over vnet's UDP sockets.

**Use the same version as the other player.** A page and a native game play each other reliably only when built
from the same source commit: the netcode checks that both simulate the same fight, and a difference between
versions can end the match with a mismatch. The site's `MANIFEST.txt` and the native package's `MANIFEST.txt` name
the commit.

## Messages

What the page and the game say, and what to do:

| Message | Where | Meaning |
|---|---|---|
| Opening a room... / Connecting to the relay... | page / game | making the room; it takes a moment (up to about 3 s more when WebTransport is not available and the page falls back) |
| Room K7M2QX is open. / Room code K7M2QX | page / game | the room is ready: give the code to your opponent |
| Joining room K7M2QX... / In room K7M2QX. Connecting to the host... | page / game | joining |
| In room K7M2QX. The host is choosing a pilot and a robot. | page | in, and connected to the host's game |
| No room has that code. Check the code. | both | a mistyped code, or the room has ended (a room ends when its last player leaves, or after 30 minutes without play), or the relay restarted |
| That room is full. | both | the relay was started with `-max-members 2` and two are in the room (on a relay with the default limit, 8, a third player gets "The room's host did not answer." instead) |
| The room's host did not answer. | game | the joiner is in the room but the host's game did not reply within 5 s: the host has left (the room lives on while anyone is in it), or the room already has its two players (on a relay that lets more than two into a room) |
| Unable to connect to the room's host. | game | the connection to the host's game could not be set up |
| The relay is busy (too many rooms or players). Try again later. | both | a limit of the relay was reached |
| Can't reach the relay. Check your connection and try again in a minute. | page | the relay is down, or a firewall or proxy blocks it; on a native game the hint asks whether `net_relay_udp` is right and the relay is running |
| The relay did not answer. ... | both | the relay accepted nothing in time (same hints) |
| Lost connection to the relay. | both | the connection dropped during the room or the fight (network change, relay restart) |
| That is not a room code: a room code is six letters and digits. | game | CONNECT TO SERVER took something that is not a code |
| A room code is 6 letters and digits, without I, O, 0 or 1. Check it with your opponent. | page | the Join field holds something that is not a code |
| This page has no relay configured, so it has no rooms. | game | the site has no relay in `config.js` |
| No relay is configured: set net_relay_udp to the relay's host:port, or use --relay. | native game | as it says |
| This build has no rooms (it was built without vnet). | native game | a `USE_VNET=OFF` build |
| The game files could not be loaded. Check your connection and reload the page. | page | the page could not download the game; reload |
| The game data could not be downloaded ... / The game data is not the file this page expects ... | page | the connection failed (try again), or the site's `openomf-assets.zip` is missing or not the unmodified archive (the site operator's problem) |
| The game stopped: ... | page | the game hit an error it cannot continue from (the text says which); reload |
| This game needs a keyboard or a gamepad. Phones and tablets without one are not supported. | page | on a phone or tablet: the game has no touch controls (Start stays, for a gamepad) |

## What a host shares

Nothing but the fight. The relay forwards the game's packets between the room's two members and keeps nothing; it
sees the players' network addresses, as any server does. Neither player's address is shown to the other by the
game. The room code is the only key to a room: share it with your opponent only. Saved files, settings and
recordings stay in each player's own browser or home directory.
