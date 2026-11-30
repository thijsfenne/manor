# Canvas

An agent draws static design frames on the canvas of a Session or a direct message with five tools: `write_frame`, `read_canvas`, `edit_layers`, `remove_frame` and `view_frame`. The Canvas panel in the right rail shows the frames of that chat, each scaled down to the panel's width.

## Sub-features

- `canvas-write` saves a frame from HTML and answers with its id, an outline of layer ids and what was left out.
- `canvas-edit` changes text and style or removes a layer, all or nothing.
- `canvas-view` hands the agent a PNG picture of a frame, drawn by an open Manor window.
- `canvas-scope` keeps a frame inside the chat that made it.
- `canvas-panel` shows the frames, live. The first frame of a chat opens the panel once, and the `Canvas` door exists only while the chat has a frame.
- `canvas-undo` takes a frame back one version (everything one turn did to it) and forward again, for every client at once. The pair shows only on a frame that has had a second version. An agent that changes a frame the user took back must read it with `read_canvas` and its `frameId` first, in the same turn.
- `canvas-point` outlines a layer the user presses in a frame and puts a quote pill for it in that chat's composer, with the canvas icon and the layer's words. The agent reads the frame id and layer id from the message. Pressing the same layer again while its pill is in the draft adds nothing; another layer adds a second pill.

## How to get to it (user POV)

- In a real turn, an agent's call to one of the tools. On the spike, send `mock canvas <tool> <arguments as JSON>` in a chat. The mock posts to the real broker with that turn's capability and replies `<tool> answered …` with the result. `mock canvas read_canvas` needs no arguments.
- The panel is a `complementary` landmark named `Canvas`. Its door sits in the `navigation` named `Panels` and is named `Canvas` while closed and `Hide canvas` while open.

## Driving it with control-manor

Preconditions: the spike launched as usual. Every attended turn in a Session or a direct message gets the tools.

- **Write.** In a DM, `fill --composer --value 'mock canvas write_frame {"title":"Card","width":390,"height":240,"html":"<div style=\"padding:24px\"><p>Hello</p><script>x</script></div>"}'`, `click --role button --name Send --exact`, `wait-settle`. Expect `write_frame answered {"frameId":"…","layers":3,…"dropped":["<script>: not available in a frame"]`.
- **Panel opens.** After that first write the snapshot holds `Canvas`, `Card` and `390 × 240` without a click. Before it, the DM has no `Canvas` door.
- **Edit.** Take the frame id and a text layer id from the outline and send `mock canvas edit_layers {"frameId":"<id>","edits":[{"layerId":"<text layer>","text":"Hi"}]}`. The panel shows the new text without a reload. A batch with an unknown layer answers `The scripted step failed: Edit <n> failed, nothing was saved: …` and the frame stays as it was.
- **Undo.** Draw a frame, then change it in a second message with `mock canvas edit_layers {"frameId":"<id>","edits":[{"layerId":"<text layer>","text":"Hi"}]}`. The caption row now holds `Undo` and a disabled `Redo`. `click --role button --name Undo --exact --within complementary --within-name Canvas`: the frame shows the old text and `Redo` is enabled. Click `Redo` and the new text is back. After an Undo, `mock canvas edit_layers …` in a new message answers `The scripted step failed: The user took frame <id> back to an earlier version. Read it with read_canvas before you change it.`
- **Point.** Write a frame with a layer that has a role and a name, such as `<button>Buy</button>` or `<h2>Plans</h2>`. Layers sit in an open shadow root, and a role based click reaches into it: `click --role button --name Buy --exact --within complementary --within-name Canvas`. The composer then holds a pill reading `Buy` with the canvas icon, and a screenshot of the panel shows the outline on the button. Pressing it again adds no second pill. Send, then `hover --role button --name "Show quote 1"` opens a card that reads `Button in Card` over `Buy`. A `div` or a `p` has no accessible name to click by, so drive the point with a button or a heading.
- **Close stays closed.** `click --role button --name "Hide canvas" --exact --within complementary`, then write another frame. The panel stays closed. `click --role button --name canvas --within-name Panels` opens it with every frame.
- **Fit.** A frame wider than the panel (for example 1200 by 630) is drawn smaller, whole, with its caption `1200 × 630`. A new frame is scrolled into view while the panel is open.
- **View.** `mock canvas view_frame {"frameId":"<id>"}` answers `view_frame answered {"frameId":"<id>",…,"scale":1,"picture":"data:image/png;base64,…"}` while the spike's Chromium window is open. Decode the base64 to check the picture shows the frame. With no window connected it answers `No Manor window is open to draw the picture. Work from the outline of read_canvas.`
- **Scope.** In a Session, `mock canvas read_canvas {"frameId":"<the DM's frame>"}` answers `Frame <id> is not on this canvas.`
- **Remove.** `mock canvas remove_frame {"frameId":"<id>"}`, then `mock canvas read_canvas` no longer lists it. With the last frame removed the panel and the door are gone.

## Gotchas

- The whole phrase is one line. The mock reads the JSON up to the last `}` on that line.
- `Hide canvas` names two buttons while the panel is open, the door and the panel's own close. Scope the click with `--within complementary` or `--within-name Panels`.
- Give the turn a moment before `wait-settle` (a `sleep 3` after Send), or the snapshot can run before the tool call.
- A frame's body sits in a shadow root, so `snapshot` lists the caption but not the text inside the frame. Read the frame's content from a screenshot.
- A frame surviving a restart is proved by `apps/server/test/canvasStore.test.ts` on a real file.
- A side chat, the project thread and a routine run get no canvas tools, so the phrase does nothing there.
