# Background browsing

An agent's browser tools never open or focus the Browser panel. The turn shows `Browsing <site> · Show` (`Browsed` once the turn ends) as the first activity row, for the site of the agent's last browser call that named an address; helpers' calls do not count. `Show` opens the chat's Browser panel and selects that site's tab: the active tab when it already shows the site, else the newest tab on it.

## Sub-features

- `closed` the panel stays closed while `browser_navigate` runs and after.
- `show` opens the panel on the site's tab.
- `no-panel` a chat without its own Browser panel (the web app without Electron, a side chat) shows no Browsing line.

## How to get to it (user POV)

- In a real turn, any browser tool call with the panel closed. On the spike, send `mock browse <url>`: the mock calls `browser_navigate` through the real browser broker.

## Driving it with control-manor

Preconditions: spike launched as `MANOR_VERIFY_INIT_SCRIPT=$PWD/.cursor/skills/verify-manor/stubs/desktop-browser.js node .cursor/skills/verify-manor/control-manor.mjs launch`, in a Session with the Browser panel closed (`Hide browser` in `navigation "Panels"` when it shows).

- **Closed.** `fill --composer --value "mock browse https://shop.example/login"`, `press --key Enter`, `wait-settle`. Expect `Browsed shop.example · Show` and `browser_navigate answered …`, and no Browser panel on screen (a screenshot shows the chat alone; in a project Session, `navigation "Panels"` has no `Hide browser`).
- **Show.** `click --role button --name Show --exact`. Expect the panel open with the `shop.example` tab active.

## Gotchas

- The spike has no native page; the stub only names the tab. A real page filled while hidden is in `pnpm --filter @manor/desktop smoke:browser-passwords` (`signInCardTwoStepHidden`).
- A real key press that reaches the smoke window during an agent click aborts the smoke with `interrupted by human input`; rerun it without typing.
