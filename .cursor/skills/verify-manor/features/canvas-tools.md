# Design

Static designs. A design is a file of one or more top-level frames on an endless canvas. An agent draws them with five tools (`write_frame`, `read_canvas`, `edit_layers`, `remove_frame`, `view_frame`) and the user draws them by hand in a full screen editor. A design is made in one chat or in none, and sits in one folder or in none. Every project with a thread has a folder that follows its name. The Design panel in the right rail of a direct message, a Session and a project thread lists the designs made in that chat; the Design door in the left rail lists every design.

## Sub-features

- `canvas-write` saves a frame from HTML and answers with its `designId`, `frameId`, place, an outline of layer ids and what was left out. Without `designId` it makes a new design (in the chat's project folder, if any); with one it adds the frame beside the others, or replaces the frame a `frameId` names.
- `canvas-edit` changes text and style or removes a layer, all or nothing.
- `canvas-view` hands the agent a PNG picture of a frame, drawn by an open Manor window.
- `canvas-scope` lets an agent reach the designs made in its own chat and every design in a folder, from any chat. A design in no folder stays with its chat; one in no folder and no chat is out of every agent's reach. `read_canvas {}` lists the chat's designs and the folders, `{"folderId":…}` a folder's designs.
- `design-panel` is the right rail panel. Its door is always there, also with no design. It lists the chat's designs newest first with a fitted preview and a frame count; a row opens that design with its frames one under another. An agent's first design in a chat opens the panel once.
- `design-new` makes an empty design (`Untitled`, one 1280 by 800 frame) and opens it in the editor at once: in the panel for that chat (into its project folder), on the overview with no chat (into the open folder, or none under Recent).
- `design-overview` is the left rail page. A sidebar `navigation "Design folders"` holds `Recent <n>` (selected by default, every design newest first) and under `Folders` each folder with its count, plus `New folder`. Cards show the whole design canvas fitted, titled `<title> <folder> · <chat>` under Recent. A card opens the editor. Right click on a card: `Move to folder` (then `No folder` and each folder as checkboxes), `Rename`, `Delete`. Right click on the user's own folder: `Rename`, `Delete` (its designs stay, in no folder). A project's folder has no menu.
- `design-remove` removes a design after a confirm, from the panel's design view or from a card's menu on the overview.
- `canvas-undo` takes a design back one version (everything one turn or one editor opening did to it) and forward again, for every client at once. The pair shows only on a design that has had a second version. An agent that changes a design the user took back or edited by hand must read it with `read_canvas` and its `designId` first, in the same turn and chat.
- `canvas-point` outlines a layer the user presses in a design shown in the panel and puts a quote pill for it in that chat's composer. Pressing the same layer again while its pill is in the draft adds nothing.
- `editor-draw` is the floating bar `toolbar "Tools"` with `Select`, `Frame`, `Rectangle`, `Ellipse`, `Text` (keys V, F, R, O, T). A drag draws, live while the button is down; a click places a default size, and the tool returns to Select. A new layer goes into the container under the pointer, else into the active frame. The Frame tool on empty canvas draws a new top-level frame (`Frame <n>`). The editor shows every frame of the design with pan and zoom; a press on another frame makes it the active one, whose title and size the header shows.
- `editor-fill` changes a colour live: each step of the picker's drag shows on the canvas, and the pick it closes on is stored, one revision per opening.
- `editor-multi` is a selection of several layers: Shift+click a range and Cmd+click a toggle in `tree "Layers"`, Shift+click on the canvas. They delete together, the absolutely placed ones move together, selected siblings a layout places reorder together, and the inspector shows `Mixed` where they differ.
- `editor-frame` is the Frame section of the inspector with nothing selected: `Frame name`, `Frame width`, `Frame height`.

## How to get to it (user POV)

- In a real turn, an agent's call to one of the tools. On the spike, send `mock canvas <tool> <arguments as JSON>` in a chat. The mock posts to the real broker with that turn's capability and replies `<tool> answered …` with the result. `mock canvas read_canvas` needs no arguments.
- The panel is a `complementary` landmark named `Design`. Its door sits in the `navigation` named `Panels` and is named `Design` while closed and `Hide design` while open.
- The overview is the `Design` door in `navigation "Destinations"`.
- The editor is `dialog "Edit <design title>"`, opened by `Edit` in the panel's design view, by a card on the overview, or by `New design`.

## Driving it with control-manor

Preconditions: the spike launched as usual. A direct message has no panels at all before its first message, so send one first.

- **Empty panel.** In a DM, `click --role button --name Design --exact --within navigation --within-name Panels`. The panel shows the shared empty state, `No designs yet`, with a `New design` button under it and a `New design` icon button in its header. The overview's primary `New design` button sits at the right of its `Recent` or folder heading.
- **New design.** `click --role button --name "New design" --exact --within complementary --within-name Design --nth 0` (the empty state and the header both hold one). Expect `dialog "Edit Untitled"` with `toolbar "Tools"` and `Select` pressed, and behind it the panel on that design.
- **Draw.** `press --key f`, then `drag --role dialog --name "Edit Untitled" --dx 300 --dy 190`. The dialog's centre lies inside the frame at the opening zoom, so the drag starts there. `tree "Layers"` then holds `treeitem "Frame"` selected and `Select` is pressed again. `press --key r` and a second drag from the same point adds `Rectangle` one level under `Frame`. Move a layer out of the way by typing in `textbox "X"` and `textbox "Y"`, then Enter.
- **Text.** `press --key t`, `click --role dialog --name "Edit Untitled"`, `type --text "Hello"`, `press --key Enter`. The tree shows a `Text` layer holding `Hello`.
- **Multi-select.** `click --role treeitem --name Rectangle --exact`, then `click --role treeitem --name Text --exact --modifiers Shift`: every row between is `[selected]` and the Layout fields read `Mixed`. `--modifiers Meta` on a row toggles it. `click --role dialog --name "Edit …" --modifiers Shift` toggles the layer under the dialog's centre. A `drag` from a selected layer moves them all; `press --key Backspace` removes them all; `press --key Meta+z` brings them back.
- **Group reorder.** Write a frame with a flex row of named buttons, open it in the editor, select two with `click --role treeitem --name Alpha --exact --nth 0` and `--modifiers Meta` on the next (the element and its words share a name, so `--nth 0`). `drag --role button --name Alpha --exact --within dialog --within-name "Edit <title>" --dx <past the next sibling's middle>` then lists both after that sibling in `tree "Layers"`, still selected; `press --key Meta+z` puts both back in one step.
- **Close.** `click --role button --name "Close editor"`. Escape first drops the selection and only then closes.
- **Draw mid-gesture.** `drag … --hold` keeps the button down: the shape shows on the canvas while `tree "Layers"` has no layer for it yet; `release` adds it.
- **Live fill.** With a layer selected, `pick-color --role textbox --name "Fill colour" --exact --value #d9534f` shows the colour on the canvas and the swatch; `--commit` stores it. Close the editor: the overview card shows the new colour.
- **New top-level frame.** `press --key h`, drag the dialog to bring empty canvas under its centre, `press --key f`, drag: the header reads `Frame <n> · W × H`.
- **The agent sees it.** In that DM, `mock canvas read_canvas {}` lists the design with `"edited":"The user changed this design by hand since the last agent write."`, and `mock canvas read_canvas {"designId":"<id>"}` shows each frame's drawn layers in its outline.
- **Write.** `fill --composer --value 'mock canvas write_frame {"title":"Card","width":390,"height":240,"html":"<div style=\"padding:24px\"><p>Hello</p><script>x</script></div>"}'`, `press --key Enter` (an open panel can cover `Send`), `wait-settle`. Expect `write_frame answered {"designId":"…","frameId":"…",…"layers":3,…"dropped":["<script>: not available in a frame"]`. A second call with `"designId":"<id>"` adds a frame beside the first. An agent's first design in a chat opens the panel without a click.
- **List and design view.** With designs the panel holds `button "<title> <n> frame(s)"` rows, newest first. A row opens the design with `All designs`, `Edit`, `Remove design` and, after a second version, `Undo` and `Redo`.
- **Edit by an agent.** `mock canvas edit_layers {"designId":"<id>","edits":[{"layerId":"<text layer>","text":"Hi"}]}` (add `frameId` once the design holds several frames). The panel shows the new text without a reload. A batch with an unknown layer answers `The scripted step failed: Edit <n> failed, nothing was saved: …`.
- **Undo.** In the frame view, `click --role button --name Undo --exact --within complementary --within-name Design`. After it, `mock canvas edit_layers …` answers `The scripted step failed: The user took design <id> back to an earlier version. Read it with read_canvas before you change it.`
- **Point.** Write a design with a layer that has a role and a name, such as `<button>Buy</button>`, open it in the panel and `click --role button --name Buy --exact --within complementary --within-name Design`. The composer then holds a pill reading `Buy`.
- **Overview.** `click --role button --name Design --exact --within navigation --within-name Destinations`. Cards read `button "<title> <folder> · <chat name>"` under Recent (`No chat` for none). The page heads its sidebar with `Design` and its cards with `Recent` or the open folder's name. `click --role button --name "New design" --exact` makes a design without a chat, in the open folder. The chat's Design panel lists the same cards, at least two side by side, with the frame count as the second line. `New folder` asks for a name in `dialog "New folder"`. After `home` the page comes back on the overview.
- **Folders.** `Add a project thread`, `Manor` gives the project a folder `Manor` at once. A design an agent writes in that thread lands in it, and an agent in a DM reaches it (`read_canvas {"folderId":…}`).
- **Project thread.** `Add a project thread`, `Manor`: its `Panels` holds `Design`, and `mock canvas read_canvas {}` in the thread answers.
- **View.** `mock canvas view_frame {"designId":"<id>"}` (plus `frameId` with several frames) answers with `"picture":"data:image/png;base64,…"` while the spike's Chromium window is open.
- **Scope.** In a Session, `mock canvas read_canvas {"designId":"<the DM's design in no folder>"}` answers `Design <id> is not in this conversation or in a folder.` The same goes for a design without a chat or folder. Move it into a folder and the Session reaches it.
- **Remove.** `mock canvas remove_frame {"designId":"<id>","frameId":"<id>"}` removes one frame, or the design with its last frame or without a `frameId`; or `Remove design` and `Remove` in the confirm. The design leaves the panel and the overview; the door stays.

## Gotchas

- The whole phrase is one line. The mock reads the JSON up to the last `}` on that line.
- `Design` names two doors, one in `Destinations` and one in `Panels`, and `Hide design` names the door and the panel's own close. Scope every click with `--within navigation --within-name …` or `--within complementary`.
- `drag` and `click` on the dialog always start at its centre. Draw there, then move the layer with the X and Y fields before the next draw.
- A Frame drawn inside a frame is white on white, so it shows only while selected or hovered.
- Give the turn a moment before `wait-settle` (a `sleep 3` after Send), or the snapshot can run before the tool call.
- A frame's body sits in a shadow root, so `snapshot` lists the caption but not the text inside the frame. Read the frame's content from a screenshot, or from the layer tree in the editor.
- A design surviving a restart, and old frames becoming designs with their revisions, are proved by `apps/server/test/canvasStore.test.ts` on a real file. The spike's store lives in memory, so `home` keeps it and `launch --fresh` empties it.
- A side chat and a routine run get no canvas tools, so the phrase does nothing there.
