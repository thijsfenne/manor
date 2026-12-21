---
name: verify-manor-mobile
description: Verify Manor phone behavior in the isolated Expo iOS Simulator fixture after mobile interaction changes or an explicit mobile verification request.
---

# Verify Manor mobile

Primary surface is the **native Expo custom dev client** (`apps/mobile`, bundle `com.thijsfenne.manor`). Proof is the **iOS Simulator**, not Expo web, not a browser, not Electron, not the desktop spike on 43180.

This skill is separate from `.cursor/skills/verify-manor` (desktop/web). Do not overwrite, extend, or reuse that skill as the mobile driver.

## Working cheaply

Every image you read stays in context and is paid again on every later call, so a verification run is mostly screenshot cost. Three rules:

1. **Check state through text while you build.** `snapshot` without `--path` prints the screen as one line per labelled element (`"label" text="…" [selected] [x1,y1][x2,y2]`, points), about 1 KB instead of the 150 KB dump; pipe it to `grep`. A `tap`/`fill` whose label is not on screen fails non-zero, so a passing command already proves the handle exists.
2. **Screenshots only for the final evidence round**, or where only pixels can answer (layout, colour, clipping, keyboard overlap). One per state you claim, not one per step.
3. **Read the preview, never the original.** `screenshot` writes the full-size Simulator PNG at `--path` (that file is the evidence for a result card) and a 400px-wide `<name>.preview.png` beside it, about one pixel per point and still legible. It prints both paths; open only `preview` with your image reader.

This file, `features/` and the fixture map below list every command, flag, handle and seeded record you need. Do not read `control-manor-mobile.mjs`, `fixture-server.mjs` or the Maestro flows to work out how to drive them; if something is missing here, that is a bug in this file.

## Isolation

- **Never** `ws://127.0.0.1:43179/ws` or `localhost:43179`. That is live Manor.
- **Never** the maintainer's real phone, TestFlight install, or Tailscale `wss://…tailnet.ts.net/ws`.
- **Never** the live household roster. The fixture seeds Marlow / Sage / Smith.
- **Never** treat Expo web (`pnpm --filter @manor/mobile web`) or a Chromium screenshot as mobile proof.
- No pairing: launch points the app at the fixture with `EXPO_PUBLIC_MANOR_DEV_SERVER` and sets `EXPO_NO_DOTENV=1`, so `apps/mobile/.env.local` cannot pull the live house. `MANOR_MOBILE_VERIFY_PAIR=on` leaves the override out to prove the Connect screen.
- Fixture WebSocket is **`ws://127.0.0.1:43182/ws`**. Port 43180 is the desktop spike; do not steal it.

If this machine is not macOS with Xcode, stop. Report proof as blocked: need a Mac cloud worker / private Mac worker. Do not invent a web substitute.

## Launch

From the Manor repo root, in the plain checkout or in a per-chat worktree:

```bash
node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs launch
```

`launch` needs no manual setup. In order, it:

1. Takes the phone verify lease (below), waiting in line when another run holds it.
2. Installs missing dependencies from the lockfile, never changing it: the mobile app and its workspace packages (`pnpm install --frozen-lockfile --filter @manor/mobile...`, which also gives the fixture its `tsx`) and the skill-local `ws` (`npm ci`). Idle worktrees have every `node_modules` stripped, so this runs on the first launch there. A checkout that has them skips it.
3. Starts the skill-local fixture on **43182**.
4. Boots its own simulator, `Manor Verify` (or the name in `MANOR_MOBILE_VERIFY_SIMULATOR`), by udid. When this Mac has no device of that name it creates one with `xcrun simctl create`, on the newest iOS runtime as its newest iPhone Pro. Any other booted simulator (the desktop Simulator panel, another project, one booted by hand) is never adopted, driven or shut down; `Manor Verify` boots beside it.
5. Makes sure the dev client is on `Manor Verify` (see below); a newly created device gets it like any fresh one.
6. Starts Metro on **8088** with fixture env (`--host lan` so the Simulator can reach `127.0.0.1`; Expo `--localhost` binds IPv6 only on this Mac) and waits until it answers.
7. Launches `com.thijsfenne.manor`, restarting a running app (it would otherwise keep the JavaScript it loaded before and show stale client code), and **waits until the app has rendered**: Metro reports `iOS Bundled`, then Maestro sees the `Open menu` label (`Connect to your Mac` in pair mode) twice in one Maestro flow. On a fresh simulator each pass first dismisses the notification permission alert (`Allow`) and the dev client's onboarding sheet and dev menu (`Continue`, `Close`), so evidence screenshots show the Agents list. A cold bundle takes about 35s. On a timeout it exits non-zero and names the Metro log; budgets are `MANOR_MOBILE_VERIFY_BUNDLE_TIMEOUT_MS` (240000) and `MANOR_MOBILE_VERIFY_RENDER_TIMEOUT_MS` (180000).

Ready when `launch` exits 0: screenshots taken now show the Agents tab, not the splash. Its title is `Agents`.

**After an edit to app code, run `refresh`.** A Metro that is already up has served the bundle from before the edit (seen 2026-12-06: its log says `iOS Bundled … (1 module)` and the app shows the old code), so the old client code would pass as proof. `refresh` stops this run's Metro, starts a fresh one that bundles every module again, and restarts the app; the Simulator stays booted and the native build is reused unless its inputs changed. A second `launch` on a running run does the same.

