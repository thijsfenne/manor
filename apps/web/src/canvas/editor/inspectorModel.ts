/**
 * Pure conversions between what the inspector shows and the inline style it writes, for the
 * Typography and Position sections. Kept free of the DOM so tests can run them on plain values.
 */

type Patch = Record<string, string | null>

const trim = (value: number, places: number) => {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

/** Letter spacing as a percentage of the font size, from the computed spacing in pixels. 0 for a font size of 0. */
export function letterSpacingPercent(spacingPx: number, fontSize: number) {
  return fontSize > 0 ? (spacingPx / fontSize) * 100 : 0
}

/** A typed percentage of the font size, written in `em` so it keeps its proportion when the size changes. */
export function letterSpacingPatch(percent: number): Patch {
  return { 'letter-spacing': `${trim(percent / 100, 4)}em` }
}

/** The computed `letter-spacing` in pixels; `normal` is no extra spacing. */
export const readLetterSpacing = (value: string) => (value === 'normal' ? 0 : Number.parseFloat(value) || 0)

const ANGLE = /^(-?[\d.]+(?:e-?\d+)?)(deg|rad|grad|turn)?$/i
const DEGREES_PER = { deg: 1, rad: 180 / Math.PI, grad: 0.9, turn: 360 } as const

/**
 * The computed `rotate` in degrees. The browser gives one angle, or an axis (`x`, `y` or three numbers) and then the angle;
 * `none` and a rotation about an axis other than z, which does not turn the layer on the page, read as 0.
 */
export function readRotate(value: string) {
  const parts = value.trim().split(/\s+/)
  if (parts.length === 2 && /^[xy]$/i.test(parts[0] ?? '')) return 0
  if (parts.length === 4 && !(Number(parts[0]) === 0 && Number(parts[1]) === 0)) return 0
  const match = ANGLE.exec(parts.at(-1) ?? '')
  if (match === null) return 0
  const unit = (match[2]?.toLowerCase() ?? 'deg') as keyof typeof DEGREES_PER
  return trim(Number(match[1]) * DEGREES_PER[unit], 2)
}

/** A typed rotation in degrees, brought into -180 to 180 so a full turn reads as none; 0 removes it. */
export function rotatePatch(degrees: number): Patch {
  const turned = trim(degrees % 360, 2)
  const angle = turned > 180 ? turned - 360 : turned <= -180 ? turned + 360 : turned
  return { rotate: angle === 0 ? null : `${trim(angle, 2)}deg` }
}

export type VerticalAlign = 'top' | 'middle' | 'bottom'

/** The part of a layer's measurements vertical alignment reads and writes. */
type FlexBox = { flex: boolean; direction: 'row' | 'column'; reverse: boolean; justify: string; align: string; block: boolean }

const START = new Set(['flex-start', 'start', 'self-start', 'normal', 'stretch', 'baseline', 'first baseline', 'last baseline'])
const END = new Set(['flex-end', 'end', 'self-end'])

/** Which end of an axis a computed `justify-content` or `align-items` keeps its content at, null for a spread such as space-between. */
function sideOf(value: string, reversed: boolean): VerticalAlign | null {
  if (value === 'center' || value === 'safe center' || value === 'unsafe center') return 'middle'
  if (START.has(value)) return reversed ? 'bottom' : 'top'
  if (END.has(value)) return reversed ? 'top' : 'bottom'
  return null
}

/**
 * Where a layer's text sits vertically in its box: at the top for a box that is not flex,
 * else as its flex alignment holds it on the vertical axis, which is `justify-content` in a
 * column (from the bottom when reversed) and `align-items` in a row. Null where no single
 * side applies, such as `space-between`.
 */
export function verticalAlignOf(box: FlexBox): VerticalAlign | null {
  if (!box.flex) return 'top'
  return box.direction === 'column' ? sideOf(box.justify, box.reverse) : sideOf(box.align, false)
}

const TO_FLEX = { top: 'flex-start', middle: 'center', bottom: 'flex-end' } as const
const TO_REVERSED = { top: 'flex-end', middle: 'center', bottom: 'flex-start' } as const

/**
 * The style that puts a text layer's words at the top, middle or bottom of its box. A box that
 * is not flex becomes a flex column, which keeps one line of words per line and lets the
 * words' own text alignment work as before; a flex box keeps its direction and takes the
 * alignment on its vertical axis.
 */
export function verticalAlignPatch(box: FlexBox, side: VerticalAlign): Patch {
  if (!box.flex) return { display: box.block ? 'flex' : 'inline-flex', 'flex-direction': 'column', 'justify-content': TO_FLEX[side] }
  if (box.direction === 'row') return { 'align-items': TO_FLEX[side] }
  return { 'justify-content': (box.reverse ? TO_REVERSED : TO_FLEX)[side] }
}

/** A font offered in the Typography section, as a stack that falls back to what the system has. */
export type FontStack = { value: string; label: string }

/** Frames load no web fonts, so only stacks the system can draw are offered. */
export const FONT_STACKS: readonly FontStack[] = [
  { value: "system-ui, -apple-system, 'Segoe UI', sans-serif", label: 'System' },
  { value: "'Helvetica Neue', Helvetica, Arial, sans-serif", label: 'Helvetica Neue' },
  { value: 'Arial, Helvetica, sans-serif', label: 'Arial' },
  { value: "'Avenir Next', Avenir, 'Segoe UI', sans-serif", label: 'Avenir Next' },
  { value: "Georgia, 'Times New Roman', serif", label: 'Georgia' },
  { value: "'Times New Roman', Times, serif", label: 'Times New Roman' },
  { value: 'ui-monospace, Menlo, Consolas, monospace', label: 'Menlo' },
]

/** A font stack compared without its quotes, spacing or case, the way the browser may serialise it differently from how it was written. */
export const fontKey = (stack: string) => stack.split(',').map((name) => name.trim().replace(/^["']|["']$/g, '').toLowerCase()).join(',')

/** The first name in a font stack, without quotes, to label a family the list does not offer. */
export const fontLabel = (stack: string) => stack.split(',')[0]?.trim().replace(/^["']|["']$/g, '') || stack

/** The offered stack a computed `font-family` matches, or null for a family of its own. */
export const matchFontStack = (family: string) => FONT_STACKS.find((stack) => fontKey(stack.value) === fontKey(family)) ?? null
