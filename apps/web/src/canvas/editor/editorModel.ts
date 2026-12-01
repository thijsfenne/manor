import { readStyle, type CanvasLayerTree, type DrawnLayer } from '@manor/canvas'
import { CANVAS_NEW_FRAME } from '@manor/contracts'

/** What the editor changes in one frame: its name and size, its own style and its layers. */
export type Draft = { title: string; width: number; height: number; style: string; tree: CanvasLayerTree }

/** One frame of the edited design, where it stands on the design's canvas. */
export type EditorFrame = Draft & { id: string; x: number; y: number }

/** What the editor stores: every frame of the design. */
export type DesignDraft = { frames: readonly EditorFrame[] }

/** The editor's own undo stack. Drafts are immutable, so a step is a pointer, not a copy. */
export type History = { past: readonly DesignDraft[]; present: DesignDraft; future: readonly DesignDraft[] }

/** Steps the editor keeps; the design's stored revisions are a separate, coarser history. */
const HISTORY_STEPS = 200

export const startHistory = (present: DesignDraft): History => ({ past: [], present, future: [] })

/** One step the user can take back. The same frames again are no step. */
export function commit(history: History, next: DesignDraft): History {
  if (next.frames === history.present.frames) return history
  return { past: [...history.past, history.present].slice(-HISTORY_STEPS), present: next, future: [] }
}

/** The design with one frame's draft put in; the same design when nothing in that frame changed or no frame has the id. */
export function withFrame(design: DesignDraft, id: string, next: Draft): DesignDraft {
  const index = design.frames.findIndex((frame) => frame.id === id)
  const frame = design.frames[index]
  if (frame === undefined) return design
  if (next.tree === frame.tree && next.style === frame.style && next.title === frame.title && next.width === frame.width && next.height === frame.height) return design
  const { title, width, height, style, tree } = next
  return { frames: design.frames.map((held, at) => (at === index ? { ...frame, title, width, height, style, tree } : held)) }
}

const ID_LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const ID_CHARACTERS = `${ID_LETTERS}0123456789`

/** A frame drawn on the design's canvas, white like a new design's first frame, named after the next free number. */
export function newFrame(design: DesignDraft, box: { x: number; y: number; width: number; height: number }): EditorFrame {
  const used = new Set(design.frames.map((frame) => frame.title))
  let number = design.frames.length + 1
  while (used.has(`Frame ${number}`)) number += 1
  const id = Array.from({ length: 10 }, (_, index) => {
    const pool = index === 0 ? ID_LETTERS : ID_CHARACTERS
    return pool.charAt(Math.floor(Math.random() * pool.length))
  }).join('')
  return {
    id, title: `Frame ${number}`, ...box,
    style: 'background-color: white; color: black; font-family: system-ui, sans-serif',
    tree: { roots: [], layers: {} },
  }
}

export function undo(history: History): History {
  const previous = history.past.at(-1)
  if (previous === undefined) return history
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] }
}

export function redo(history: History): History {
  const [next, ...rest] = history.future
  if (next === undefined) return history
  return { past: [...history.past, history.present], present: next, future: rest }
}

export type Axis = 'width' | 'height'
export type SizeMode = 'fixed' | 'fit' | 'fill'

/** How the parent lays a layer out, read from its computed style. */
export type ParentLayout = { flex: boolean; direction: 'row' | 'column'; alignItems: string }

/** Whether `axis` runs along the parent's flex direction. */
const onMainAxis = (axis: Axis, parent: ParentLayout) => parent.flex && (axis === 'width') === (parent.direction === 'row')


/** The grow factor a `flex` shorthand or `flex-grow` gives, 0 when neither does. */
function growOf(declarations: ReadonlyMap<string, string>) {
  const grow = declarations.get('flex-grow')
  if (grow !== undefined) return Number.parseFloat(grow) || 0
  const flex = declarations.get('flex')
  if (flex === undefined || flex === 'none' || flex === 'auto') return flex === 'auto' ? 1 : 0
  return Number.parseFloat(flex) || 0
}

