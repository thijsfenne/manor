# Launch, queue and builds

Background for a run that does not go as `SKILL.md` says. Read the section you need.

## What launch does

1. Takes the phone verify lease, waiting in line when another run holds it.
2. Installs missing dependencies from the lockfile, never changing it: the mobile app and its workspace packages, and the skill's own `ws`.
3. Starts the fixture on **43182** (`ws://127.0.0.1:43182/ws`).
4. Starts Metro on **8088** with the fixture's environment and has it build the bundle, while its own simulator boots: `Manor Verify`, or the name in `MANOR_MOBILE_VERIFY_SIMULATOR`. When this Mac has no device of that name it creates one, the newest iPhone Pro on the newest iOS runtime. Any other booted simulator is never adopted, driven or shut down.
5. Puts the dev client on `Manor Verify` when it is not there (below).
6. Launches the app and waits until Metro has served the bundle and Maestro sees `Open menu` (`Connect to your Mac` in pair mode) with no system alert over it. On a fresh simulator it first dismisses the notification alert and the dev client's sheets.

Its JSON has `stagesMs`, the time each stage took. On a timeout it exits non-zero and names the log. The budgets are `MANOR_MOBILE_VERIFY_BUNDLE_TIMEOUT_MS` (240000) and `MANOR_MOBILE_VERIFY_RENDER_TIMEOUT_MS` (180000).

`doctor` must report `fixtureOpen: true`, a `simulatorUdid`, `appInstalled: true` and `lease.ours: true`. `live43179Http: 200` is normal and no reason to drive that port.

## Metro, its cache and the live socket

Metro keeps its cache for these runs in `~/.manor/verify-mobile-cache-metro`, apart from ordinary dev runs, in one folder per lockfile, app config and fixture address. So a second launch, a `refresh`, or a launch in another worktree compiles only the files that differ. `launch --clear` or `refresh --clear` starts it empty, for the day you suspect it.

Metro runs in CI mode and does not watch files: an app relaunched without `refresh` shows the code from before the edit.

Keep `apps/mobile/.env.local` in place. Expo's development bundle reads `.env*` files at runtime and lets them win, which would ship the live socket. `apps/mobile/metro.config.js` drops them under `EXPO_NO_DOTENV=1`, which `launch` sets, and points the app at the fixture with `EXPO_PUBLIC_MANOR_DEV_SERVER`. If the app reaches live Manor or shows the Connect screen on an ordinary run, stop and check the served bundle for `ts.net` before retrying.

## Maestro

