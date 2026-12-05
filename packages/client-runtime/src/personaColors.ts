// Shared with the native client, which offers the same swatches on its Face page.

export interface PersonaColorOption {
  value: string
  label: string
}

/**
 * The colours a persona is offered, in order. The first eight are the hues a project
 * picks from, so a room and an agent never sit beside each other in two shades of
 * nearly the same blue; the six after them fill the gaps between those hues on the
 * wheel, so no two faces share one. Not a set anyone is held to: the form keeps a custom swatch, and a
 * character brings its own clay colour along, which is offered as itself.
 */
export const PERSONA_COLOR_OPTIONS: readonly PersonaColorOption[] = [
  { value: '#8B7EC8', label: 'Purple' },
  { value: '#6FA8A0', label: 'Teal' },
  { value: '#D08A3E', label: 'Orange' },
  { value: '#7AA2F7', label: 'Blue' },
  { value: '#9ECE6A', label: 'Green' },
  { value: '#E0AF68', label: 'Amber' },
  { value: '#C77DBB', label: 'Pink' },
  { value: '#E5817C', label: 'Red' },
  { value: '#E183A1', label: 'Rose' },
  { value: '#EE8E64', label: 'Coral' },
  { value: '#E0CC55', label: 'Yellow' },
  { value: '#73CD9F', label: 'Mint' },
  { value: '#52BCCF', label: 'Cyan' },
  { value: '#B174D4', label: 'Magenta' },
]

const sameColor = (one: string, other: string) => one.toLowerCase() === other.toLowerCase()

/**
 * The swatches offered to a persona already wearing `color`. The set is fixed, and
 * a colour from outside it (a picked character's clay, or a hex typed before the
 * set existed) keeps its place on the end rather than leaving the row with nothing
 * selected while the avatar plainly wears something.
 */
export function personaColorChoices(color: string): readonly PersonaColorOption[] {
  const own = safeHex(color)
  if (PERSONA_COLOR_OPTIONS.some((option) => sameColor(option.value, own))) return PERSONA_COLOR_OPTIONS
  return [...PERSONA_COLOR_OPTIONS, { value: own, label: 'Its own colour' }]
}

/**
 * #abc and #aabbcc are the same colour, but only the long form gets past the
 * server's check, so the short one is grown rather than refused. Anything that is
 * not a hex at all is left exactly as typed for the server to answer for.
 */
export function expandHex(value: string): string {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value)
  if (!short) return value
  const [, r = '', g = '', b = ''] = short
  return `#${r}${r}${g}${g}${b}${b}`
}

/**
 * A hex the browser's colour input will accept, for a field the user can type
 * anything into. The typed value is what gets saved; this only keeps the swatch
 * beside it from resetting itself to black halfway through "#7aa".
 */
export function safeHex(value: string, fallback = '#8b93a1'): string {
  const clean = expandHex(value.trim())
  return /^#[0-9a-f]{6}$/i.test(clean) ? clean : fallback
}
