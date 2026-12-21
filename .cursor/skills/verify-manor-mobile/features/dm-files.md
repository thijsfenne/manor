# DM files

A DM's header has a Library button, and its agent overview a Library row. Both open a screen with every file of that DM, newest first, under `This week` and `Older`. A tap opens the viewer, a long press opens a menu.

## Sub-features

- `files-door` is the `Library` button at the right of a DM's header, and the `Library` row of its agent overview.
- `files-library` shows the chips `All`, `Media`, `Files`, five rows per group and `Show more`.
- `files-unavailable` is the dimmed row `contract.pdf`, which reads `Unavailable`.
- `files-menu` is the long-press sheet with `Open`, `Download` and `Show in chat`.
- `files-viewer` shows the file, its name with `<n> / <total>`, a strip of the filter's files, `Download` and `Close`.
- `files-chrome` is the header, caption and strip. A tap on a picture or on text hides them and the next tap brings them back; they stay hidden while paging. Cards and delivered pages always keep them.
- `files-empty` reads `No files yet` in a DM without files.
- `file-card` is a delivered file in the chat itself, in a DM, a project thread and a Session: a card as wide as an agent's bubble may grow, with a preview on top (a PDF's first page, the picture of an SVG, the first lines of a text or Markdown file, or the type glyph), then the type and the name. It carries no size, Open or Save: the whole card is one button `Open <name>`.

## How to get to it (user POV)

- Open a DM and tap `Library` at the right of the header, or tap the agent's pill and then the `Library` row.

## Driving it with control-manor-mobile

Preconditions: `doctor` is green. The fixture answers `get_dm_files` with twelve files for Marlow's DM and none for any other DM. The newest is the delivered page `week-overview.html` (kind `file`, `page: true`, see `delivered-pages.md`). The commands below leave out `node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs`.

- **Open.** `tap --name "Open menu"`, `tap --name "Agents"`, `tap --name "Marlow, Chief of staff.*"`, `tap --name "Library"`. Expect `This week` with five rows of nine and `Show more`, and `Older` with three.
- **Filter.** `tap --name "Media"` leaves the five pictures.
- **Viewer.** `tap --name "splash-icon.png"` shows the picture and `4 / 12`. A strip thumbnail steps: `tap --name "release-note.md"` shows the rendered markdown, `tap --name "planning.pdf"` the card with `Open` and `Download`. `tap --name "Close"` goes back.
- **Note.** `tap --name "Files"`, `tap --name "Show more"`, `tap --name "garden-plan.md"`. Expect the title, five chips, no YAML, and wikilinks as plain labels; only code keeps its brackets.
- **Tap to hide.** From a Maestro flow, `tapOn: {point: "200,400", retryTapIfNoChange: false}` on a picture or a note, then `assertNotVisible: "Close"`; the same tap again shows it. A picture waits out the double tap first, and without `retryTapIfNoChange: false` Maestro may tap twice.
- **Unavailable.** `tap --name "contract.pdf"` opens the card with `This file is no longer available in Manor.`, both actions disabled and no `Download` in the header.
- **Menu.** `long-press --name "icon.png"`, then `tap --name "Show in chat"` returns to the DM at that message.
- **Empty.** Back to Agents, `tap --name "Sage.*"`, then the same door.
- **Delivered pictures.** Near the foot of Marlow's DM two turns handed files over: two pictures without cards, then a picture with the cards `planning.pdf` and `release-note.md`. `tap --name "Open icon-dark.png"` opens the viewer over that message's pictures, `1 / 2`, with `Download`.
- **File cards.** Three rooms hold one turn (`Send me the kitchen files.`) that delivered `invoice-kitchen.pdf`, `trip-notes.md`, `floor-plan.svg` and `site-photos.zip`, each under its own `/media/files/<turn>/<n>/fixture`: Marlow's DM (`chat-dm-marlow`, just above the newest turn), the `Notities` thread (`chat-thread-notes`, above the page turn) and the Single Session `Delivered files` (`chat-delivered-files`, under Standalone sessions; `xcrun simctl openurl <udid> manor:///chat/chat-delivered-files`). The Session opens on the last two cards; the others need a Maestro `swipe` from a hand-written flow (`swipe: { start: "50%, 35%", end: "50%, 70%", duration: 600 }` steps up about two cards). Start the swipe inside the transcript: one that starts on the proposal tray of the DM or the thread does not scroll. In each room the card ends where an agent bubble ends, also in the thread and the Session, whose replies are plain text. Evidence in `evidence/file-cards/`. The fixture answers a byte range and `?preview=1` as the Mac's media route does, the PDF's first page through the server's own previewer.
- **Card tap.** `tap --name "Open trip-notes.md"` reads the rendered note in the viewer, which holds `Download`; `Close` goes back. `tap --name "Open invoice-kitchen.pdf"` takes the in-app browser, which has the share sheet. `planning.pdf` is a stub the previewer cannot draw, so its card keeps the PDF glyph, and a tap on it shows an empty document. When the proposal tray covers a card, swipe the transcript up, read the card's points from `snapshot` once it is on screen, and tap by point from a hand-written Maestro flow run with `maestro --device <udid> test <flow>`.

## Gotchas

- The screen title is `Library` and `Files` is only a chip, so `tap --name "Files"` on the screen reaches the chip.
- The CLI has no swipe, so stepping in the viewer goes through the strip. A horizontal swipe needs a Maestro flow.
- `Download` opens the system share sheet, which Maestro cannot dismiss by label. Prove it by hand.
- A PDF card's first page is drawn by the fixture host's `sips`, so it shows only when the fixture runs on macOS.