/**
 * Whether a layer's size on one axis is set in pixels, follows its content, or fills its
 * parent, read from the layer's own style. `block` is whether the layer lays out as a block,
 * which fills the width of a parent that is not flex.
 */
export function readSizeMode(style: string, axis: Axis, parent: ParentLayout, block: boolean): SizeMode {
  const declarations = readStyle(style)
  const value = declarations.get(axis)
  if (onMainAxis(axis, parent) && growOf(declarations) > 0) return 'fill'
  if (value === '100%') return 'fill'
  if (value !== undefined && value !== 'auto') return value === 'fit-content' || value.startsWith('fit-content(') || !/\d/.test(value) ? 'fit' : 'fixed'
  if (parent.flex && !onMainAxis(axis, parent)) {
    const self = declarations.get('align-self')
    if (self === 'stretch' || ((self === undefined || self === 'auto') && (parent.alignItems === 'stretch' || parent.alignItems === 'normal'))) return 'fill'
  }
  if (!parent.flex && axis === 'width' && block) return 'fill'
  return 'fit'
}

const FLEX_SIZING = { flex: null, 'flex-grow': null, 'flex-basis': null, 'flex-shrink': null } as const

/**
 * The style changes that give a layer one size mode on one axis. `pixels` is the size a
 * Fixed layer takes, usually what it measures now. On the parent's main axis Fixed also
 * stops the layer from shrinking, and leaving Fill clears the flex sizing that made it fill.
 */
export function sizePatch(mode: SizeMode, axis: Axis, parent: ParentLayout, pixels: number): Record<string, string | null> {
  const main = onMainAxis(axis, parent)
  const cross = parent.flex && !main
  const clear = { ...(main ? FLEX_SIZING : {}), ...(cross ? { 'align-self': null } : {}) }
  if (mode === 'fixed') return { ...clear, [axis]: `${Math.max(0, Math.round(pixels))}px`, ...(main ? { 'flex-shrink': '0' } : {}) }
  if (mode === 'fit') return { ...clear, [axis]: 'fit-content' }
  if (main) return { ...clear, [axis]: null, flex: '1 1 0px' }
  if (cross) return { ...clear, [axis]: null, 'align-self': 'stretch' }
  return { [axis]: '100%', 'box-sizing': 'border-box' }
}

const ALIGN_STEPS = ['flex-start', 'center', 'flex-end'] as const

/** Where a computed alignment value sits on a three step axis, or null for stretch, spread and the like. */
function step(value: string) {
  if (value === 'center') return 1
  if (['flex-start', 'start', 'left', 'self-start', 'normal'].includes(value)) return 0
  if (['flex-end', 'end', 'right', 'self-end'].includes(value)) return 2
  return null
}

/**
 * The cell of the three by three alignment grid a flex layer's alignment lights, as
 * column and row on screen. The grid shows where the content sits, so in a column the
 * two flex axes swap.
 */
export function alignmentCell(direction: 'row' | 'column', justify: string, align: string) {
  const main = step(justify)
  const crossStep = step(align === 'stretch' ? 'flex-start' : align)
  if (main === null || crossStep === null) return null
  return direction === 'row' ? { column: main, row: crossStep } : { column: crossStep, row: main }
}

/** The alignment that puts the content in one cell of the grid. */
export function alignmentPatch(direction: 'row' | 'column', column: number, row: number) {
  const [main, cross] = direction === 'row' ? [column, row] : [row, column]
  return { 'justify-content': ALIGN_STEPS[main] ?? 'flex-start', 'align-items': ALIGN_STEPS[cross] ?? 'flex-start' }
}

type Rect = { left: number; top: number; width: number; height: number }

