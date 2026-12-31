# Fixtures and stand-ins

What the spike's page and server get in place of the desktop shell, a real service or a real model. Read the part you need.

Headless Chromium has no real clipboard. For a picture pasted or dropped into a Knowledge note, launch with `MANOR_VERIFY_INIT_SCRIPT=$PWD/.cursor/skills/verify-manor/stubs/paste-image.js`: with the caret in a note, `press --key Control+Alt+Shift+V` pastes a generated PNG; after `hover` on a spot in the note, `press --key Control+Alt+Shift+D` drops one there. Both go through the editor's own paste and drop handlers.

Headless Chromium has no Electron preload, so the Browser shows no tabs. For the tab strip, launch with `MANOR_VERIFY_INIT_SCRIPT=$PWD/.cursor/skills/verify-manor/stubs/desktop-browser.js`; see `features/browser-tabs.md`.

The spike's server has no mymind keys, so the rail shows no `Artifacts` door. For Artifacts, launch with `MANOR_VERIFY_INIT_SCRIPT=$PWD/.cursor/skills/verify-manor/stubs/artifacts-fixture.js`: the page then answers for the library itself with four fixed objects without pictures, and nothing reaches the real service. `Select <title>` picks a card, `Choose which chat to add to` opens the Add to chat dialog.

The spike's server reads the real machine for the rail's resource meter. For a warning or a high state, launch with `MANOR_VERIFY_INIT_SCRIPT=$PWD/.cursor/skills/verify-manor/stubs/machine-load.js`: `press --key Control+Alt+Shift+<n>` shows a simulated reading, 1 normal, 2 warning, 3 memory high, 4 CPU high, and 0 the server's own again. Say in the report that such a reading is simulated.

Quick ask opens over other apps from the Electron shell. For its page over a drawn desktop, and for Settings → Quick ask, launch with `MANOR_VERIFY_INIT_SCRIPT=$PWD/.cursor/skills/verify-manor/stubs/quick-ask.js`; see `features/quick-ask.md`.

The spike's server finds `stubs/bin/tailscale` first on its PATH, a stand-in CLI for a signed-in tailnet named `manor-spike.example.ts.net`, so Settings → Phone shows and flips Tailscale HTTPS without touching the Mac's real Tailscale. Pair a device for the Paired devices list with `curl -X POST <origin>/pair -H 'Content-Type: application/json' -d '{"code":"<code from a link>","name":"Test phone"}'`.

`clock` works through `stubs/server-clock.mjs`, which `launch` loads into the spike's server only. The page keeps the real time, so a message sent under `clock --days-ago 12` reads as twelve days old.

A message (or Manor's instruction plus message) that is a key of `mock-replies.json` in the spike HOME (`<dataDir>/home`, `dataDir` from `doctor`) gets that value as the mock's whole reply, read on every turn under `MANOR_DRIVER=mock`. `bash .cursor/skills/verify-manor/stubs/readme-screenshots.sh` remakes the README screenshots in `docs/screenshots/`: it relaunches this Session's spike fresh with the desktop-browser stub in dark mode, copies `stubs/readme-replies.json` there, seeds eight flat bots with `stubs/readme-roster.mjs` (Marlow and Juno pinned), then stages the Marlow DM, a `Website relaunch` project thread with two Sessions and a standalone Session at 1440×900.

The spike has no Antigravity card until `mock-usage.json` in the spike HOME gives it a reading. The mock reads the file at every usage read: `{ "antigravity": { "plan": "Google AI Pro", "windows": [{ "label": "Gemini Models Weekly", "usedPercent": 97, "minutes": 10080, "resetsInMinutes": 1 }] } }` is a reading taken now, and `{ "antigravity": "unavailable" }` is a read that fails (the last good reading stays; three in a row make the card `Unavailable`). Antigravity is read at the first connect after a server start, when the usage pop-up or the Usage page opens on a reading asked more than 15 minutes ago, a minute after a shown reset, and by the Usage page's `Refresh limits`. For a reading from yesterday, write the file, run `clock --days-ago 1`, restart the server with a `launch` under another `MANOR_VERIFY_VAULT_DIR` so its first read is stamped yesterday, then `clock --days-ago 0`.

`node .cursor/skills/verify-manor/stubs/dm-files-fixture.mjs /tmp/<folder>` writes sample pictures, PDFs, markdown, a data file, an HTML page and (with ffmpeg) a short video to attach or deliver; see `features/dm-files.md`.

## Which spike is whose

Each Session's spike is registered in `~/.manor/spikes/<port>.json` with the chat it belongs to; another Session's spike is never reused or driven, even in the same checkout. A spike that blocks `launch` (every port taken, or the pinned `MANOR_VERIFY_PORT`) is looked at first: when it is stale (over a day old, its checkout no longer exists, or its owning chat has no running turn and left it alone for 15 minutes; never while that chat has a turn running) `launch` stops it through its own marker, prints `Stopped the stale spike on <port> …` on stderr and lists it as `stoppedStale` in its JSON. A spike that is not stale is refused with its owner named (chat, checkout, age). The rule is `stale-run.mjs`; `node --test .cursor/skills/verify-manor/stale-run.test.mjs` covers it. `MANOR_VERIFY_VAULT_DIR=/tmp/<fixture>` on `launch` gives the spike a fixture vault for Knowledge and search; see `features/search-chats.md` for that and a fixture RemCTL.

## Isolation

Two isolation rules live in `launch`, do not bypass them with a hand-started server:

- The server runs with `HOME=<dataDir>/home`, under `/tmp`. The memory store sweeps `~/.manor/scratch` under its HOME at startup; on the real HOME that deletes every live chat's scratch folder.
- Every key named in `apps/server/.env` is passed in empty, which wins over the file. Mail, calendar, Composio, Supabase and the vault path never reach the spike, so a drafted mail's Submit cannot send from the maintainer's account.
