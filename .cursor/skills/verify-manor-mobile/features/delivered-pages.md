# Delivered pages

A persona can deliver an HTML file (a `file_delivery` event whose file has mime `text/html`). The chat draws it inline in a WebView from the server's sandboxed page, `<src>?view=1&theme=light|dark&embed=1`, under the turn's reply. A drawn page has no file row, as on the Mac, and a full-screen viewer shows the page on its own.

## Sub-features

- `page-inline` is the inline preview, a button labelled `Preview of <file name>` (for example `Preview of week-overview.html`).
- `page-row` is the file's card with `Open` and `Save` (see `dm-files.md`). A drawn page has none, as on the Mac; the card stands in only for a page that cannot be drawn.
- `page-viewer` is the full-screen viewer, with `Close` and `Download`.
- `page-script` is the page's own script running in the sandbox, and hover by tap: the bars in `week-overview.html` listen for `mouseenter` and `mouseleave` only, and in the viewer the line `tip` reads `Hover a bar` until a bar is tapped, then the day, for example `4 Dec: 13.5 h sleep, 720 ml`. A tap on another bar moves it and a tap beside the chart clears it. The inline preview takes no touches of its own, so there every tap opens the viewer. The button in `signup-mockup.html` switches its state line from `Not signed up yet` to `Account created` and back.
- `page-theme` is the page following the phone's appearance through the injected `--manor-*` variables.
- `page-viewport` is a page delivered with `viewport: 'phone'` (390px) or `viewport: 'desktop'` (1280px), scaled to the chat as a framed screen.
- `page-budget` is the cap on live pages: at most four inline pages hold a WebView at once, rows on screen first, then the ones seen last. A page without one is a grey box of the height it last drew at.

## How to get to it (user POV)

- Open Marlow's DM. Its newest turn delivers `week-overview.html`, so the chart is on screen when the DM opens.
- Open the `Notities` project thread. Its last finished turn delivers `week-overview.html`, just above the turn that still runs.
- Open the Single Session `Delivered pages` (Sessions tab, under Standalone sessions, right below `Schermafbeeldingen`). Its six turns each deliver one page.

## Driving it with control-manor-mobile

Preconditions: `doctor` is green. The commands below leave out `node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs`.

Where each page lives. Every delivery has its own file id and link, so no two frames share a page:

| Room | Turn (user message) | File | `src` | Viewport |
|---|---|---|---|---|
| Marlow's DM (`chat-dm-marlow`), newest turn | `Show me the week as a chart.` | `week-overview.html` (`page-1`) | `/media/pages/1/<run>` | none |
| `Notities` thread (`chat-thread-notes`), last finished turn | `Put the week in a chart.` | `week-overview.html` (`page-2`) | `/media/pages/2/<run>` | none |
| `Delivered pages` (`chat-delivered-pages`), turn 1 | `Show me the week as a chart.` | `week-overview.html` (`page-3`) | `/media/pages/3/<run>` | none |
| same, turn 2 | `Write the full report for the ten days.` | `long-report.html` (`page-4`) | `/media/pages/4/<run>` | none |
| same, turn 3 | `Mock up the sign-up screen for the phone.` | `signup-mockup.html` (`page-5`) | `/media/pages/5/<run>` | `phone` |
| same, turn 4 | `Now the same screen at desktop width.` | `signup-mockup.html` (`page-6`) | `/media/pages/6/<run>` | `desktop` |
| same, turn 5 | `The week chart again, please.` | `week-overview.html` (`page-7`) | `/media/pages/7/<run>` | none |
| same, turn 6 (newest) | `Once more, for the comparison.` | `week-overview.html` (`page-8`) | `/media/pages/8/<run>` | none |

The pages:

- `week-overview.html`: a heading, the line `tip`, a ten-bar chart of hours of sleep (220px tall, days 1 to 10 December), three stat tiles (`Average sleep`, `Average feed`, `Longest stretch`) and one absolute link, `Source` to `https://example.com/`. About 440px tall at 390px wide.
- `long-report.html`: a ten-day write-up with a line chart and a bar chart and a closing table, roughly 3000px tall at phone width (estimated from its text, not measured), for the inline height cap and scrolling in the viewer.
- `signup-mockup.html`: an app screen with a header, `Email` and `Password` fields, a `Create account` button and the state line.

