# Secret requests

An agent that needs a login, pairing code or token calls `request_secret` and names where the value goes. The user sees a masked card with the destination, enters the value, and Manor delivers it once. The agent hears only the outcome, and the transcript keeps only `Used once`, `Not delivered`, `Declined` or `Timed out`.

## Sub-features

- `command-card` shows `<name> asks for a secret`, the label, the reason, the command and the note about `$MOCK_TOKEN`.
- `command-used` runs the command with the value in one child env variable and ends the mock turn with `{"status":"used","exitCode":0,"output":"token is [secret hidden]\n"}`.
- `declined` ends it with `"status":"declined"`.
- `stopped` closes the card on Stop; the transcript shows `Closed. The turn ended or Manor restarted, so no value is held.`
- `posted` is the Codex and Antigravity shape: the attempt ends on the card, and the result opens the next attempt.
- `browser-card` names the site of the open page, and Use once fills its password field. Manor keeps no copy, so the page is sealed: agents cannot read it or what it leads to until `browser_navigate` goes to a new address.
- `sign-in-card` (`login: true`) has a Username field (prefilled when the agent names one), the password field, `Save in Manor` and `Sign in`. Manor fills both; on a username-only step it continues and fills the password once that field appears on the same tab and origin (15 s). The agent hears the username, `saved`, never the password.
- `no-shell` refuses a command secret in a turn without a shell.

## How to get to it (user POV)

- In a real turn, an agent's `request_secret` call. On the spike, send `mock secret command`, `mock secret browser`, `mock secret login`, `mock secret command posted` or `mock secret browser posted`.

## Driving it with control-manor

Preconditions: spike launched as `MANOR_VERIFY_INIT_SCRIPT=$PWD/.cursor/skills/verify-manor/stubs/desktop-browser.js node .cursor/skills/verify-manor/control-manor.mjs launch`, in a Smith DM or a Single Session. Every persona has a shell, so only `apps/server/test/secretRequests.test.ts` proves `no-shell`.

- **Card.** `fill --composer --value "mock secret command"`, `press --key Enter`, `wait-settle`. Expect group `Mock API token` in `contentinfo` with `textbox "Mock API token"`, `Decline` and a disabled `Use once`.
- **Use once.** `fill --role textbox --name "Mock API token" --value SENTINEL-spike`, `click --role button --name "Use once"`. Expect `Used once` and the JSON reply above.
- **Decline.** Send the phrase again, `click --role button --name Decline`. Expect `Declined` and `"status":"declined"`.
- **Stop.** Send the phrase again, `click --role button --name Stop --exact`. Expect the closed copy.
- **Browser.** `mock secret browser`, expect the note `Fills the password field on www.ah.nl, once`; after Use once the stub tab reads `Filled <n> characters`.
- **Sign in.** `mock secret login`, expect group `<name>: sign in to <site>` headed by the site's favicon (a key when it has none) and `Sign in to <site>`, with `textbox "Email or username"`, `textbox "Password"`, `checkbox "Save in Manor"` and a disabled `Sign in`. Fill both, tick the box, click `Sign in`: expect `Used once, saved in Manor` and `"username":"…","saved":true`; the stub tab reads `Signed in as <username>` and its address bar shows the saved-login key.
- **Several personas.** Create a `New group` with Marlow and Smith, click its row to open it, let Smith finish one turn, then send `@Smith mock secret command`.
- **No value kept.** After a run, `grep -rl SENTINEL-spike /tmp/manor-electron-spike` finds nothing.

## Gotchas

- `Create group` does not open the group: click its row, or the message goes to the chat on the stage.
- The first turn of a new group shows every card closed. A saved-login card does the same on a tree without secret requests, so this is older than this feature. Use the second turn.
- In a split, `--composer` reaches the left pane. Use `fill --role textbox --nth 1` plus `press --key Enter` for the right one.
- A restart loses the memory store's events on the spike, so the closed card after a restart is covered by unit tests and shares its copy with Stop.
- The stub renders no page. A real two-step sign-in filled with the Browser hidden (`signInCardTwoStepHidden`, evidence `sign-in-card-two-step-signed-in.png`), a real form filled, the seal through a redirect, no save offer, no Back after the seal lifts and the changed page refusal are proven by `pnpm --filter @manor/desktop smoke:browser-passwords`. The popup, favicon, new-tab, page-context and preview refusals live in `browserTab.test.ts` and `browserManager.test.ts`.