**One run at a time.** Every checkout shares one simulator and the fixed ports, so one run at a time owns them through a machine-wide lease (`~/.manor/verify-mobile.lease.json`). `launch` queues for it in arrival order and prints its place, who holds it and since when (`chat 1a2b3c4d, checkout /path, since 14:02 (12 minutes)`). A holder whose processes are all gone, or whose checkout was removed, is taken over (`reclaimedLease` in the JSON). The stale rule below still applies to an abandoned holder that is alive. A run that has not been driven for 5 minutes (`MANOR_MOBILE_VERIFY_IDLE_MS`) gives the simulator to a waiting launch through its own `cleanup`, even while its chat is still working; a command that is running counts as use, so a long `launch` is safe, though a command that hangs longer than 30 minutes no longer counts as use. So do the verification round in one go. A run that nobody drives and nobody queues for is shut down after 10 minutes (`MANOR_MOBILE_VERIFY_SHUTDOWN_MS`) by its own detached idle watch, which `launch` starts: it stops Metro and the fixture and shuts the Simulator down when this run booted it, so a finished chat that never ran `cleanup` no longer leaves 9 GB of RAM in use. A `launch` that ends with nothing of its run left alive shuts down the Simulator it booted the same way. The next `launch` boots it again. `launch` waits as long as the queue moves or the run in front is being used, with no total limit, so with several chats waiting it can take an hour or more. Run it like this:

1. Start `launch` as a background command when the shell tool can do that, otherwise with the longest timeout it allows. Keep that one job: wait for it to finish, then read its final output and exit status. Do not start a second `launch` beside it.
2. Ready is exit 0 and the JSON with `"ok": true`. Until then, run no drive commands.
3. If the shell tool ended the command at its own timeout before `launch` finished, that is not exit 3: run `launch` again. It queues again, at the back.
4. While it waits, other work that needs no simulator can go on.

- **Wait.** Never stop, clean up or signal another run's processes yourself, and never work around the lease (another lease file, another simulator, driving without `launch`).
- **A drive command that exits 3** (`home`, `tap`, `long-press`, `fill`, `snapshot`, `screenshot`) means this run lost the lease, which is to be expected after a pause: the screen belongs to another run. Run `launch` again; it waits its turn.
- **`launch` that exits 3** means the run in front neither used the simulator nor gave it up for 40 minutes (`MANOR_MOBILE_VERIFY_STALL_MS`), which means something is broken, or this checkout's run belongs to another chat. Finish and report the work without screenshots, say so in the report, and do not ask the user what to do.

Fixture 43182 and Metro 8088 are fixed ports shared by every checkout. If another checkout's run still holds one once `launch` has the lease, `launch` looks at that run:

- **Stale** (over a day old, or its owning chat has no running turn and left it alone for 15 minutes; never while that chat has a turn running): `launch` runs that checkout's own `cleanup`, prints `Stopped the stale verify run …` on stderr and lists it as `stoppedStale` in its JSON, then goes on. Only the process groups that run recorded and claimed are signalled, and a run with a `MANOR_VERIFY_MOBILE` marker only while a group member still carries it. No asking the maintainer first; this is a standing rule for stale runs, never for live Manor (43179). The same goes for a stale lease holder.
- **Checkout gone** (the worktree was removed under the run, so its state file and its `cleanup` went with it): the run is stale at any age, unless the chat it names in `MANOR_VERIFY_MOBILE_CHAT` has a turn running. `launch` stops the listener's own process group and reports it the same way. It does so only when every process in that group carries this skill's variables, never for its own group, and it checks all of that again before each signal. A group that also holds anything else is refused like an unidentified run.
- **Not stale** (for example a run started by an older copy of this script, which takes no lease): `launch` waits for it by the same rule, printing its owner (chat, checkout, age) at most once a minute, and exits 3 when the same listener holds the port for 40 minutes.
- **Not a run Manor can identify** (no state file in a checkout that still exists, or the listener is not in a group that state names), or a stale run whose cleanup did not free the port: `launch` refuses at once and names the owner, or the pid when it cannot tell.

The stale rule lives in `../verify-manor/stale-run.mjs`; `node --test .cursor/skills/verify-manor/stale-run.test.mjs` covers it, and `node --test .cursor/skills/verify-manor-mobile/lease.test.mjs` covers the lease.

Keep `apps/mobile/.env.local` in place. `EXPO_NO_DOTENV=1` alone does not keep it out: Expo's development bundle reads `.env*` files at runtime and lets them win, which ships the live Tailscale socket. `apps/mobile/metro.config.js` drops the dotenv watcher extensions under that flag, and `launch` starts Metro with `--clear` because the file map cache is shared with ordinary dev runs. `launch` points the app at the fixture with `EXPO_PUBLIC_MANOR_DEV_SERVER`, which only a development build honours and which skips pairing. Run `doctor` before driving. If the app reaches live Manor or shows the Connect screen on an ordinary run, stop the drive and check the served bundle for `ts.net` before retrying.

