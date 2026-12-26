# Direct chats

Agents is the messaging inbox: pinned agents sit on top, chief of staff first, and every other DM or group sits in recency order. Tapping a persona without a DM asks the fixture to create one.

## Sub-features

- `direct-open` opens the Agents room from the house menu.
- `direct-cos` shows Marlow as the fixture chief.
- `direct-open-dm` opens the row `Marlow, Chief of staff, …`.

## How to get to it (user POV)

- Open the house menu, choose `Agents`.
- Choose the row `Marlow, Chief of staff, …`.

## Driving it with control-manor-mobile

Preconditions:

- Fixture roster marks Marlow `isCos` and includes `chat-dm-marlow`.

- **Open Agents.** Run `tap --name "Open menu"` and `tap --name "Agents"`. The room title is `Agents`.
- **Open Marlow.** Run `tap --name "Marlow, Chief of staff.*"`. A thread with `Back` is showing.
- **Proof.** Capture the Agents list before opening. Run `screenshot --path .cursor/skills/verify-manor-mobile/evidence/direct-chats/list.png` and `snapshot --path .cursor/skills/verify-manor-mobile/evidence/direct-chats/list.hierarchy.xml`. Artifacts show `Agents` and `Marlow`.

- **Memory in a consultation.** An earlier seeded turn of Marlow's asks Sage and wrote a memory line. The thread shows `2 messages with Sage` (one line for the send and its reply, opening the view-only pair `Marlow and Sage`) and no memory row, then `Messaged Smith` (no reply yet). `long-press --name "Ik vraag het Sage; haar antwoord volgt."` opens the action sheet with `Memory updated.*`, which opens the added line.

- **Result cards in Smith's DM.** `tap --name "Open menu"`, `tap --name "Agents"`, `tap --name "Smith.*"`, then `tap --name "Ready, Export a chat as Markdown"` in the bar to bring the cards in. The Ready card has two choices, each with a no-change option (`Keep it as is`, `Title only`): Confirm stays disabled until both are picked, and `Skip empty chats` or `Add the date` opens Follow up instead. It has three screenshots (`Open icon.png`, …) served by the fixture under `/media/evidence/`; a tap opens the viewer at `1 / 3` and a horizontal `swipe` step in `run` steps on. `Close image` closes it. Above it a confirmed result reads `Merge blocked` with its reason and `Open Session`.

## Gotchas


- Creating a missing DM is a write. Prefer the seeded Marlow DM so the fixture only has to list, not persist.
- Sessions and Agents are different rooms (`/sessions` vs `/`). Do not treat a project inbox row as a DM proof.
