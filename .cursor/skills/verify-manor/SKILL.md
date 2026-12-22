---
name: verify-manor
description: Verify Manor desktop or web behavior using its isolated fixture and feature map. Use for a requested UI verification pass or after changes to desktop or web interactions.
---

# Verify Manor

Proof is the desktop web app in a headless Chromium, on this Session's own **spike**: a build of the current tree, a mock driver and a fixture roster (Marlow, Sage, Smith). For the phone app use `verify-manor-mobile`.

## The round

Finish the code first: typecheck and tests before the spike, then one round for everything you claim. Read the feature file for your surface in `features/` (index in `features/README.md`), then:

```bash
C=.cursor/skills/verify-manor/control-manor.mjs
node $C launch
node $C run <<'EOF'
click --role button --name Sessions --exact --within navigation
click --role button --name "New session" --exact
fill --composer --value "ping"
click --role button --name Send --exact
wait-settle
screenshot --path .cursor/skills/verify-manor/evidence/composer-send/sent.png
EOF
```

- **`launch`** installs what is missing, rebuilds only what changed, and prints what it did. Run it again before each round: a drive command refuses to run against code that changed since. A reused server keeps the chats of the round before; `launch --fresh` starts over with an empty fixture.
- There is no teardown step. Manor stops the spike when the Session settles or sits idle. `cleanup` stops it at once, for a launch that went sideways.
- After a failed drive run `doctor`. It must report `spikeHttp: 200`, `webCurrent` and `serverCurrent`. `live43179Http: 200` is normal and no reason to drive that port.

## Drive

Give every step you already know to one `run`, one command per line. Each separate command costs you a round trip. The most used ones:

`home`, `click <locator>`, `fill <locator> --value <text>`, `type --text <text>`, `press --key <key>`, `hover <locator>`, `snapshot [--aria] [locator]`, `screenshot --path <file.png> [locator]`, `resize --width <px>`, `scheme --value dark`, `wait-settle`.

A locator is `--role <role> --name <name>`, plus `--exact` for a whole-name match, `--nth <i>`, or `--within <landmark role>` / `--within-name <name>`. `--composer` is the message box. All other commands (drag, wheel, drop files, attach, colour picker, the server's clock) and flags are in `reference/commands.md`. Stand-ins for the Browser tabs, Artifacts, a pasted picture, scripted mock replies and Antigravity usage are in `reference/stubs.md`.

Stable handles:

- Rail landmark `navigation "Destinations"` with doors `Agents`, `Sessions`, `Mail`, `Knowledge`, `Design`, `Scheduled tasks`, `Plugins`, `Usage` (`Artifacts` only with its stub). A fresh browser lands on Agents.
- The window's top bar is `banner "Top bar"`: `Hide sidebar` / `Show sidebar`, `Back`, `Forward`, `Search`, then each pane's breadcrumb, its `navigation "Panels"` doors and, in a split, `Close pane`. The rail stays the first navigation landmark in the page, so `--within navigation` still hits it.
- Sidebars are `navigation "<Title> navigation"` (Agents, Sessions, Reminders, Knowledge), with the destination's creation buttons in their title row. Search sits in the top bar: `click --role button --name Search --exact --within banner`.
- Headless Chromium has no desktop bridge, so it shows the full-screen arrangement (lead controls over the rail, no traffic-light corner). Real lights only come from the Electron shell.
- `New session` in the Sessions sidebar needs `--exact`, because a new Session's own row is called `Open New Session` (seeded project `Manor`). New Sessions open as Single. The spike has no classifier key, so no Auto switch or label shows anywhere; Auto's own UI cannot be proven here.
- In a split both panes carry a `navigation "Panels"` with same-named doors; `--nth 1` after `--role button --name Session --exact` takes the right pane's.
- The message box is `--composer` (`[data-composer-editor]`); it has no accessible name.
- `Send` (pass `--exact`); `Stop` only while a turn runs with an empty draft.
- Search dialog `Search`, combobox `Search chats, messages, notes and reminders`; Scheduled page tablist `Scheduled task kind`.

## Evidence

- Check state through text: `snapshot`, scoped to one element and piped to `grep`. A `click` that passes already proves its name exists. Take a screenshot only for a state you claim, or where only pixels can answer.
- Look at the `preview` a screenshot prints, never at the full-size file. Hand the full-size `path` to `goal_reached`.
- Write under `.cursor/skills/verify-manor/evidence/<feature>/`: the action and the state it led to. A sent message must show the mock's reply.

## Never

- Live Manor on 43179 or `pnpm dev` on 5173. Do not open, click or stop them, and never kill by process name.
- A server you started by hand, or `pnpm desktop:spike-server`. `launch` gives the server its own HOME and blanks the keys in `apps/server/.env`, which is what keeps live chats and mail out of reach.
- `pnpm desktop:spike` (Electron), unless the proof is about the native shell itself.

This file, `reference/` and `features/` hold all you need to drive the spike; do not read the scripts for it.