After finishing verification, always run `cleanup` immediately; if a Session turn ends without running `cleanup`, its `idle-watch` shuts down the Simulator, Metro, Maestro and fixture after 10 seconds (`MANOR_MOBILE_VERIFY_OWNER_DONE_MS`) instead of idling for 10 minutes.

The build, Metro, Maestro and the fixture run under the macOS utility clamp (`taskpolicy -c utility`) with capped worker and job counts (`--max-workers 2`, `xcodebuild -jobs`), and nothing opens `Simulator.app`, so foreground work on the Mac wins while a free Mac still gives the run every core. Background priority (`taskpolicy -b`) is not used: it confines work to the efficiency cores, where the same CPU work measured 13 times slower, which turns a 15 minute build into hours. The simulator keeps its own priority, because a slow device is what makes a flow time out.

### Dev client, native fingerprinting and the Xcode 27 SIGTRAP

The native binary is fingerprinted (`native-fingerprint.mjs`) over `apps/mobile/package.json` dependencies, `pnpm-lock.yaml` mobile dependencies, `app.json` / `app.config.*`, `plugins/`, `modules/`, native assets, and any local `apps/mobile/ios/` native inputs (`Podfile`, `Podfile.lock`, Xcode project and native sources). Built `.app` bundles are cached in `~/.manor/verify-mobile-cache`, one per source hash and `ios/` hash, keeping the latest 3. `launch` decides before booting the Simulator:

- Matching dev client already on `Manor Verify`: reused in place (no Xcode build).
- Matching dev client in `~/.manor/verify-mobile-cache`: installed via `simctl install` (no Xcode build).
- Native inputs changed, no cached match, or forced with `launch --rebuild` / `MANOR_MOBILE_VERIFY_REBUILD=1`: built headlessly before booting the Simulator (`expo prebuild`, `pod install`, `xcodebuild`, log `.run/build.log`), then cached and installed.

The build never runs `expo prebuild --clean`, which would wipe signing settings made by hand in Xcode. A missing `apps/mobile/ios` is prebuilt and marked with `.manor-verify-prebuild`; a marked one is prebuilt again, on top of itself, once its source hash changed. An `ios/` without the mark is somebody's own and is built as it stands, so after a config plugin or `app.json` change there, prebuild it yourself first. `--rebuild` skips the cache; Xcode still compiles incrementally from `ios/build`. Use it after a change the fingerprint cannot see: of `pnpm-lock.yaml` it reads only the entries of `apps/mobile` itself, so a native package that only another package depends on can move without changing it. A checkout without `ios/` takes the newest build of its sources, whichever checkout made it.

An Xcode 27 build without a scene manifest stops at launch with SIGTRAP ("UIScene life cycle is required for apps built with this SDK"). `apps/mobile` now adopts the scene lifecycle through `ios.enableSceneSupport`, so a new dev client runs unpatched. Only an older dev client (SDK 27 or newer, no `UIApplicationSceneManifest`) still gets the workaround, a copy whose recorded SDK is lowered and re-signed.

The patch is `xcrun vtool -set-build-version iossim 16.4 26.4 -replace -output …` on `Manor` and `Manor.debug.dylib`, then `codesign --force --sign -` on the dylib and the app. The copy lives in `.run/devclient` and `cleanup` removes it.

Teardown is `cleanup` below. It shuts down `Manor Verify` only when this run booted it, also after a relaunch of the same run; a `Manor Verify` that was already booted is used without being claimed.

## Doctor

```bash
node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs doctor
```