/**
 * Where dragged layers land among their siblings: before the first one in flow whose middle
 * lies past the pointer along the parent's direction, else after the last. `others` are the
 * siblings without the dragged layers, in order; one that is positioned absolutely is not in
 * the flow and is passed over. `index` counts `others`, as `moveLayers` takes it, and `line`
 * is where the drop mark goes, in the rects' own coordinates.
 */
export function dropTarget(others: readonly { rect: Rect; inFlow: boolean }[], pointer: { x: number; y: number }, direction: 'row' | 'column', reverse = false) {
  const row = direction === 'row'
  const flowing = others.map((other, index) => ({ ...other, index })).filter((other) => other.inFlow)
  // A reversed flex draws its children last first; the drop is judged as drawn, the index counted as stored.
  const drawn = reverse ? [...flowing].reverse() : flowing
  const before = drawn.find(({ rect }) => (row ? pointer.x < rect.left + rect.width / 2 : pointer.y < rect.top + rect.height / 2))
  const last = drawn.at(-1)
  const index = before !== undefined
    ? before.index + (reverse ? 1 : 0)
    : last === undefined ? (reverse ? 0 : others.length) : last.index + (reverse ? 0 : 1)
  const edge = before?.rect ?? last?.rect
  if (edge === undefined) return { index, line: null }
  const atStart = before !== undefined
  const line = row
    ? { x: atStart ? edge.left : edge.left + edge.width, y: edge.top, length: edge.height, vertical: true }
    : { x: edge.left, y: atStart ? edge.top : edge.top + edge.height, length: edge.width, vertical: false }
  return { index, line }
}

const hex2 = (value: number) => Math.round(Math.max(0, Math.min(255, value))).toString(16).padStart(2, '0')

/**
 * A computed colour as `#rrggbb` and its alpha from 0 to 1, or null for a colour this
 * cannot read, such as one outside sRGB. Computed colours come as `rgb()`, `rgba()` or
 * `color(srgb …)`.
 */
export function readColor(computed: string) {
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(computed.trim())
  if (rgb !== null) {
    const [, r, g, b, a] = rgb
    const alpha = a === undefined ? 1 : a.endsWith('%') ? Number.parseFloat(a) / 100 : Number.parseFloat(a)
    return { hex: `#${hex2(Number(r))}${hex2(Number(g))}${hex2(Number(b))}`, alpha }
  }
  const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/.exec(computed.trim())
  if (srgb !== null) {
    const [, r, g, b, a] = srgb
    return { hex: `#${hex2(Number(r) * 255)}${hex2(Number(g) * 255)}${hex2(Number(b) * 255)}`, alpha: a === undefined ? 1 : Number(a) }
  }
  return null
}

