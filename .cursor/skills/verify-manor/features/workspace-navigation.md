# Workspace navigation

A permanent left rail (`Destinations`) switches between places: Bots, Sessions, Design, Scheduled tasks, Plugins, plus host-dependent Browser, Mail, Knowledge, Reminders and Artifacts. Bots, Sessions, Knowledge, Reminders, Mail and Design open a sidebar named `<Title> navigation`. A fresh browser lands on Bots. A new Session starts from the Sessions sidebar.

## Sub-features

- `nav-rail` exposes the rail as navigation `Destinations`; the current door carries `aria-current="page"`.
- `nav-bots` opens `Bots navigation` with the roster (spike: Marlow, Sage, Smith).
- `nav-sessions` opens `Sessions navigation` with `New session`.
- `nav-new-session` opens the draft stage in project `Manor`.
- `nav-doors` covers the doors without a sidebar (Artifacts, Scheduled tasks, Plugins) and the `Usage` modal.
- `nav-arrange` covers hiding, restoring and reordering the rail's doors, and reordering its pinned bots.
- `nav-meter` covers the resource meter at the rail's foot: hidden, warning and high, its popover, and the disk row to Storage.
- `nav-shortcuts` covers ⌘1 to ⌘9 (Nth visible door), ⌘N new session, ⌘S fold sidebar, ⌘K search, ⌘[ / ⌘] back and forward.

## How to get to it (user POV)

- Click a rail icon. Hover shows `Label (⌘N)`.
- In Sessions, the `+` beside `Standalone sessions` (`New session`, tooltip `New session in Manor (⌘N)`) opens a stage asking `What are we working on in Manor?`.

## Driving it with control-manor

Preconditions: start from `home`.

- **Rail and default.** Run `home`, then `snapshot --aria`. Expect `navigation "Destinations"`, `navigation "Bots navigation"` and `heading "Bots"` (level 2) with `New group` and `New bot`.
- **Sessions.** `click --role button --name Sessions --exact`. Expect `navigation "Sessions navigation"`, `heading "Sessions"` and an enabled `New session`.
- **New session.** `click --role button --name "New session"`, then `wait-settle`. Expect in `main` an h1 `What are we working on in … ?` containing `button "Project for this chat"` with text `Manor`, a `tablist "Chat mode"` with `Single` selected, no `switch "Auto mode"` (the spike has no classifier key, so the host has no Auto and the model picker shows instead), and `Send` disabled.
- **Doors without a sidebar.** One click each on `Artifacts` (needs its stub, see `reference/stubs.md`), `Scheduled tasks`, `Plugins`: no `… navigation` sidebar appears. `Design` opens `Design navigation`; it also names a door in a chat's `Panels`, so scope its click with `--within navigation --within-name Destinations`. `Usage` opens a modal titled `Usage`; close it with `press --key Escape`.
- **Arranging the rail.** `click --role button --name Design --exact --within navigation --within-name Destinations --button right` opens `Move up`, `Move down`, `Hide Design` and `Show or hide destinations…`, which lists every door as a `menuitemcheckbox` and stays open while you tick. With a door hidden, `Show or hide destinations` (three dots under the doors) opens the same list; its name and dot carry the attention of what is hidden. `drag --role button --name Mail … --dy -80` moves a door two places (40px each). A pinned bot (`Add to rail` in its row's right-click menu) drags the same way; dragged onto the stage it opens the split instead.
- **Resource meter.** Launch with `stubs/machine-load.js` (see `reference/stubs.md`), then `home`. `press --key Control+Alt+Shift+1`: no button named `Computer load`. `press --key Control+Alt+Shift+3` (memory 93%, CPU 78%): `Computer load, memory 93%, CPU 78%` appears above `Usage`. Clicking it opens the dialog `Computer running Manor`, where `Disk` opens Settings on `Storage` and `Memory and CPU details` opens the dialog `Memory and CPU` with this Mac's real processes, a few seconds later. To see a chat there, send it a message and start a process in its folder, `/tmp/manor-electron-spike/scratch/<chat id>`; its row opens the chat. `Refresh` beside `Close` reads again at once. Before each name stands the project's icon, the bot's face or the app's own icon (`/media/app-icon/`); the accessible tree does not show these, so look at a screenshot. Below 90% the meter shows only with the switch `Always show memory and CPU` on under Settings → `Appearance`; key 2 is then the warning state.
- **Split view.** Needs two Sessions; the row on stage offers no split. Send in a `New session`, then `click --role button --name "Open <other title>" --exact --button right` and `click --role menuitem --name "Open right" --exact`. Expect two `Close pane` buttons.
- **Proof.** `snapshot --aria` and `screenshot` after the Sessions click and after New session.

## Gotchas

- `Sessions` also matches `Sessions, a session is done` when a door needs attention; pass `--exact` for the plain name, drop it when attention is expected.
- Reminders, Browser, Mail, Knowledge and Artifacts appear only when their host is present, so ⌘N numbering shifts with the visible doors. The headless spike shows Reminders.
- "Workspace navigation" is only the sidebar name when no destination panel is open. Do not wait on it.
- New Sessions open as Single with a manual Opus 5.5 High pick and no Auto switch, because the spike host has no Auto; the mock driver still answers, nothing reaches a provider.