Must report `fixtureOpen: true` on `ws://127.0.0.1:43182/ws`, the booted `Manor Verify` UDID (empty before `launch`), and `appInstalled: true`. It also reports the dependency state, the Maestro path, the JDK it will use and `lease` (`holder`, `ours`: whether this checkout's run holds it, `waiting`: how many launches queue, `idleMinutes`: how long the holder has not been driven). Refuses 43179 and Tailscale WSS. `live43179Http: 200` is normal and is not a reason to drive that port.

On Linux or a Mac without Xcode, doctor exits **2** and prints `blocker` with the Mac-worker reason. That is the honest proof outcome here, not a green fake.

Run doctor before the first drive, after any failed drive, and before cleanup if the run went sideways.

## Drive

All actions go through the control CLI. Prefer accessibility labels from `apps/mobile` (Dutch UI copy) over coordinates.

```bash
node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs home
node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs tap --name "Open menu"
node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs tap --name "Agents"
node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs tap --name "Sessions"
node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs tap --name "New session"
node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs wait-settle
```

Stable handles from this repo:

| Handle | Where |
|---|---|
| `Open menu` | House chrome on every room |
| `Sluit menu` | Drawer backdrop |
| `Agents` / `Sessions` / `Knowledge` / `Search` / `Artifacts` / `Scheduled tasks` / `Plugins` | House menu rows (`HouseMenu.tsx`) |
| `Usage, .*` | The usage pill at the top right of every tab root (`UsageButton.tsx`); its label reads each ring (`Usage, Claude 38% left, Codex 29% left, 1 more` in the fixture). It opens the `Usage` sheet; its `Close` button or a swipe down closes it |
| Tab bar `Agents` / `Sessions` / `Knowledge` / `Search` | The native tab bar shares its labels with the menu rows, and `Search` also matches a search field's hint. Tap a tab by point instead, from a hand-written Maestro flow: `point: "18%,94%"`, `"39%,94%"`, `"61%,94%"`, `"82%,94%"` on the iPhone 18 Pro |
| `Search chats, messages and notes` | Search tab field; submit with `pressKey: Enter`, because `hideKeyboard` may tap a result |
| `New session` | Sessions compose button; Sessions has no search field of its own, the Search tab covers it |
| `Start een sessie in Manor` | New-chat project picker |
| `Open ${title}` / `Open settled gesprek ${title}` | Inbox rows |
| `Open gesprek met ${name}` | Direct list |
| `Stuur bericht` / `Stop antwoord` | Composer |
| `Connect to your Mac` / `Scan QR` / `Paste link` / `Paste the pairing link` / `Connect` | Connect screen (`ConnectGate.tsx`). **Must not appear** on an ordinary fixture run. To prove pairing, `cleanup` and launch with `MANOR_MOBILE_VERIFY_PAIR=on`: `launch` prints `pairingLink`; tap `Paste link`, `fill --name "Paste the pairing link" --value <link>`, tap `Connect`, and the house opens. End with `Forget this Mac` in the house menu, because the simulator's Keychain keeps the pairing for the next pair-mode run, then `cleanup` and launch again without the variable. |

`tap` / `fill` / `snapshot` need **Maestro** and a JDK. The CLI finds Maestro itself (`PATH`, then `~/.maestro/bin`) and the keg-only JDK (`JAVA_HOME`, then `/opt/homebrew/opt/openjdk@21`), so nothing needs exporting in a Session shell. It pins Maestro to the run's `Manor Verify` udid, because Maestro refuses to guess while a phone or a second simulator is also connected. Screenshots use `xcrun simctl io <udid> screenshot` and do not go through a browser.

`tap`, `long-press` and `fill` hand `--name` to Maestro, which matches the accessibility label **or** the visible text as a whole-string regular expression: `--name "Smith.*"` matches `Smith, Reviewer`, and a literal `.`, `(`, `?` or `+` in a label must be escaped or wildcarded (`--name "Usage.*"`).

**Reduce Motion.** Turn it on with `xcrun simctl spawn <udid> defaults write com.apple.Accessibility ReduceMotionEnabled -bool true`, then `launch`; write `false` back when done, because the device keeps it. With it on, Maestro's taps on the composer's `Send` and `Attach and insert` do not land (seen 2026-12-06, on the tree before and after that day's change; not yet checked on a real phone). To see a turn under Reduce Motion, start it from a second client instead: open a WebSocket to the fixture and send `{ "type": "send_message", "chatId": "chat-dm-marlow", "text": "…", "images": [], "quotes": [] }`.

**Motion.** A screenshot cannot show a transition. Record with `xcrun simctl io <udid> recordVideo --codec h264 --force <file>.mp4`, stop it with an interrupt signal, and cut a frame sheet with `ffmpeg` (`fps=20,crop=…,tile=1x16`); the recording holds about 20 real frames a second.

Read `features/` before inventing a path.

### What the fixture serves

The fixture is a static house plus a few reactions. Most rooms never answer a sent message: `Stuur bericht` gets an ack and nothing else, so prove a send by the user bubble, not by a reply. Four rooms answer like a real turn: Marlow's DM, the group `Huishouden`, the thread `Stilte` and the Session `Losse notities`. The message lands within 40ms, with any pictures it carried, queued (`dispatchState: 'pending'`) and `started` at 100ms as the server marks it, and the turn starts at 120ms, as fast as the real server. A tool row follows, then the reply streams at about 12s and settles at 14.5s. The turn runs on the model picked for the chat, so a pick of another provider in `Losse notities` (which starts on Opus 5.5) and a send shows the provider switch line. A screenshot right after the send tap catches the working state. In a DM that state is in the header: the pill under the face reads `Thinking…` for 3s, then `Reading…`, then `Writing…` while the reply streams, and the agent's name again once the turn settled. Three typing dots stand at the foot of the chat for the whole turn, from the send until the reply is in (label `<name> is replying`). The header's label keeps the name throughout (`Marlow, Chief of staff, Reading, overview`).

- **Projects.** `Manor` (thread `chat-thread-manor`), `Notities` (a quiet thread whose composer is on screen) and `Stilte` (a thread whose Session notes fold into one line per stretch: `1 answer · 1 update` (the question row opens to `Suggested · Ik zou kiezen voor “Rond”…`), an Accept card, then `2 Sessions done` opening to two Confirmed rows). The fixture's thread cards are written as the Single voice like real ones, so they show no mode; `Instellingen opruimen` carries one image and a linked folder, so its closed line reads `Opus 5.5, High, 1 image`, it opens to `Model` and `Prompt` rows, and `Worktree` shows beside Reject.
- **Roster.** Marlow (Chief of staff), Sage (Specialist), Smith (Reviewer), Wren (Engineer, DM history only, no composer).
- **Manor project chats.** `Mobiele inbox voor Manor`, `PWA navigatie afmaken` (settled), `Export a chat as Markdown` (Wren's Session with a Ready result, two choices of which `Keep it as is` needs no change, and three screenshots), `Achtergrondwerk` (turn still running with two helpers and a build), `Wekken`, `Live sessie`, `Codex live sessie`, `Losse notities` (Single, context ring 88k of 400k, pinned to Opus 5.5 High as Auto leaves it after a first turn, whose card ends on `Cache warm, 58 min` from a one-hour Claude cache write two minutes before launch; a sent message climbs it to 150k and 230k, shows Compacting the session from about 5.5s, drops to 40k at 9.5s and ends at 52k), `Exportknop` (started by the thread, running, asks three questions on one stepped card: `Ronde of vierkante hoeken?`, a format with three options, `Waar komt de knop?`).
- **Secret card.** `Token nodig` in Manor is a Single Session blocked on a `request_secret` card for `Vercel token`. Reach the field with `fill --name "Enter the value"`, because the label also names the card title. `Use once` records `Used once`, `Decline` records `Declined`, and neither keeps the value; relaunch the fixture to get the card back.
- **Notities.** `Weekmenu` (the thread forwarded one of the user's messages to it) plus eight Sessions, one per card shape and one more Working row: a proposal, Waiting (`Run the nightly build`, its turn ended while the shell `Build the nightly release` runs, so the Sessions screen shows a `Waiting` fold), Working without a streamed word (`Run the test suite`, a turn on tool calls that only the directory's `runningTurns` lists; its chat carries `planProgress` 2 of 7, so its row ends in a ring and `2/7`, while the Working `Package the desktop build` has no tasks card and shows nothing there), Needs you, Ready, Done and Confirmed. The Ready one, `Ship the PDF export` (reach it through `Sessions of this project`), changed three files and scrolls, so its footer shows the changes pill and, scrolled up, `Jump to latest` in one row above the result card.
- **DMs.** Marlow (two proposals waiting for Accept: `Fix the date labels`, `Draft the release note with the changelog`; scrolled up, a day-old exchange, a `Message from Sage` line and `Marlow stopped.` with one time line above the first bubble and one above today's; an hour before today's messages, three of Marlow's bubbles of growing length, a one-liner, a four-line paragraph and a long paragraph with a 16-item list, for bubble shape and padding; reach them through Search, `ochtendbuild`), Smith (result cards), Sage (a turn still running), Wren (history). The group `Huishouden` holds Marlow and Sage; Sage answers there.
- **DM files.** Marlow's DM lists twelve files behind the header's `Files` button (or its overview's `Files` row): nine this week (so `Show more` shows), newest the delivered page `week-overview.html`, three older, the oldest (`contract.pdf`) without bytes. Pictures and text are served under `/media/dm-files/`, the page under `/media/pages/1/<run>`. Every other DM lists none. See `features/dm-files.md`.
- **Delivered files.** A turn that handed over `invoice-kitchen.pdf`, `trip-notes.md`, `floor-plan.svg` and `site-photos.zip` stands in Marlow's DM, in the `Notities` thread and in the Single Session `Delivered files` (`chat-delivered-files`, under Standalone sessions), served under `/media/files/<turn>/<n>/fixture` with byte ranges and `?preview=1`. Each is a file card with its preview. See `features/dm-files.md`.
- **Delivered pages.** HTML files a persona delivered, drawn from the server's own sandboxed `?view=1` wrapper under `/media/pages/<n>/<run>`. Marlow's DM ends on `week-overview.html` (a bar chart with a `tip` line that reads `Hover a bar`), the `Notities` thread holds the same page in its last finished turn, and the Single Session `Delivered pages` (`chat-delivered-pages`, under Standalone sessions right below `Schermafbeeldingen`) has six, one per turn: the chart, `long-report.html` (about 3000px tall), `signup-mockup.html` at `phone` and at `desktop` viewport, and the chart twice more. See `features/delivered-pages.md`.
- **Agent overview.** A DM's header pill (`Marlow, Chief of staff, overview`) opens the overview. Marlow holds one skill (`Humanizer`), one connector (`Linear`) and the routine `Ochtendbriefing`; Name and Title saves store, broadcast the roster and ack. See `features/agent-overview.md`.
- **Other rooms.** One routine `Ochtendbriefing`; Plugins with a working (`Linear`) and an unavailable (`Figma`) server, two skills and three suggestions; usage for Claude, Codex and Grok Build (the pill reads Claude, Codex, `+1`) plus an Antigravity that is unavailable, then a day old, then fresh, one step per opening of the sheet (`features/usage.md`); a folder picker rooted at `/tmp/manor-mobile-verify`.
- **Tasks card.** `Takenkaart` is a Session whose first turn ended with a fully done plan (`Find the date labels`, 3 of 3, header mark is a check), then an ended turn whose plan stopped early (`Ruim de exportcode op.`: one `Done`, two `Skipped` lines), a Confirm request that shows as a done `Commit this Session’s changes` card, then a running turn whose four-line plan stands at its foot (`Plan` card, one spinner line).
- **Subagents.** `Wekken` (`chat-background-wake`) has `Count the files` done, `Read the logs` running with a question that waits in the parent, and under that one `Search the errors`, failed. Its settled turn keeps both rows because `Read the logs` still works, and the wake shows `Count the files` as a `Finished` row with two background commands below it as two quiet `Background task finished: …` lines; a child's screen opens on its task as a handoff card, and `Read the logs` has a role and a long task, so its card shows the muted role, a divider and the task folded (`Count the files` has no role). `Live sessie` (`chat-live-session`) has `Audit the repo`, which its provider ran itself, so its screen is the record rather than a thread. Answering the question on `chat-background-wake` clears it.
- **Changed files.** `Wijzigingen bekijken` (`chat-diff-files`, Manor) is a finished Single Session that changed four files: `DiffSheet.tsx` with two hunks and a long line, a new file on a long home path, a deleted file and a one-line edit. Its pill above the composer (`View everything this chat changed.*`) opens the changed-files sheet as a closed list; a file row (`Edited file .*DiffSheet.tsx.*`) opens its diff.
- **Trace thumbnails.** `Schermafbeeldingen` (`chat-trace-images`, Manor) is a finished Single Session, first under Standalone sessions on the Sessions tab; tap `Worked for 9s` to see its runs. Its first turn has two runs: one read of a picture (one thumbnail on the run and its row), then four (two thumbnails and `+2`, on the run and on the grouped reads). Its second turn reads the picture the user attached, which shows no thumbnail, beside one that does. Its last message carries two marked pictures plus their two originals; the bubble shows only the two marked ones, numbered 1 and 2. The links stand in for what the Mac signs; the exclusion itself is proved on the server.
- **Mail cards.** `Mail klaarzetten` (`chat-mail-drafts`, Manor) is a Single Session with three outbound Gmail cards, one per turn: an open card (scrolled above the first screen) with `Draft subject`, `Draft Cc`, `Draft body`, `Discard draft` and `Send`, then `Sent · info@example.com` with the reply `Sent to info@example.com.` below it, then `Discarded · info@example.com`. `Open mail card` on a fold reopens it read-only. Send and Discard are only acked.
- **Inline steering.** `Bijsturen in de stream` is a Single Session with a saved steer halfway through an assistant message. Its completed trace checks the text before and after the addition and its visibility with the trace closed. No live provider is involved.
- **Reactions.** Accept on a proposal creates its Session and opens on a markdown kickoff. The Session from Marlow's `Fix the date labels` starts a turn when it is first opened, quiet for 12s, then a line and a read every 3s for 72s, so it starts short under the kickoff and outgrows the screen after about four lines. Reach it through Search (`date labels`, then `Chat, Fix the date labels`). Accept on the Ready result goes pending, then lands as committed three seconds later; a stale version is refused with a notice. Project settings save, broadcast and ack. A project with a linked folder offers `Repo icon` in its settings: `Manor` the app icon, which fills its square and is drawn with rounded corners, `Stilte` the favicon, which has no background and is drawn as it is. `Notities` and `Punt` offer none. Picking it saves `repoIconSrc`, so the project wears it everywhere; a glyph drops it. `set_reaction` on an agent message stores the emoji (or takes it off) and broadcasts the patched message, so a long press in a DM shows its badge. A message to Marlow with the word `react` in it gets Marlow's 🎉 on it about a second after the send. A message with the word `status` in it gets a status of the agent's own, `Comparing flight options` (the longest a status may be), which a DM's header shows from 3s after the send in place of `Reading…`. That turn also opens with a short sentence as a bubble of its own at 2s, after the send has landed, above the dots. A message that says `mock table` gets a reply with a four-column, fourteen-row table wider than a DM bubble, between a sentence and a three-item list; `mock table small` gives a table that fits, `mock table last` the wide one with nothing after it, `mock code` a fenced line wider than the bubble, `mock short` one line and `mock links` four links (one with its own text, two bare ones whose page titles the fixture answers, one long bare one without a title and one on a site without an icon). In Marlow's DM they show a bubble that must end after its last line, in `Losse notities` the same blocks on the page. Request changes (`revise_work_goal`) is only acked, and logs `revise_work_goal <handoff> textLength=<n> images=<name>:<data URL length>,…` to the fixture log. A `/compact`, `/clear` or `/goal` send adds its line in any room, no bubble and no turn. A reply in the thread `Stilte` ends with a new proposal card, `Datumlabels nalopen`, about 15s after the send, so a card lands while the thread sits at its end; Accept works on it and on `Instellingen opruimen`. A `Stilte` message that names a Session through its `@` picker (the thread's two Confirmed Sessions) and says `mock read` runs `read_session` and answers how it stands; one that says `mock send to` runs `send_to_session` and shows `Sent to <title>` under the bubble and the reply. Neither ends with a proposal card. `kill -HUP $(lsof -tiTCP:43182 -sTCP:LISTEN)` turns the newest accepted one into a Ready result, whose Confirm commits three seconds later. Send this and the other fixture signals below only right after a drive command of this run succeeded, so the listener is this run's fixture; never after an exit 3, when it may be another run's. Everything else is acked.
- **Vault and mymind.** Four notes: `Projects/garden-plan.md` (frontmatter, wikilinks with and without a label, in a table, in code and to a missing note, long enough to scroll; also a Library file of Marlow's DM) with the note it links to, `people/robin-example.md`, and `Projects/Manor.md` (embeds `![[icon.png|240]]`, listed as `Attachments/icon.png` and served under `/media/vault/`) and `Daily/2026-11-16.md`; Knowledge lists them and Search finds them (`inbox` hits both). `kill -USR2 $(lsof -tiTCP:43182 -sTCP:LISTEN)` flips both hosts off (Artifacts leaves the menu, Knowledge stays and says there is no vault) and back on.
- **Search.** The fixture answers `search` with every user or assistant message whose text contains the query, plus matching vault notes. `weekmenu` gives a chat, four messages and no notes.

## Evidence

Write under `.cursor/skills/verify-manor-mobile/evidence/<feature>/`. Capture the action and the resulting native screen, not only the last frame.

```bash
node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs snapshot --path .cursor/skills/verify-manor-mobile/evidence/house-menu/after-agents.hierarchy.xml
node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs screenshot --path .cursor/skills/verify-manor-mobile/evidence/house-menu/after-agents.png
# {"path":".../after-agents.png","size":"1206x2622","preview":".../after-agents.preview.png","previewSize":"400x869"}
```

Look at `preview`; hand `path` (the full-size file) to `goal_reached` screenshots, never a `.preview.png`. The hierarchy dump is evidence for a reviewer; do not read it yourself, use `snapshot` without `--path`.

Proof standards: real user path on the Simulator; no internal setters; no 43179; no Expo web. Fixture chats include `Mobiele inbox voor Manor`. A live-house thread title means the wrong socket. Evidence stays after cleanup.

If doctor exits 2, write `evidence/<feature>/PROOF-BLOCKED.md` with the doctor JSON and the Mac-worker reason. That file is the proof, not a browser PNG.

## Cleanup

```bash
node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs cleanup
```

Kills only the fixture and Metro **this run started**. Shuts down `Manor Verify` only if this run booted it, never any other simulator, and releases the phone verify lease. Never kill by process name. Never touch 43179. Evidence is not deleted. Always run it when the verification round is done: it frees the simulator for waiting runs at once instead of after 5 idle minutes, and the RAM instead of after 10.

After a failed iteration, run cleanup before the next launch so 43182 and Metro 8088 are not stranded. Then confirm the evidence files still exist.

**After every code change, `cleanup` and then `launch`.** `launch` starts Metro with `CI=1`, and Metro in CI mode does not pick up file changes: a Metro that is still running keeps serving the bundle it built first, whatever you edit afterwards, and a screenshot of it proves the old code. Restarting the app does not help; only a fresh Metro does. `cleanup` gives up the lease, so that `launch` goes to the back of the queue when others wait.

## Helpers

The CLI is executable. The fixture runs under `tsx`, which `launch` and `deps` install through `packages/contracts` (an existing `apps/server` install is used too). Maestro and a JDK are required; `launch` stops with an install hint when either is missing instead of skipping the render check.

### Mobile typecheck in a worktree

A worktree usually has no `apps/mobile/node_modules`. Install them from the lockfile without launching anything, then typecheck:

```bash
node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs deps && pnpm --filter @manor/mobile typecheck
```

Do not report "no mobile dependencies installed" as a skipped check. The worktree cleanup strips `node_modules` again when the chat is idle.

On a Mac without Maestro, install it once (skill driver, not a Manor package) plus a JDK:

```bash
curl -Ls "https://get.maestro.mobile.dev" | bash
brew install openjdk@21
```

| Command | What it does |
|---|---|
| `launch [--rebuild]` | Wait for the phone verify lease, check native fingerprint (building headlessly only when native inputs changed or `--rebuild` is passed), then fixture 43182, headless Simulator, Metro 8088, launch app and wait for first render |
| `refresh [--rebuild]` | Restart only Metro and relaunch the app after a JS edit without rebooting the Simulator (rebuilds native only if native inputs changed or `--rebuild` is passed) |
| `deps` | Install missing mobile and skill dependencies from the lockfile, nothing else |
| `doctor` | Read-only health as JSON; exit 2 on non-Mac |
| `home` | Relaunch the Manor bundle on `Manor Verify` and wait for first render (same JavaScript; it does not pick up edits Fast Refresh missed) |
| `tap --name <label regex>` | Maestro tap by accessibility label or visible text |
| `long-press --name <label regex>` | Maestro long-press, e.g. a bubble's action sheet |
| `fill --name <label regex> --value <text>` | Tap the field, erase it, type the value |
| `snapshot` | Compact text of the current screen to stdout |
| `snapshot --path <file>` | Full Maestro hierarchy dump (JSON) to that file, prints the path |
| `screenshot --path <file.png>` | `simctl` PNG plus `<file>.preview.png` at 400px wide; prints both as JSON |
| `wait-settle [--ms 800]` | Plain pause |
| `cleanup` | Tear down what launch claimed and release the lease |
| `idle-watch --run <id>` | Started by `launch`, never by hand: sleeps until the run is idle for the shutdown limit, then runs `cleanup --idle --idle-after <ms>`, which refuses while anyone queues or the run was driven again. Ends by itself within a minute of the run being gone |

There is no scroll, swipe or back-gesture command; go back through a visible control such as `Terug`. Quote values with spaces.

Environment: set the same variables on `launch` and on every later command of that run (`doctor` checks the fixture port it is given, and `home` waits for `Connect to your Mac` only under `MANOR_MOBILE_VERIFY_PAIR=on`). With another fixture port, signal that port: `kill -USR2 $(lsof -tiTCP:43183 -sTCP:LISTEN)`.

| Variable | Effect |
|---|---|
| `MANOR_MOBILE_VERIFY_PORT=43183` | A second isolated fixture socket, never 43179 (Metro stays on 8088) |
| `MANOR_MOBILE_VERIFY_SIMULATOR=<device name>` | The run's own simulator instead of `Manor Verify`; created on the newest iOS runtime as an iPhone Pro when missing. Never the name of a device you use yourself |
| `MANOR_MOBILE_VERIFY_PAIR=on` | No development override: the app opens on `Connect to your Mac` and pairs with the fixture's one link (printed by `launch` as `pairingLink`) |
| `MANOR_MOBILE_VERIFY_EVIDENCE=1..5` | Screenshots on the Ready `Export a chat as Markdown` result (default 3), for the thumbnail row. The fixture reads it at start, so `cleanup` and `launch` to change it |
| `MANOR_MOBILE_VERIFY_DATA=worst` | Same house with worst-case strings for UI stress (long, one-character, CJK, emoji, unbreakable-compound and empty names, titles, previews, paths, mail and file names) and extra rows: 30 more Manor Sessions, more changed files, a long MCP server and skill. Set on `launch`; the fixture reads it at start, so `cleanup` and `launch` to change it |
| `MANOR_MOBILE_VERIFY_DATA=empty` | A house with no projects, chats, agents, routines, DM files, plugins or skills, so the empty states render. Set on `launch` like `worst`; unset keeps the default house |
| `MANOR_MOBILE_VERIFY_DATA=limited` | What a phone paired to one agent receives: a `device_scope` frame for Marlow, then only Marlow and Marlow's DM. Its messages carry a sender, `Robin` for the owner and `Kim` for the person on this phone, so each run of bubbles has a name under it; Kim's are in the vivid colour with white text and Robin's in the face's colour with dark text. The app opens straight in that DM with no tab bar, menu or Back, so `launch` waits for `Library` instead of `Open menu`. The refusals themselves are proved on the server (`apps/server/test/limitedDevice.test.ts`). Set on `launch` like `worst` |
| `MANOR_MOBILE_VERIFY_DATA=shared` | The default house with that same two-person DM of Marlow as the owner sees it: Robin's bubbles vivid, Kim's in the face's colour. Set on `launch` like `worst` |
| `MANOR_MOBILE_VERIFY_DATA=large` | The default house at the size of a long-used install, for speed work: about 1,300 settled Sessions (560 with full result cards, a 3 MB directory), Smith's DM with 7,600 events, the Manor thread with 1,900 and a Session `Lange sessie` with 3,800, all shaped like real turns. Set on `launch` like `worst` |
| `MANOR_MOBILE_VERIFY_DATA=faces` | The default house plus one agent per face shape in each finish, 45 rows in the Agents list after the house's own, named `Triangle fluffy`, `Round clay` and so on, all in one yellow. After them `Portrait` (a picture), a long name and the short `Él`. Each has an answering DM with history under its header, opened with `xcrun simctl openurl <udid> manor:///chat/chat-dm-face-clay-round` (`-portrait`, `-long`, `-short`). For judging faces: the list has no scroll command, so page it with a hand-written Maestro flow (`- scroll`, pinned with `--udid` to the `simulator` udid `doctor` prints). Set on `launch` like `worst` |
| `MANOR_MOBILE_VERIFY_BUNDLE_TIMEOUT_MS` / `MANOR_MOBILE_VERIFY_RENDER_TIMEOUT_MS` | Wait budgets, 240000 / 180000 |
| `MANOR_MOBILE_VERIFY_STALL_MS` | How long `launch` waits without progress before it exits 3: for the lease, a run in front that is neither used nor given up; for a fixed port, the same listener. 2400000 (40 minutes) |
| `MANOR_MOBILE_VERIFY_IDLE_MS` | How long a lease holder may go undriven before a waiting `launch` has it cleaned up, 300000 (5 minutes) |
| `MANOR_MOBILE_VERIFY_SHUTDOWN_MS` | How long a hand-started run may go undriven with nobody queued before its idle watch shuts down the Simulator (only one this run booted), Metro and the fixture, 600000 (10 minutes). Read by the watch at `launch`, so `cleanup` and `launch` to change it |
| `MANOR_MOBILE_VERIFY_OWNER_DONE_MS` | Grace period (ms) before `idle-watch` shuts down a Session's run once its owning chat turn finishes, 10000 (10 seconds) |
| `MANOR_MOBILE_VERIFY_REBUILD=1` | Build the native dev client even when the native fingerprint matches the cache, same as `--rebuild` |
| `MANOR_MOBILE_VERIFY_QOS=default` | Run the build, Metro, Maestro and the fixture at normal priority instead of the utility clamp |
| `MANOR_MOBILE_VERIFY_XCODE_JOBS` / `MANOR_MOBILE_VERIFY_METRO_WORKERS` | Parallelism caps for `xcodebuild` (default half of cores, 2..4) and Metro (default 2) |
| `MANOR_MOBILE_VERIFY_LEASE=<file>` | Another lease file, only for testing the lease itself; never to get around it |