/** A typed hex colour as stored, `#rrggbb`, or null when it is not one. Three digits and a missing `#` are accepted. */
export function typedHex(text: string) {
  const plain = text.trim().replace(/^#/, '').toLowerCase()
  if (/^[0-9a-f]{6}$/.test(plain)) return `#${plain}`
  if (/^[0-9a-f]{3}$/.test(plain)) return `#${plain.split('').map((digit) => digit + digit).join('')}`
  return null
}

/** A typed number, or null when the field holds none. */
export function typedNumber(text: string) {
  const value = Number.parseFloat(text.trim())
  return Number.isFinite(value) ? value : null
}

/**
 * A layer held by opposite insets is as wide or tall as they leave it; moving it by its left
 * and top alone keeps that size by writing it down. Null metrics read only what is declared.
 */
export function pinnedSize(declared: ReadonlyMap<string, string>, metrics: { width: number; height: number; extraX: number; extraY: number } | null) {
  const patch: Record<string, string | null> = { right: null, bottom: null, inset: null }
  // `inset` names top, right, bottom and left as margins do; a side it leaves out repeats its opposite.
  const [top, right = top, bottom = top, left = right] = (declared.get('inset') ?? '').split(/\s+/).filter(Boolean)
  const shorthand: Record<string, string | undefined> = { top, right, bottom, left }
  const set = (name: string) => {
    const value = declared.get(name) ?? shorthand[name]
    return value !== undefined && value !== 'auto'
  }
  // Held by both sides, not merely anchored to the far one, which leaves the size to the content.
  const stretched = (axis: 'width' | 'height', near: 'left' | 'top', far: 'right' | 'bottom') => !set(axis) && set(near) && set(far)
  if (metrics !== null && stretched('width', 'left', 'right')) patch.width = `${Math.round(metrics.width - metrics.extraX)}px`
  if (metrics !== null && stretched('height', 'top', 'bottom')) patch.height = `${Math.round(metrics.height - metrics.extraY)}px`
  return patch
}

/** A typed frame name as stored, or the previous one when the typed name is empty. */
export function frameTitle(typed: string, previous: string) {
  const title = typed.trim().slice(0, CANVAS_NEW_FRAME.titleChars).trim()
  return title === '' ? previous : title
}

/** A typed frame side as stored: a whole number of pixels within what a frame may measure. */
export const frameSide = (value: number) => Math.min(CANVAS_NEW_FRAME.maxSide, Math.max(1, Math.round(value)))

/**
 * The ids from `anchor` to `to` in the order the layer tree shows its rows, `to` last so it
 * is the primary. An anchor the rows no longer show starts a new range at `to`.
 */
export function rangeSelection(rows: readonly string[], anchor: string | null, to: string) {
  const from = anchor === null ? -1 : rows.indexOf(anchor)
  const end = rows.indexOf(to)
  if (from === -1 || end === -1) return [to]
  return from <= end ? rows.slice(from, end + 1) : rows.slice(end, from + 1).reverse()
}

/** A selection with `id` taken out, or added as the primary. */
export const toggleSelection = (selection: readonly string[], id: string) =>
  selection.includes(id) ? selection.filter((held) => held !== id) : [...selection, id]

/** The selected ids that no other selected id holds, so a group move shifts each layer once. */
export function outermost(selection: readonly string[], parentOf: (id: string) => string | null) {
  const picked = new Set(selection)
  return selection.filter((id) => {
    for (let above = parentOf(id); above !== null; above = parentOf(above)) if (picked.has(above)) return false
    return true
  })
}

/**
 * How auto layout lays out layers as they stand on screen: a row when they spread wider
 * than tall, else a column; in the order they read along it; with the mean space between
 * neighbours as the gap, in frame pixels and never below 0. `boxes` are screen boxes,
 * `zoom` how many screen pixels a frame pixel takes.
 */
export function arrangement(items: readonly { id: string; box: Rect }[], zoom: number) {
  const centres = items.map(({ box }) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 }))
  const spread = (axis: 'x' | 'y') => {
    const values = centres.map((centre) => centre[axis])
    return values.length === 0 ? 0 : Math.max(...values) - Math.min(...values)
  }
  const direction: 'row' | 'column' = items.length > 1 && spread('x') > spread('y') ? 'row' : 'column'
  const start = (box: Rect) => (direction === 'row' ? box.left : box.top)
  const end = (box: Rect) => (direction === 'row' ? box.left + box.width : box.top + box.height)
  const sorted = [...items].sort((a, b) => start(a.box) - start(b.box))
  const spaces = sorted.slice(1).map((item, index) => start(item.box) - end(sorted[index]!.box))
  const mean = spaces.length === 0 ? 0 : spaces.reduce((sum, space) => sum + space, 0) / spaces.length
  return { direction, order: sorted.map((item) => item.id), gap: Math.max(0, Math.round(mean / zoom)) }
}

export type Tool = 'select' | 'hand' | 'frame' | 'rectangle' | 'ellipse' | 'text'
export type DrawTool = Exclude<Tool, 'select' | 'hand'>

/** How far a press travels before it is a drag, in screen pixels. */
export const DRAG_THRESHOLD = 4

