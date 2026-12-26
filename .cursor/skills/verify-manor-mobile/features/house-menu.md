# House menu

The house menu is the phone's room list. It sits behind the page in a drawer and replaces the current room rather than stacking a history of rooms.

## Sub-features

- `menu-open` opens the drawer from `Open menu`.
- `menu-rooms` lists the four tabs (Bots, Sessions, Knowledge, Search), then Artifacts, Scheduled tasks and Plugins. Usage is not a menu row; it is the pill in each tab root's header (`features/usage.md`). The current room wears its solid glyph.
- `menu-replace` navigates by replacing the current room.
- `menu-close` dismisses the drawer with `Close menu`.

## How to get to it (user POV)

- On any room (Bots by default), choose `Open menu`.
- Choose a room label (`Bots`, `Knowledge`, …).
- Tap the dimmed page (`Close menu`) to stay on the current room.

## Driving it with control-manor-mobile

Preconditions:

- App is on Sessions with the drawer closed.

- **Open drawer.** Run `tap --name "Open menu"`. The menu title `Manor` is visible with room labels including `Bots`.
- **Go to Bots.** Run `tap --name "Bots"`. The room title is `Bots` and the direct chats with `Marlow`, `Sage`, and `Smith` are listed.
- **Return to Sessions.** Run `tap --name "Open menu"` then `tap --name "Sessions"`. The inbox is showing again.
- **Plugins.** Tap `Plugins`, then the `Connectors` / `Skills` / `Suggestions` tabs. The fixture serves Linear and an unavailable Figma, Humanizer (12 uses) and Retro, and one suggestion per group (Needs a decision, Watching, History).
- **Artifacts follows the Mac.** The fixture starts with a vault and mymind, so it is listed. Run `kill -USR2 $(lsof -tiTCP:43182 -sTCP:LISTEN)` with the drawer open; the `Artifacts` row leaves and `Knowledge` stays. Send `USR2` again and it comes back. `fixture.log` prints `Vault and mymind absent` / `available` per flip.
- **Proof.** Capture Bots after the replace. Run `screenshot --path .cursor/skills/verify-manor-mobile/evidence/house-menu/after-bots.png` and `snapshot --path .cursor/skills/verify-manor-mobile/evidence/house-menu/after-bots.hierarchy.xml`. Artifacts show `Bots` and `Marlow`, not the live household.

## Gotchas

- `home` does not load changed JavaScript. Run `refresh` before trusting a screenshot of new code.
- Rooms `replace` each other. There is no back-swipe through visited rooms; the way out is the menu again.
- Chat (`/chat/[id]`) and new-chat use `Back` / `Close`, not `Open menu`.
- Signal the fixture's listener, not `fixturePid` in `.run/state.json`. That pid is the `tsx` wrapper, which `USR2` kills while the real server keeps running and `cleanup` then misses it.
- A host label of the maintainer's Tailscale name means the wrong websocket.
