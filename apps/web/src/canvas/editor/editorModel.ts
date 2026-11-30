import { readStyle, type CanvasLayerTree } from '@manor/canvas'

/** What the editor changes: the frame's own style and its layers. */
export type Draft = { style: string; tree: CanvasLayerTree }

/** The editor's own undo stack. Drafts are immutable, so a step is a pointer, not a copy. */
export type History = { past: readonly Draft[]; present: Draft; future: readonly Draft[] }

/** Steps the editor keeps; the frame's stored revisions are a separate, coarser history. */
const HISTORY_STEPS = 200

export const startHistory = (present: Draft): History => ({ past: [], present, future: [] })

/** One step the user can take back. The same draft again is no step. */
export function commit(history: History, next: Draft): History {
  if (next.tree === history.present.tree && next.style === history.present.style) return history
  return { past: [...history.past, history.present].slice(-HISTORY_STEPS), present: next, future: [] }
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
 * Where a dragged layer lands among its siblings: before the first one in flow whose middle
 * lies past the pointer along the parent's direction, else after the last. `others` are the
 * siblings without the dragged layer, in order; one that is positioned absolutely is not in
 * the flow and is passed over. `index` counts `others`, as `moveLayer` takes it, and `line`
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