One `maestro mcp` process stays up for the run (`maestro-driver.mjs`, log `.run/maestro.log`), because each `maestro test` or `maestro hierarchy` starts a JVM and reinstalls its driver. The first drive command starts it again when it is gone. `cleanup` stops it. It needs Maestro and a JDK, which the script finds itself (`PATH` or `~/.maestro/bin`, `JAVA_HOME` or Homebrew's `openjdk@21`).

## Pairing

An ordinary run skips pairing. To prove the Connect screen, `cleanup` and launch with `MANOR_MOBILE_VERIFY_PAIR=on`. `launch` prints `pairingLink`. Tap `Paste link`, `fill --name "Paste the pairing link" --value <link>`, tap `Connect`, and the house opens. End with `Forget this Mac` in the house menu, because the simulator's Keychain keeps the pairing, then `cleanup`.

## Reduce Motion

Turn it on with `xcrun simctl spawn <udid> defaults write com.apple.Accessibility ReduceMotionEnabled -bool true`, then `home`; write `false` back when done, because the device keeps it. With it on, Maestro's taps on the composer's `Send` and `Attach and insert` do not land (seen 2026-12-06, on the tree before and after that day's change; not yet checked on a real phone). To see a turn under Reduce Motion, start it from a second client instead: open a WebSocket to the fixture and send `{ "type": "send_message", "chatId": "chat-dm-marlow", "text": "…", "images": [], "quotes": [] }`.

## The queue, idle runs and stale runs

Every checkout shares one simulator and the fixed ports, so one run at a time owns them through a machine-wide lease (`~/.manor/verify-mobile.lease.json`). `launch` queues for it in arrival order and prints its place, who holds it and since when (`chat 1a2b3c4d, checkout /path, since 14:02 (12 minutes)`). A holder whose processes are all gone, or whose checkout was removed, is taken over (`reclaimedLease` in the JSON). The stale rule below still applies to an abandoned holder that is alive. A run that has not been driven for 5 minutes (`MANOR_MOBILE_VERIFY_IDLE_MS`) gives the simulator to a waiting launch through its own `cleanup`, even while its chat is still working; a command that is running counts as use, so a long `launch` is safe, though a command that hangs longer than 30 minutes no longer counts as use. So do the verification round in one go. A run that nobody drives and nobody queues for is shut down after 10 minutes (`MANOR_MOBILE_VERIFY_SHUTDOWN_MS`) by its own detached idle watch, which `launch` starts: it stops Metro and the fixture and shuts the Simulator down, so a finished chat that never ran `cleanup` no longer leaves 9 GB of RAM in use. A `launch` that ends with nothing of its run left alive shuts down the Simulator the same way. The next `launch` boots it again. The run that holds the lease is always the one that shuts `Manor Verify` down: a `launch` that finds it booted, left by a run that died or whose checkout was removed, takes that duty over. A device named by `MANOR_MOBILE_VERIFY_SIMULATOR` is shut down only by the run that booted it. `launch` waits as long as the queue moves or the run in front is being used, with no total limit, so with several chats waiting it can take an hour or more. When the shell tool ends the command at its own timeout, that is not exit 3: run `launch` again, it queues at the back.

- **Wait.** Never stop, clean up or signal another run's processes yourself, and never work around the lease (another lease file, another simulator, driving without `launch`).
- **A drive command that exits 3** (`home`, `run`, `tap`, `long-press`, `fill`, `snapshot`, `screenshot`) means this run lost the lease, which is to be expected after a pause: the screen belongs to another run. Run `launch` again; it waits its turn.
- **`launch` that exits 3** means the run in front neither used the simulator nor gave it up for 40 minutes (`MANOR_MOBILE_VERIFY_STALL_MS`), which means something is broken, or this checkout's run belongs to another chat. Finish and report the work without screenshots, say so in the report, and do not ask the user what to do.

Fixture 43182 and Metro 8088 are fixed ports shared by every checkout. If another checkout's run still holds one once `launch` has the lease, `launch` looks at that run:

- **Stale** (over a day old, or its owning chat has no running turn and left it alone for 15 minutes; never while that chat has a turn running): `launch` runs that checkout's own `cleanup`, prints `Stopped the stale verify run …` on stderr and lists it as `stoppedStale` in its JSON, then goes on. Only the process groups that run recorded and claimed, its idle watch and processes that carry its `MANOR_VERIFY_MOBILE` marker are signalled; a marked run's group only while a member still carries it. No asking the maintainer first; this is a standing rule for stale runs, never for live Manor (43179). The same goes for a stale lease holder.
- **Checkout gone** (the worktree was removed under the run, so its state file and its `cleanup` went with it): the run is stale at any age, unless the chat it names in `MANOR_VERIFY_MOBILE_CHAT` has a turn running. `launch` stops the listener's own process group and reports it the same way. It does so only when every process in that group carries this skill's variables, never for its own group, and it checks all of that again before each signal. A group that also holds anything else is refused like an unidentified run.
- **Not stale** (for example a run started by an older copy of this script, which takes no lease): `launch` waits for it by the same rule, printing its owner (chat, checkout, age) at most once a minute, and exits 3 when the same listener holds the port for 40 minutes.
- **Not a run Manor can identify** (no state file in a checkout that still exists, or the listener is not in a group that state names), or a stale run whose cleanup did not free the port: `launch` refuses at once and names the owner, or the pid when it cannot tell.

The stale rule lives in `../../verify-manor/stale-run.mjs`, the lease in `../lease.mjs`. `node --test` with the `.test.mjs` beside each covers them, and `../takeover.test.mjs` covers who shuts the Simulator down after a takeover.

If a turn ends without `cleanup`, the run's `idle-watch` shuts it down after 10 seconds (`MANOR_MOBILE_VERIFY_OWNER_DONE_MS`).

## Priority

The build, Metro, Maestro and the fixture run under the macOS utility clamp (`taskpolicy -c utility`) with capped worker and job counts (`--max-workers 2`, `xcodebuild -jobs`), and nothing opens `Simulator.app`, so foreground work on the Mac wins while a free Mac still gives the run every core. Background priority (`taskpolicy -b`) is not used: it confines work to the efficiency cores, where the same CPU work measured 13 times slower, which turns a 15 minute build into hours. The simulator keeps its own priority, because a slow device is what makes a flow time out.

## Dev client, native fingerprint and the Xcode 27 SIGTRAP

The native binary is fingerprinted (`native-fingerprint.mjs`) over `apps/mobile/package.json` dependencies, `pnpm-lock.yaml` mobile dependencies, `app.json` / `app.config.*`, `plugins/`, `modules/`, native assets, and any local `apps/mobile/ios/` native inputs (`Podfile`, `Podfile.lock`, Xcode project and native sources). Built `.app` bundles are cached in `~/.manor/verify-mobile-cache`, one per source hash and `ios/` hash, keeping the latest 3. `launch` decides before booting the Simulator:

- Matching dev client already on `Manor Verify`: reused in place (no Xcode build).
- Matching dev client in `~/.manor/verify-mobile-cache`: installed via `simctl install` (no Xcode build).
- Native inputs changed, no cached match, or forced with `launch --rebuild` / `MANOR_MOBILE_VERIFY_REBUILD=1`: built headlessly before booting the Simulator (`expo prebuild`, `pod install`, `xcodebuild`, log `.run/build.log`), then cached and installed.

The build never runs `expo prebuild --clean`, which would wipe signing settings made by hand in Xcode. A missing `apps/mobile/ios` is prebuilt and marked with `.manor-verify-prebuild`; a marked one is prebuilt again, on top of itself, once its source hash changed. An `ios/` without the mark is somebody's own and is built as it stands, so after a config plugin or `app.json` change there, prebuild it yourself first. `--rebuild` skips the cache; Xcode still compiles incrementally from `ios/build`. Use it after a change the fingerprint cannot see: of `pnpm-lock.yaml` it reads only the entries of `apps/mobile` itself, so a native package that only another package depends on can move without changing it. A checkout without `ios/` takes the newest build of its sources, whichever checkout made it.

An Xcode 27 build without a scene manifest stops at launch with SIGTRAP ("UIScene life cycle is required for apps built with this SDK"). `apps/mobile` now adopts the scene lifecycle through `ios.enableSceneSupport`, so a new dev client runs unpatched. Only an older dev client (SDK 27 or newer, no `UIApplicationSceneManifest`) still gets the workaround, a copy whose recorded SDK is lowered and re-signed.

The patch is `xcrun vtool -set-build-version iossim 16.4 26.4 -replace -output …` on `Manor` and `Manor.debug.dylib`, then `codesign --force --sign -` on the dylib and the app. The copy lives in `.run/devclient` and `cleanup` removes it.
