# Quick ask

A global shortcut opens a small window at the bottom of the screen, over any Mac app, with a picture of the window in front. The user types or dictates a question and a bot answers above the field, without tools and without storing anything. Continue in Manor adds the conversation to that bot's DM. The shortcut, the capture and the window itself live in the Electron shell, so the headless spike drives the window's page over a drawn desktop through a stub, and the server side is the real one.

## Sub-features

- `quick-ask-empty`: the thumbnail, the outline around the window, "Goes to Marlow when you press send", the bot menu.
- `quick-ask-picture`: the menu This window, Whole screen and Select an area, the large preview, ✕.
- `quick-ask-answer`: thinking, Stop, the answer, a follow-up with and without a new picture, an error with Try again.
- `quick-ask-dictate`: the composer's microphone in this window; Escape ends only the dictation.
- `quick-ask-refused`: no permission, a protected app, a picture that failed.
- `quick-ask-reopen`: `Show answer` after closing, for ten minutes.
- `quick-ask-continue`: the conversation, its picture and the "Asked over Preview, 10:24" line in the DM.
- `quick-ask-settings`: the shortcut, who else uses it, and the protected apps.

## How to get to it (user POV)

- Press ⌥⇧Space in any app. Press it again, or Esc, to close.
- Press ⌘, then `Quick ask` under Personal for the shortcut and the protected apps.

## Driving it with control-manor

- Launch with the stub: `MANOR_VERIFY_INIT_SCRIPT=$PWD/.cursor/skills/verify-manor/stubs/quick-ask.js node .cursor/skills/verify-manor/control-manor.mjs launch`. For the microphone, join `stubs/desktop-dictation.js` and this file into one script and pass that.
- **Empty.** `open --url /quick-ask.html`. Expect the thumbnail `Show the whole picture`, the button `Preview, Freelance agreement.pdf` and textbox `Marlow`. `click --role button --name "Answered by"` opens the bot menu.
- **Picture.** Click `Preview, Freelance agreement.pdf` for the three choices. `Select an area…` takes a `drag`. `Remove picture` leaves "Ask Marlow without a picture".
- **Ask.** `type` a question in textbox `Marlow` and `press --key Enter`. The mock answers in two paragraphs, and a follow-up in one. `mock slow` thinks for 20 seconds, so `Stop` can be pressed; `mock error` fails; `mock tool` tries a tool and is stopped with "Quick ask stopped a tool call."
- **Reopen.** `press --key Escape`, then `press --key Control+Alt+Shift+O` for the shortcut. Expect the last question with `Show answer`.
- **Continue.** `click --role button --name "Continue in Manor"`, then `open --url /`. Marlow's DM ends with the line, the picture and the bubbles.
- **Refused.** `open --url "/quick-ask.html?shot=no-permission"`, `?shot=protected`, `?shot=failed` and `?shot=none`. With no-permission, `Open settings` grants it after four seconds and the picture appears by itself.
- **Settings.** `press --key "Meta+,"`, `click --role button --name "Quick ask"`. Click `Change the shortcut, now ⌥⇧Space` and press a combination: `Control+Alt+Space` counts as taken by another app, `Shift+Command+Space` as one of macOS.
- `window.__manorQuickAsk` counts closes, chats shown and permission requests.

## Gotchas

- `wait-settle` does not see a quick ask turn. Wait for the text itself, or `hover` the textbox a few times.
- The window keeps its own socket on `/quick-ask`. None of it shows up in the main socket, the event log or search until Continue in Manor.
- What only the real shell can show: the picture, the focus going back, a full-screen app below, the global shortcut. Run `pnpm desktop:spike` with its own `--user-data-dir` for that, and only while nobody else uses the Mac: it takes the keyboard. A window of a test app that fills the screen keeps private windows out of the picture.
- A copy started from a terminal borrows the Screen Recording permission of the app that owns the terminal. Start Electron with `open -n -a` to see it without permission.
- macOS lets two apps register the same shortcut, and both then answer. Settings can only name the ones macOS uses itself.