The fixture answers `?view=1` with the server's own wrapper (`htmlViewPage` from `apps/server/src/deliveredPageView.ts`) and its policy, `theme=light` for light and anything else for dark, `embed=1` for a transparent stage. Without `view=1`, or with `download=1`, it answers the raw file as an attachment. Marlow's library (`get_dm_files`) lists the DM's page as its newest file, with `page: true`; see `dm-files.md`.

- **Inline in the DM.** `tap --name "Open menu"`, `tap --name "Agents"`, `tap --name "Marlow, Chief of staff.*"`. The chart stands under `Here is the week at a glance.`; `snapshot | grep "Preview of week-overview.html"` finds the preview.
- **Inline in the thread.** From the Sessions tab, `tap --name "Open project thread Notities.*"` (the label ends in `, needs you`). The chart stands under `Here is the week as a chart.`, above the running turn `Werk de notities bij.`.
- **The six pages.** `tap --name "Open menu"`, `tap --name "Sessions"`, `tap --name "Open Delivered pages"`. The newest turn is at the foot; the older ones are above.
- **Viewer.** The button `Preview of week-overview.html` leads to the viewer, whose header holds `Download`; `tap --name "Close"` goes back.
- **Tap a bar.** In the viewer the page's own elements are in the native tree, each bar under its label: `tap --name "4 Dec: 13.5 h sleep, 720 ml"`, then `snapshot | grep -n "Dec:"` shows the `tip` line reading that day above the bars. `tap --name "Average sleep"` clears it back to `Hover a bar`.
- **Link.** `tap --name "Source"` in the viewer opens `example.com` in Safari. `xcrun simctl launch <udid> <bundle id>` brings the app back without a restart; `xcrun simctl terminate <udid> com.apple.mobilesafari` stops Safari before a memory measurement.
- **Scroll in the viewer.** Open `Preview of long-report.html` and swipe (`swipe: { start: "50%,60%", end: "50%,25%", duration: 500 }`); the frames in `snapshot` move up.
- **Live pages.** WebKit runs one content process per live page, a child of the device's `launchd_sim` whose command path holds `Extensions/WebContent`. Count them with `ps -axo pid=,ppid=,rss=,command=` filtered on that parent. Measured on this run: none on the Sessions list, one in Marlow's DM, four in `Delivered pages` at every scroll position, five with the viewer open over it, and none again after leaving the chat. The simulator's resident sizes (about 300 MB each) say nothing about a phone.
- **Appearance.** `xcrun simctl ui <udid> appearance dark` or `light` switches the phone; the page is styled only with the injected `--manor-*` variables, so its colours should follow.

## Gotchas

- Marlow's DM has two proposals waiting, so the Session bar with two rows stands above the composer. The bar sits in the chat's footer, whose height the transcript's bottom inset counts, so it should shorten the room above the chart rather than cover it. The heading and reply of the newest turn may be above the fold. Confirm on the screenshot.
- The `Notities` thread ends on a running turn, so the delivery is the last finished turn, not the last turn.
- The CLI has no scroll command. A page in the `Delivered pages` session other than the newest needs a Maestro `swipe` from a hand-written flow (`swipe: { start: "50%,30%", end: "50%,78%", duration: 700 }` steps up about half a screen). Both mockups share one file name, so tap the second by point.
- A page answers as immutable and the app keeps it across launches, so each seeded page's path ends in a segment that changes with every fixture start (`<run>`). Without it an edit to a document or to the server's prelude stays hidden behind the copy an earlier run left.
- The Expo dev client's floating tools gear sits over the viewer's `Close`, and a tap there opens the dev menu instead. Turn it off once per install: open the dev menu, swipe it up, and switch `Tools button` off.
- The chat keeps a row mounted long after it scrolled away (the list holds up to 32 rows before it reuses one), so being mounted says nothing about being near; the budget goes by rows on screen.
- Maestro has no pinch, so zooming in the viewer needs a hand check.
- Every page is about 46 to 55 KB on the wire, because the wrapper carries the font as a `data:` URL.
- `Download` and `Save` open the system share sheet, which Maestro cannot dismiss by label. Prove it by hand.
