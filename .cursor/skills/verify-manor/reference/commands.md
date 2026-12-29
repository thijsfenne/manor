# Commands, locators and settings

Every command goes through `node .cursor/skills/verify-manor/control-manor.mjs <command>`. Drive commands print one JSON line, `launch`, `doctor` and `cleanup` a JSON object, and `snapshot` without `--path` the text itself. Any failure exits 1 with the error; a name that is not on the page fails after 10 seconds.

## Commands

| Command | What it does |
|---|---|
| `launch [--fresh]` | This Session's spike: install what is missing, rebuild or restart only what changed, then Chromium on its origin (1280×800 viewport); `--fresh` starts over with an empty fixture |
| `doctor` | Read-only health of the spike origin |
| `run` | Several of the drive commands below in one call, one per line on stdin, in the same words as on the command line. It stops at the first that fails and names that line; `#` starts a comment line |
| `home` | Navigate to the spike origin and wait for the rail |
| `open --url <path or URL>` | Navigate on the spike origin only, e.g. a delivered file's `?view=1` page |
| `snapshot [--aria] [locator] [--path <file>]` | Page text, or the ARIA tree with `--aria`; a locator reads one element instead of the page. Without `--path` it prints to stdout |
| `screenshot --path <file.png> [locator]` | Viewport PNG, or cropped to that element (e.g. `--role navigation --name "Bots navigation"`), plus `<file>.preview.png` at 800px wide |
| `click <locator> [--button right] [--count 3] [--modifiers Meta,Shift]` | Click, or a right-click for a row menu; `--count 3` is a triple click; `--modifiers` holds those keys for the click. A delivered HTML preview is `--frame "Preview of <name>><name>"` (outer frame, then the page's own sandboxed frame); the same page opened top-level is `--frame <name>` |
| `fill <locator> --value <text>` | Replace field text; `fill --composer --value` for the message box |
| `type --text <text>` | Type into whatever has focus |
| `press --key <key>` | One key or chord in Playwright form: `Enter`, `Escape`, `Meta+k`, `Shift+Tab` |
| `hover <locator>` | Rest the mouse on that element and wait 600ms, for a hover card or controls that show on hover |
| `attach --file <abs path>[,<abs path>…]` | Put files on the page's first file input, which is the composer's attach field |
| `scheme --value light\|dark [--motion reduce\|normal]` | The colour scheme the page sees, and with `--motion` whether it asks for less motion; both stay until the next `scheme` or `launch` |
| `clock --days-ago <n>` | Set the server's clock back `n` days, so what is sent next is stamped then; `0` puts it back. `launch --fresh` resets it |
| `wheel <locator> [--dy -600] [--dx <px>] [--path <file.png>]` | Real mouse wheel over that element; negative `dy` scrolls up, positive `dx` is a two-finger swipe to the left. `--path` sends it in steps and keeps it ticking while it screenshots, for a gesture that lets go when the wheel goes idle |
| `drag <locator> --dx <px> [--dy <px>] [--steps 20] [--from left]` | Press, move by `dx` (and `dy`) in steps, release: a panel's resize grip, a Browser tab, a note picture. `--from left` presses at the element's left edge instead of its centre, to select text from its first letter |
| `drag … --hold` then `release` | Keeps the button down at the end of the drag, for a screenshot mid-gesture (a shape being drawn); `release` lets go. Run `release` before any other drive command |
| `pick-color <locator> --value #rrggbb [--commit]` | Sends an `<input type="color">` what a native picker sends during a drag: an `input` event, plus `change` with `--commit` as the picker closes. Headless Chromium draws no OS colour panel, so this stands in for one; the page reacts exactly as to the real panel |
| `drop-files <locator> --file <path>[,<path>…] [--dx <px>] [--dy <px>]` | Drags files from disk through Chromium's own drag pipeline, like a drag from the desktop. The drop fires only when the page accepted the dragover, so check the page state afterwards; a refused drag still exits 0. Lands at the element's centre moved by `dx`, or `dy` below its top |
| `resize --width <px> [--height 800]` | Viewport size, for narrow-window layouts |
| `wait-settle` | Waits until running turns have ended and the page is quiet for 400ms, so no `sleep` after Send. A turn that waits on a card or sends nothing for 1s also ends it, with `turnRunning: true`; so does the 30s limit |
| `cleanup` | Stop this Session's spike now |

## Locators

For `click`, `hover`, `fill`, `snapshot`, `screenshot`, `wheel` and `drag`:

- `--role <aria role> --name <accessible name>`; add `--exact` for a whole-name match (default is substring, case-insensitive). `--exact` works only with `--role` plus `--name`.
- `--role` alone takes the first element of that role. `--name` alone means a button with that name (substring, never exact).
- `--nth <i>` picks the i-th (0-based) of several matches with `--role` (alone or with `--name`), `--name` alone or `--placeholder`; it is ignored with `--composer`.
- `--within <landmark role>` scopes to the first landmark of that role; `--within-name <name>` picks the landmark with that exact name instead.
- `--frame "<iframe title>[>…]"` looks inside that iframe, `>` descending into nested ones.
- `--composer` is the message box (it ignores every other locator flag); `--placeholder <text>` finds a field by placeholder.

`snapshot` and `screenshot` read the whole page unless a locator (`--role`, `--name`, `--composer` or `--placeholder`) is given; `--frame` alone makes `snapshot` read that frame's page.

## Settings on launch

A changed value restarts the server or browser on the next `launch`.

| Variable | Effect |
|---|---|
| `MANOR_VERIFY_PORT=<port>` | Pin the port (43180 to 43199, never 43182) instead of the first free one; then set it on every command |
| `MANOR_VERIFY_VAULT_DIR=/tmp/<fixture>` | Fixture vault for Knowledge and search; must live under `/tmp` |
| `MANOR_VERIFY_INIT_SCRIPT=<abs path>` | Script injected before page load, e.g. `stubs/desktop-browser.js` |
| `MANOR_VERIFY_FIRST_RUN=1` | An empty house with stand-in providers, which opens on the onboarding; see `features/onboarding.md` |
| `MANOR_VERIFY_SCROLLBARS=classic` | Draw scrollbars, as macOS does with "Show scroll bars: Always" or a mouse connected. Headless Chromium hides them otherwise |