/** What a press without a drag places; text takes the size of its words. */
const DEFAULT_SIZE: Record<DrawTool, { width: number; height: number } | null> = {
  frame: { width: 320, height: 200 },
  rectangle: { width: 120, height: 120 },
  ellipse: { width: 120, height: 120 },
  text: null,
}

/** A drawn box in its parent's pixels; a null size is left to the content. */
export type DrawnBox = { left: number; top: number; width: number | null; height: number | null }

/**
 * A screen point in the pixels of the parent a layer is drawn into: from the parent's
 * border box on screen, through the zoom, less its border, since an absolute child is
 * placed from the padding box.
 */
export function pointInParent(point: { x: number; y: number }, parent: { left: number; top: number; clientLeft: number; clientTop: number }, zoom: number) {
  return { x: (point.x - parent.left) / zoom - parent.clientLeft, y: (point.y - parent.top) / zoom - parent.clientTop }
}

/**
 * The box a press and its release draw, both in the parent's pixels: corner to corner in any
 * direction, or the tool's own size from the press when the pointer moved less than the drag
 * threshold on screen. Dragged text keeps its width and lets its words set the height.
 */
export function drawnBox(tool: DrawTool, from: { x: number; y: number }, to: { x: number; y: number }, zoom: number): DrawnBox {
  const dragged = Math.hypot(to.x - from.x, to.y - from.y) * zoom >= DRAG_THRESHOLD
  if (!dragged) {
    const size = DEFAULT_SIZE[tool]
    return { left: Math.round(from.x), top: Math.round(from.y), width: size?.width ?? null, height: size?.height ?? null }
  }
  const left = Math.round(Math.min(from.x, to.x))
  const top = Math.round(Math.min(from.y, to.y))
  const width = Math.max(1, Math.round(Math.max(from.x, to.x)) - left)
  const height = Math.max(1, Math.round(Math.max(from.y, to.y)) - top)
  return { left, top, width, height: tool === 'text' ? null : height }
}

/** Drawn text goes without a name, so the layers list shows its words. */
const DRAWN: Record<DrawTool, { name?: string; style: Record<string, string>; text?: string }> = {
  frame: { name: 'Frame', style: { 'background-color': 'white', overflow: 'hidden' } },
  rectangle: { name: 'Rectangle', style: { 'background-color': 'gainsboro' } },
  ellipse: { name: 'Ellipse', style: { 'background-color': 'gainsboro', 'border-radius': '50%' } },
  text: { style: { 'font-size': '16px', color: 'black' }, text: 'Text' },
}

/** The layer one tool draws in a box, as `insertLayer` takes it. Text without a width stays on one line. */
export function drawnLayer(tool: DrawTool, box: DrawnBox): DrawnLayer {
  const { name, style, text } = DRAWN[tool]
  return {
    ...(name === undefined ? {} : { name }),
    ...(text === undefined ? {} : { text }),
    style: {
      position: 'absolute',
      left: `${box.left}px`,
      top: `${box.top}px`,
      ...(box.width === null ? {} : { width: `${box.width}px` }),
      ...(box.height === null ? {} : { height: `${box.height}px` }),
      ...(tool === 'text' && box.width === null ? { 'white-space': 'nowrap' } : {}),
      ...style,
    },
  }
}

/** A layer under the press point, as the stage reads it from the page. */
export type ParentCandidate = {
  id: string
  /** An element a drawn box may go into: not a text, a picture, a line or part of an SVG. */
  holder: boolean
  /** Its computed overflow clips what it holds. */
  clips: boolean
  /** It lays its children out as flex or grid. */
  layout: boolean
  elementChild: boolean
  /** It holds words and nothing else. */
  onlyText: boolean
}

/**
 * The layer a box drawn at a point goes into: the innermost candidate that is a container,
 * else null for the frame itself. `chain` runs from the layer under the point outwards.
 */
export function drawParent(chain: readonly ParentCandidate[]) {
  return chain.find((layer) => layer.holder && !layer.onlyText && (layer.clips || layer.layout || layer.elementChild))?.id ?? null
}
