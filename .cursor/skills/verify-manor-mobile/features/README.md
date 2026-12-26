# Manor mobile verification map

This directory is the maintained source for verifying user-facing Manor **phone** behavior on the isolated iOS Simulator fixture. Read the index before driving, then use the matching feature file as the recipe.

## Baseline preconditions

- Drive the custom Expo dev client on a **booted iOS Simulator** only.
- Fixture websocket `ws://127.0.0.1:43182/ws`. Live Manor is `43179`. Desktop spike is `43180`.
- `launch` ends on the Agents tab and has checked the fixture, the Simulator and the app by then. `doctor` is for when something is off.
- Auth off. Fixture roster is Marlow (CoS), Sage, Smith, Wren. Fixture inbox includes `Mobiele inbox voor Manor`.
- Never drive the maintainer's phone, Expo web, or an instance you did not health-check. Never kill 43179.

## Driving conventions

- Start every recipe from a tab root with the drawer closed unless it says otherwise.
- Put the steps of a recipe you already know in one `run`. The one-line commands in the recipes name the labels; they need no command each.
- Prefer accessibility labels over coordinates. UI copy is English; the seeded chat content is Dutch.
- Treat every command as literal.
- Close the house menu (`Close menu` or pick a room) before the next feature so the next recipe starts from a closed drawer.
- Do not remove proof artifacts during cleanup.

## Proof and skip reporting

- Capture the user action and the resulting Simulator state, not only the final screen.
- UI proof is a Simulator PNG plus the screen text the last command printed. Expo web and desktop-spike screenshots are invalid.
- Record the feature ID and entry point used with every artifact.
- Report an unreachable path with the attempted command and the unmet precondition.
- If `launch` exits 2 (no Mac / no Xcode), write `PROOF-BLOCKED.md` under that feature and stop.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features`
2. `How to get to it (user POV)`
3. `Driving it with control-manor-mobile`
4. `Gotchas`

## Features

- [Project inbox](./project-inbox.md) covers Sessions and opening a fixture thread.
- [New project chat](./new-project-chat.md) covers Compose through the project picker.
- [House menu](./house-menu.md) covers the drawer rooms.
- [Usage pill](./usage.md) covers the tab roots' usage rings and the usage sheet with its pace marks.
- [Direct chats](./direct-chats.md) covers the Agents room (direct chats) and opening Marlow.
- [Agent overview](./agent-overview.md) covers a DM's header pill, the overview with Name, Title and Model, and its read-only lists.
- [DM files](./dm-files.md) covers a DM's Library button and overview row: the library, its filter, the long-press menu, the viewer and the empty state.
- [Delivered pages](./delivered-pages.md) covers delivered HTML files drawn inline in a chat, their row and the full-screen viewer.
