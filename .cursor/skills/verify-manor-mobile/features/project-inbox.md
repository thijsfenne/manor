# Project inbox

The Sessions tab lists the user's Sessions. The user sees open project threads, can open the Settled history in a sheet and open a conversation with one tap.

## Sub-features

- `inbox-sessions` shows the Sessions title.
- `inbox-open-active` opens an unsettled Session from its row.
- `inbox-settled` opens the Settled sheet from the line at the end of the list, and opens or unsettles a row in it.

## How to get to it (user POV)

- Launch the app and choose the `Sessions` tab (`/sessions`). The app opens on Bots.
- Choose a row named `Open Mobiele inbox voor Manor`.
- Scroll to the end, choose `Settled, <count>` beside `New session`, then `Open settled Session PWA navigatie afmaken`.

## Driving it with control-manor-mobile

Preconditions:

- Fixture is healthy at `ws://127.0.0.1:43182/ws`.
- House menu is closed.

- **Confirm Sessions.** Run `home`, then `tap --name "Sessions"`, since the app opens on Bots. The screen title is `Sessions` and a row `Open Mobiele inbox voor Manor` is present.
- **No search field.** Sessions has no search field of its own; the bottom right holds only the `New session` button. Searching lives in the Search tab.
- **Open thread.** Run `tap --name "Open Mobiele inbox voor Manor"`. The chat route shows a back control named `Back`.
- **Settled.** The line `Settled, <count>` is the last item of the list and is absent at zero. It opens a sheet titled `Settled` with `<count> Sessions`. A row opens its Session once the sheet is gone; a swipe left unsettles it. Launch with `MANOR_MOBILE_VERIFY_DATA=quiet` for an empty Standalone list and three pages of settled Sessions, every third without a project. The fixture stores a settle.
- **Proof.** Capture Sessions with the fixture thread visible. Run `screenshot --path .cursor/skills/verify-manor-mobile/evidence/project-inbox/sessions.png` and `snapshot --path .cursor/skills/verify-manor-mobile/evidence/project-inbox/sessions.hierarchy.xml`. Artifacts must show `Sessions` and `Mobiele inbox voor Manor`, not a live-house thread list.
- **Inline steering history.** Open `Bijsturen in de stream` from the Search tab or the Manor project's Sessions. The saved fixture has one completed turn. Its user addition `Waar kijk je allemaal naar?` stays visible with the trace closed. Open Worked and check that `Ik bekijk de bestanden.` precedes it and `Ik controleer ook de berichtvolgorde.` follows it. This is a saved-history rendering check, not live delivery proof.

## Project threads

Sessions lists `Project threads` first, then `Standalone sessions`, as the Mac's sidebar does. The Manor project has a thread (`chat-thread-manor`); its row shows the project icon, `Manor`, and a small yellow dot (label `Open project thread Manor, needs you`, no text) because the thread-started Session `Exportknop` asks `Ronde of vierkante hoeken?`. The dot stands for a proposal, a question, a result to Confirm or a blocked commit, never for a Session that is only `Done` or reopened. `Exportknop` is not in the Sessions list; it lives behind the project. The Search tab still finds it. Swiping settles Sessions rows only, never a project row.

