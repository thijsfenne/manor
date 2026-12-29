# Onboarding

The first minutes in an empty workspace: five numbered steps (About you, Subscriptions, First bot, Connectors, Permissions) with a live stage beside the form, which then turns into the first chat. It only shows for a house that has no bot and never finished it. Everything behind it is a stand-in on the spike: providers, sign-ins, macOS permissions and the bot's replies.

## Sub-features

- `onboarding-about` needs a name; work and language are optional and preview on the stage. It writes `user-core.md` in the memory folder, unless that folder already has notes.
- `onboarding-subscriptions` lists four providers. On the spike Claude is signed out, ChatGPT has an ended plan, Google can be installed and Grok shows its instructions. The first one that works wakes the bots on the stage one by one.
- `onboarding-bot` creates the prefilled assistant; Shuffle and Change look change its face.
- `onboarding-connectors` connects apps, an MCP address and an existing Composio key. The same tiles stand under `Connect an app` on Plugins → Connectors.
- `onboarding-permissions` reads Screen Recording and Accessibility from the desktop stub.
- `onboarding-resume` comes back to the same step after a reload or a server restart.

## How to get to it (user POV)

- Open Manor for the first time. There is no other door, and finishing it closes it for good.

## Driving it with control-manor

Preconditions: launch with `MANOR_VERIFY_FIRST_RUN=1 MANOR_VERIFY_INIT_SCRIPT=$PWD/.cursor/skills/verify-manor/stubs/desktop-permissions.js` and `--fresh` for a new Mac. That mode uses an empty SQLite store and mock providers; without `--fresh` the store and the memory folder stay, which is how a restart is tested. Then `home` and `resize --width 1280 --height 860`.

- **About you.** `fill --role textbox --name "What should your bots call you?" --value "Robin"`, `click --role button --name Continue --exact`. Expect `/tmp/manor-electron-spike/memory/user-core.md` with the name.
- **Subscriptions.** `click --role button --name "Sign in to Claude"`, wait 2 seconds. Expect `Ready`, the bots waking on the stage, and `Continue`.
- **First bot.** `click --role button --name "Create Nora"`. Expect the Connectors step.
- **Connectors.** `click --role button --name "Connect, Notion"`, wait 3 seconds. Expect `Notion, connected` and `Nora can use 1 app`. For a failure, press `Another app` and connect `https://mcp.fail.example.com/mcp`. `Connect, GitHub` shows the code `WDJB-MJHT` in a dialog and lands after 9 seconds. `Connect, Gmail` opens `Set up Google`: `drop-files --role button --name "Drop the JSON file, or choose it" --file <json>` with `{"installed":{"client_id":"1-abc.apps.googleusercontent.com","client_secret":"made-up"}}` connects it, and Google Calendar and Google Drive then connect without a dialog. A file with `web` instead of `installed` is refused in the dialog. The Slack tile is hidden, as in the real app, until `launch` runs with `MANOR_MOCK_SLACK=1`. With `MANOR_MOCK_APPLE=denied` on `launch`, `Allow, Apple Calendar` first says macOS refused and connects a moment later, as after the switch in System Settings.
- **Resume.** Run `launch` again without `--fresh`, then `home`. Expect the same step with the bot and the connected apps.
- **First chat.** `click --role button --name "Skip for now"` on Connectors and on Permissions. Expect the bot's DM with its first question, `1/3`.
- **Proof.** Compare each step in dark, in light (`scheme --value light`), at 960×700 (the stage gives way to the bot's face above the First bot form) and with `scheme --value dark --motion reduce` (the bots are awake at once).

## Gotchas

- `--name Done` also matches the finished steps' buttons; add `--exact`.
- Real sign-ins and macOS prompts cannot run here. They need the signed app and the user's own hands.
- The workspace underneath mounts only when the onboarding leaves, so there is no rail to look for before that.
