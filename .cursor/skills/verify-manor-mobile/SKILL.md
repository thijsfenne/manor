---
name: verify-manor-mobile
description: Verify Manor phone behavior in the isolated Expo iOS Simulator fixture. Use when a change is visible on the phone (screen output, gestures or native code) or for an explicit mobile verification request.
visible-only: apps/mobile
---

# Verify Manor mobile

Proof is the native Expo dev client (`apps/mobile`, bundle `com.thijsfenne.manor`) on the iOS Simulator, against a fixture. Not Expo web, not a browser, not the desktop spike.

## Does this change need the Simulator?

Only when it is visible on the phone: what a screen shows, a gesture or animation, or native code. Prove any other change under `apps/mobile` (state, reconnects, parsing, types, a refactor) with tests, skip this skill, and say in the result that no Simulator run was done. `goal_reached` takes that as `notVisible`, one line on why nothing on screen changed. In doubt, ask whether a screenshot from before and after could differ. If it could, run it.

## The round

Finish the code first: typecheck and tests before the Simulator, then one round for everything you claim. Read the feature file for your screen in `features/` (index in `features/README.md`), then:

```bash
C=.cursor/skills/verify-manor-mobile/control-manor-mobile.mjs
node $C launch      # in the background; ready when it exits 0 with "ok": true
node $C run <<'EOF'
- tapOn: "Agents"
- tapOn: "Marlow, Chief of staff.*"
- takeScreenshot: .cursor/skills/verify-manor-mobile/evidence/direct-chats/marlow
EOF
node $C cleanup     # always, right after the last screenshot
```

- **`launch`** needs no setup. It waits its turn for the one phone Simulator, installs what is missing, boots `Manor Verify`, and returns once the Agents tab is on screen. Start it as a background command and wait for that one job; with other chats queueing it can take long. Run no drive command before it is ready, and do other work meanwhile.
- **`refresh`** after an edit to app code. It bundles the new JavaScript and restarts the app on the booted Simulator. `home` only restarts the app, on the old code. Do not `cleanup` and `launch` between edits.
- **`cleanup`** frees the Simulator for the next chat. Evidence stays.
- **Exit 3 from a drive command** means another run has the screen, after more than 5 idle minutes here. Run `launch` again. **Exit 3 from `launch`** means the queue is stuck or another chat's run holds this checkout: report the work without screenshots, say so, and do not ask the user what to do.
- **Exit 2** means this machine cannot run a Simulator. Report the proof as blocked, with no web substitute.

## Drive

Give every step you already know to one `run`. It takes [Maestro](https://docs.maestro.dev) steps on stdin (or `--flow <file>`), stops at the first that fails, and prints the screen it ended on, so it needs no `snapshot` after it. Each separate command costs you a round trip.

```yaml
- tapOn: "Open menu"                    # label or visible text, the whole string as a regular expression
- longPressOn: "Ik vraag.*"
- tapOn: { point: "39%,94%" }           # only when no label can reach it
- inputText: "ping"                     # into the focused field; eraseText clears it
- pressKey: Enter
- swipe: { start: "85%,45%", end: "15%,45%", duration: 500 }   # whole percentages
- scrollUntilVisible: { element: "Weekmenu.*" }
- extendedWaitUntil: { visible: "Marlow is replying", timeout: 15000 }
- assertNotVisible: "Stop"
- takeScreenshot: .cursor/skills/verify-manor-mobile/evidence/<feature>/<state>
```

One-step commands: `tap --name <label>`, `long-press --name <label>`, `fill --name <label> --value <text>`, `home`, `snapshot`, `screenshot --path <file.png>`, `wait-settle [--ms 800]`, `doctor`. `tap`, `long-press` and `fill` print the screen they end on as well.

- A screen prints one line per element: `"label" text="…" [selected] [x1,y1][x2,y2]`, in points. Take labels from there, not from memory. A `.`, `(`, `?` or `+` in a label must be escaped or matched with `.*`.
- App labels are English, the seeded chats are Dutch. `reference/fixture.md` lists every room and what reacts to a send; `grep` it for the room you need.
- Tab bar labels double as menu rows. Tap a tab by point: Agents `18%,94%`, Sessions `39%,94%`, Knowledge `61%,94%`, Search `82%,94%`.
- Never start `maestro` or `simctl` taps yourself. The run keeps one Maestro alive, and a second one takes its driver away.

## Evidence

- Check state through text. Take a screenshot only for a state you claim, or where only pixels can answer. A `takeScreenshot` step waits for the screen to come to rest; after a tap that opens another screen, first wait for something on that screen with `extendedWaitUntil`.
- Look at the `preview` a screenshot prints, never at the full-size file. Hand the full-size `path` to `goal_reached`.
- Write under `.cursor/skills/verify-manor-mobile/evidence/<feature>/`: the action and the screen it led to. `snapshot --path <file>` saves the whole element tree for a reviewer; do not read it.
- Motion does not show in a screenshot. Record with `xcrun simctl io <udid> recordVideo --codec h264 --force <file>.mp4`, stop it with an interrupt signal, and cut a frame sheet with `ffmpeg` (`fps=20,crop=…,tile=1x16`).

## Never

- Live Manor on 43179, the maintainer's phone, TestFlight or a Tailscale host. A room you do not find in the fixture, or a login or Connect screen on an ordinary run, means the wrong address: stop, and type no password.
- Another run's processes, its lease, or a Simulator that `launch` did not boot. Never kill by process name.

## When something is off

Run `doctor`, then read `reference/launch.md`: the queue, stale runs, dev client builds, Metro and its cache, pairing, Reduce Motion and environment variables. This file, `reference/` and `features/` hold all you need to drive the run; do not read the scripts for it.
