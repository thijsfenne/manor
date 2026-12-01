# Design

Static design frames. An agent draws them with five tools (`write_frame`, `read_canvas`, `edit_layers`, `remove_frame`, `view_frame`) and the user draws them by hand in a full screen editor. A frame belongs to one chat, or to none. The Design panel in the right rail of a direct message, a Session and a project thread lists that chat's frames; the Design door in the left rail lists every frame.

## Sub-features

- `canvas-write` saves a frame from HTML and answers with its id, an outline of layer ids and what was left out.
- `canvas-edit` changes text and style or removes a layer, all or nothing.
- `canvas-view` hands the agent a PNG picture of a frame, drawn by an open Manor window.
- `canvas-scope` keeps a frame inside the chat it belongs to. A frame without a chat is out of every agent's reach.
- `design-panel` is the right rail panel. Its door is always there, also with no frame. It lists the frames newest first with a small preview; a row opens that frame in the panel. An agent's first frame in a chat opens the panel once.
- `design-new` makes an empty frame (1280 by 800, `Untitled`) and opens it in the editor at once: in the panel for that chat, on the overview for no chat.
- `design-overview` is the left rail page with every frame as a card, newest first, with its chat (`No chat` for none). A card opens the editor.
- `design-remove` removes a frame after a confirm, from the panel's frame view or from a card on the overview.
- `canvas-undo` takes a frame back one version (everything one turn or one editor opening did to it) and forward again, for every client at once. The pair shows only on a frame that has had a second version. An agent that changes a frame the user took back or edited by hand must read it with `read_canvas` and its `frameId` first, in the same turn.
- `canvas-point` outlines a layer the user presses in a frame shown in the panel and puts a quote pill for it in that chat's composer. Pressing the same layer again while its pill is in the draft adds nothing.
- `editor-draw` is the floating bar `toolbar "Tools"` with `Select`, `Frame`, `Rectangle`, `Ellipse`, `Text` (keys V, F, R, O, T). A drag draws, a click places a default size, and the tool returns to Select. A new layer goes into the container under the pointer, else into the frame.
- `editor-multi` is a selection of several layers: Shift+click a range and Cmd+click a toggle in `tree "Layers"`, Shift+click on the canvas. They delete together, the absolutely placed ones move together, selected siblings a layout places reorder together, and the inspector shows `Mixed` where they differ.
- `editor-frame` is the Frame section of the inspector with nothing selected: `Frame name`, `Frame width`, `Frame height`.

## How to get to it (user POV)

- In a real turn, an agent's call to one of the tools. On the spike, send `mock canvas <tool> <arguments as JSON>` in a chat. The mock posts to the real broker with that turn's capability and replies `<tool> answered …` with the result. `mock canvas read_canvas` needs no arguments.
- The panel is a `complementary` landmark named `Design`. Its door sits in the `navigation` named `Panels` and is named `Design` while closed and `Hide design` while open.
- The overview is the `Design` door in `navigation "Destinations"`.
- The editor is `dialog "Edit <frame title>"`, opened by `Edit` in the panel's frame view, by a card on the overview, or by `New frame`.

## Driving it with control-manor

Preconditions: the spike launched as usual. A direct message has no panels at all before its first message, so send one first.