- **Open the thread.** Tap `Open project thread Manor`. The header has `Back to Sessions` on the left, the pill `Manor, project settings` in the middle and `Sessions of this project` on the right. The chat shows the forwarded question as the answer card (header `Exportknop asks Manor`, the thread's advice under the first question as `Manor suggests Ik zou de eerste optie kiezen…`, and no reply bubble for it) and no Session row in the list above the composer (only Accept and Confirm rows live there). The Sessions button wears a yellow dot, because `Exportknop` waits on an answer. Answering goes to the session's chat id.
- **Waiting cards.** In `Wachtrij` tap the pill `2 ready, 12 proposals` above the composer: the list opens over the chat with ready results first (`Confirm <title>`), then `Accept <title>`. The pill, a tap in the chat (a scroll does not) or a title (`Ready, <title>`, `Proposal, <title>`) closes it. The pill is gone while every waiting card is in view.
- **Project settings.** Tap `Manor, project settings` on the thread. The sheet has no title: Close and the tick `Save changes` in the header, then the hero (the project tile with a `Change icon and color` pencil, the `Project name` field), the Folders card (`Remove <path>` per folder, `Add a folder…` as its last row), `Files` in its own card and `Delete project thread` at the bottom. Knowledge work memory is Mac only. The tick (or return in the name field) saves; the fixture answers `update_project` with a new directory and an ack, keeps fields the message leaves out, and logs `update_project <id> name=… icon=… repoIcon=… letters=… folders=<n> memoryScope=<stored> sentMemoryScope=<sent or none>`. Manor is seeded with `memoryScope: 'knowledge'`.
- **Project Sessions.** Tap `Sessions of this project`, or swipe left on the transcript. The overview is the page right of the thread, not a pushed screen: `Sessions in Manor` shows `Needs you 1`, `Working 0` and `Settled 0`. `Open Exportknop` opens the Session; `Back` returns to the overview, and `Back to the thread` or a swipe to the right returns to the thread at its scroll position. Swipe with a `run` step (`swipe: { start: "85%,45%", end: "15%,45%", duration: 500 }`) on the transcript, whole-number percentages only, above the footer (the Manor thread's question card fills the lower half, so swipe at 25% there). Maestro swipes end without velocity, so a fling needs a hand check.
- **Session groups.** Open the `Kassa` thread and tap `Sessions of this project`. `Needs you, 2` holds `Open Fooi apart op de bon` (value `Question`) with `De kassa controleren` under it and `Open Bordje bij de deur` (value `Question`) with `From Openingstijden nalopen`, and `Working` holds the head `Open De kassa controleren` with four rows hanging under it, one proposed two steps deep. `Collapse De kassa controleren` leaves one line with `2 of 5 done`; the choice survives `home`. `Zoeken op bonnummer` stands loose under Working, `Zomertijden doorvoeren` stands under Working with `From Openingstijden nalopen`, and `Settled` holds that settled source as a folded group with its two settled Sessions.
- **Tracks.** `Atlas` on the Sessions tab has `Open Track Performance, …` and `Open Track Accessibility, …` hanging under it. Its Sessions page shows `Performance` in `Working` with every state of a row, its question, its result and an unfinished Session (`Fewer fonts at the start`, no word on screen, value `Needs you`) loose in `Needs you`, and `Accessibility` whole in `Needs you`. `Download` has its final check running, so it shows no card for main. Open `Accessibility`: the goal card has `Model for Accessibility, …`, one such button per Session (each opens the model sheet), `Show all 7`, `Reject` and `Accept`. Accept fixes the models on the card and logs them as `accept_track <id> <Track's model> <key>=<model>/<effort> …`; `Stop` leaves only `Resume`; `Reject` takes the Track off both lists. The fixture starts no Sessions after Accept, so that part is proven on the Mac. `Performance` has its own branch: the card `Merge into main` stands at the foot of the Track with `Less memory in long chats`, `Smaller pictures in the list` is held with `Its tests failed.`, and the merged one stands in `Settled` as `In Track`. `Merge` on the card takes it away.
- **Check project identity.** The thread composer reads `Reply…`. Its reply header keeps `GPT-6.1 Sol` and status without a project icon, name or leading dot. The fixture write receipt keeps `Export is in progress.` Capture its native screenshot and hierarchy.
- **Open the session.** Tap `Open Exportknop` on the project's Sessions screen. Instead of the answer card it shows `Waiting for a choice in the project thread` with the button `Open project thread`, which returns to the thread.

Handles: `Open project thread Manor`, `Back to Sessions`, `Manor, project settings`, `Save changes`, `Sessions of this project`, `Back to the thread`, `Open Exportknop`, `Open project thread`.

The button's label carries the dot's state after a comma (`, needs you`, `, new result`, `, working`), so match it with a prefix. The dot on it is yellow while a Session waits on the user, green while one finished unopened, and a pulsing neutral while one runs; yellow beats green beats neutral. Manor's thread is yellow from the start. For the other two, open the Punt thread (no dot) and run `kill -USR1 $(lsof -tiTCP:43182 -sTCP:LISTEN)`: the first signal starts a turn in its Session `Stipproef` (neutral pulse), the second ends it (green, until `Stipproef` is opened). The `Wekken` Session shows two Subagent cards, `Count the files` done and `Read the logs` running.

The Notities thread sent one of the user's messages on to its Session `Weekmenu` (`send_to_session`).

- **Open the thread.** Tap `Open project thread Notities`. Under `Zet ook pasta op het weekmenu.` the line `Sent to` carries a `Weekmenu` chip; under the reply `Doorgestuurd naar Weekmenu…` a second `Weekmenu` chip links the Session.
- **Follow the chip.** Tap `Open Session Weekmenu`. The Session shows the same message as the user's own with `Sent from Notities` above it.

The Notities thread ends in a running turn (`Werk de notities bij.` with a Read call). The phone shows only the working face under it; no status line, tool row, copy, memory, trace or time appears on any thread reply.

Handles: `Open project thread Notities`, `Open Session Weekmenu`, `Open Weekmenu`.

## Gotchas

- Empty copy `No connection to your Mac` means the fixture socket is down or the app still has `.env.local` pointing at 43179 / Tailscale.
- Settled rows use a different label prefix (`Open settled Session …`).
