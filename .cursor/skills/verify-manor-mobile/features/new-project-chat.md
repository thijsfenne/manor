# New project chat

Compose starts a project conversation: pick a host project (or add a folder), then write the first message. The Mac remains the filesystem host; there is no iPhone document picker.

## Sub-features

- `compose-open` opens `/new-chat` from the inbox control.
- `compose-pick-project` chooses a fixture project.
- `compose-draft` shows the first-message composer for that project.
- `compose-close` returns to Sessions without creating a chat.

## How to get to it (user POV)

- On Sessions, choose `New session`.
- Choose `Start a Session in Manor`.
- Type in the field whose placeholder is `Ask anything…`.
- Choose `Close` on the project picker to leave without sending.

## Driving it with control-manor-mobile

Preconditions:

- Sessions inbox is showing and the fixture directory includes project `Manor`.

- **Open compose.** Run `tap --name "New session"`. The header title is `Choose project`.
- **Pick Manor.** Run `tap --name "Start a Session in Manor"`. The header becomes `New Session` and the composer placeholder is `Ask anything…`.
- **Leave.** Run `tap --name "Back"` then `tap --name "Close"`. Sessions is visible again.
- **Proof.** Capture the project picker before leaving. Run `screenshot --path .cursor/skills/verify-manor-mobile/evidence/new-project-chat/picker.png` and `snapshot --path .cursor/skills/verify-manor-mobile/evidence/new-project-chat/picker.hierarchy.xml`. Artifacts show `Choose project` and `Manor`.

## Gotchas

- Sending a first message needs a fixture `create_chat` ack. This map's first proof stops at the picker so a mute fixture cannot fake a live send.
- `Add folder` opens folder browse against the fixture listing under `/tmp/manor-mobile-verify`. Do not browse real home paths.