- **Empty panel.** In a DM, `click --role button --name Design --exact --within navigation --within-name Panels`. The panel shows the shared empty state, `No designs yet`, with a `New design` button under it and a `New frame` icon button in its header. The overview's empty state reads the same, with `New design` beside the header's `New frame`.
- **New frame.** `click --role button --name "New design" --exact --within complementary --within-name Design`. Expect `dialog "Edit Untitled"` with `toolbar "Tools"` and `Select` pressed, and behind it the panel on that frame.
- **Draw.** `press --key f`, then `drag --role dialog --name "Edit Untitled" --dx 300 --dy 190`. The dialog's centre lies inside the frame at the opening zoom, so the drag starts there. `tree "Layers"` then holds `treeitem "Frame"` selected and `Select` is pressed again. `press --key r` and a second drag from the same point adds `Rectangle` one level under `Frame`. Move a layer out of the way by typing in `textbox "X"` and `textbox "Y"`, then Enter.
- **Text.** `press --key t`, `click --role dialog --name "Edit Untitled"`, `type --text "Hello"`, `press --key Enter`. The tree shows a `Text` layer holding `Hello`.
- **Multi-select.** `click --role treeitem --name Rectangle --exact`, then `click --role treeitem --name Text --exact --modifiers Shift`: every row between is `[selected]` and the Layout fields read `Mixed`. `--modifiers Meta` on a row toggles it. `click --role dialog --name "Edit …" --modifiers Shift` toggles the layer under the dialog's centre. A `drag` from a selected layer moves them all; `press --key Backspace` removes them all; `press --key Meta+z` brings them back.
- **Group reorder.** Write a frame with a flex row of named buttons, open it in the editor, select two with `click --role treeitem --name Alpha --exact --nth 0` and `--modifiers Meta` on the next (the element and its words share a name, so `--nth 0`). `drag --role button --name Alpha --exact --within dialog --within-name "Edit <title>" --dx <past the next sibling's middle>` then lists both after that sibling in `tree "Layers"`, still selected; `press --key Meta+z` puts both back in one step.
- **Close.** `click --role button --name "Close editor"`. Escape first drops the selection and only then closes.
- **The agent sees it.** In that DM, `mock canvas read_canvas {}` lists the frame with `"edited":"The user changed this frame by hand since the last agent write."`, and `mock canvas read_canvas {"frameId":"<id>"}` shows the drawn layers in the outline.
- **Write.** `fill --composer --value 'mock canvas write_frame {"title":"Card","width":390,"height":240,"html":"<div style=\"padding:24px\"><p>Hello</p><script>x</script></div>"}'`, `click --role button --name Send --exact`, `wait-settle`. Expect `write_frame answered {"frameId":"…","layers":3,…"dropped":["<script>: not available in a frame"]`. An agent's first frame in a chat opens the panel without a click.
- **List and frame view.** With frames the panel holds `button "<title> <W> × <H>"` rows, newest first. A row opens the frame with `All frames`, `Edit`, `Remove frame` and, after a second version, `Undo` and `Redo`.
- **Edit by an agent.** `mock canvas edit_layers {"frameId":"<id>","edits":[{"layerId":"<text layer>","text":"Hi"}]}`. The panel shows the new text without a reload. A batch with an unknown layer answers `The scripted step failed: Edit <n> failed, nothing was saved: …`.
- **Undo.** In the frame view, `click --role button --name Undo --exact --within complementary --within-name Design`. After it, `mock canvas edit_layers …` answers `The scripted step failed: The user took frame <id> back to an earlier version. Read it with read_canvas before you change it.`
- **Point.** Write a frame with a layer that has a role and a name, such as `<button>Buy</button>`, open it in the panel and `click --role button --name Buy --exact --within complementary --within-name Design`. The composer then holds a pill reading `Buy`.
- **Overview.** `click --role button --name Design --exact --within navigation --within-name Destinations`. Cards read `button "<title> <chat name>"`, or `<title> No chat`. `click --role button --name "New frame" --within banner` makes a frame without a chat. After `home` the page comes back on the overview with that card.
- **Project thread.** `Add a project thread`, `Manor`: its `Panels` holds `Design`, and `mock canvas read_canvas {}` in the thread answers.
- **View.** `mock canvas view_frame {"frameId":"<id>"}` answers with `"picture":"data:image/png;base64,…"` while the spike's Chromium window is open.
- **Scope.** In a Session, `mock canvas read_canvas {"frameId":"<the DM's frame>"}` answers `Frame <id> is not on this canvas.` The same goes for a frame without a chat.
- **Remove.** `mock canvas remove_frame {"frameId":"<id>"}`, or `Remove frame` and `Remove` in the confirm. The frame leaves the panel and the overview; the door stays.

## Gotchas

- The whole phrase is one line. The mock reads the JSON up to the last `}` on that line.
- `Design` names two doors, one in `Destinations` and one in `Panels`, and `Hide design` names the door and the panel's own close. Scope every click with `--within navigation --within-name …` or `--within complementary`.
- `drag` and `click` on the dialog always start at its centre. Draw there, then move the layer with the X and Y fields before the next draw.
- A drawn Frame is white on a white frame, so it shows only while selected or hovered.
- Give the turn a moment before `wait-settle` (a `sleep 3` after Send), or the snapshot can run before the tool call.
- A frame's body sits in a shadow root, so `snapshot` lists the caption but not the text inside the frame. Read the frame's content from a screenshot, or from the layer tree in the editor.
- A frame surviving a restart, with or without a chat, is proved by `apps/server/test/canvasStore.test.ts` on a real file. The spike's store lives in memory, so `home` keeps it and `launch --fresh` empties it.
- A side chat and a routine run get no canvas tools, so the phrase does nothing there.
