import { DEFAULT_PROJECT_COLOR } from '@manor/contracts'
import { contrast, ensureContrast, fromHex, ramp, toHex, type Oklch } from '@manor/blobatar'
import { accentHue } from './accentHue'
import { DEFAULT_BLOB_TONE } from './blobShapes'

/**
 * The colours of a person's bubble in a DM, taken from the face they are talking to (a
 * project thread uses the vivid terms with the project colour, below).
 *
 * Two fills exist. The vivid one is full chroma in the face's hue, as light as white text
 * still clears a hair over AA (4.5:1) on it. Yellows and olives go brown at that lightness,
 * so they move to the nearest hue that stays bright there. The face one is the colour of
 * the head itself, tone included, under dark text.
 *
 * `wash` is the fill moved further towards black, for code and inline chips inside the
 * text. `chip` is a low veil for the rows that sit above the text (the reply row, an
 * attached file), so they read as part of the bubble instead of a dark box.
 */
export interface BubbleTint {
  fill: string
  ink: string
  wash: string
  chip: string
}

/** A hair over 4.5:1, because the pair is read back from 8-bit hex. */
const INK_FLOOR = 4.6
const WASH_SHARE = 0.22
/** The light theme's text colour. */
const DARK_INK = '#16181b'
/** Dark text on a face fill: well over AA, so it still holds on the wash and the veil. */
const DARK_INK_FLOOR = 6.5
/** The least lightness of the other person's fill, so it stays clear of the vivid one beside it. */
const OTHER_LIGHTNESS = 0.86
/** Dark text needs the wash to stay pale, so it takes a smaller step than the white ink's. */
const PALE_WASH_SHARE = 0.1
const WHITE = { l: 1, c: 0, h: 0 }
const CHIP_VEIL = 'rgba(255, 255, 255, 0.14)'
/** Where the search for the fill starts; `toHex` and `contrast` pull the chroma into gamut. */
const VIVID = { l: 0.72, c: 0.22 }

/** OKLCh hue: the yellow and olive band, which darkens to brown, folded out to its edges. */
const vividHue = (h: number) => (h > 48 && h <= 102 ? 44 + (h - 48) * 0.08 : h > 102 && h < 138 ? 138 + (h - 102) * 0.1 : h)

/** Greens, blues and purples: the hues whose vivid fill still reads as the face. */
const keepsVivid = (h: number) => (h >= 138 && h < 172) || (h >= 240 && h < 320)

interface Face {
  color: string
  avatar?: string | undefined
  avatarTone?: number | undefined
}

/**
 * The bubbles of a DM. `own` is what the person at this device wrote, `other` what the
 * second person wrote in a DM two people share.
 *
 * Alone, the user's bubble is vivid where that hue still matches the face and wears the
 * face's own colour everywhere else. In a shared DM the two fills mark who wrote what:
 * vivid for the viewer, the face's colour for the other person, whatever the hue.
 * `shared` comes from the chat and never from the loaded messages, so no bubble changes
 * colour when older ones load.
 *
 * Undefined keeps the plain bubble: a portrait has no single colour to wear, and an
 * accent that is not a hex gives the face no hue of ours to match.
 */
export function dmBubbleTints(agent: Face, shared: boolean): { own: BubbleTint; other: BubbleTint } | undefined {
  if (agent.avatar !== undefined && agent.avatar !== '') return undefined
  const hue = accentHue(agent.color)
  if (hue === undefined) return undefined
  const { head } = ramp(hue, true, agent.avatarTone ?? DEFAULT_BLOB_TONE)
  if (head === undefined) return undefined
  const h = (head.h + 360) % 360
  return {
    own: shared || keepsVivid(h) ? whiteInkTint({ ...VIVID, h: vividHue(h) }) : darkInkTint(head),
    other: darkInkTint({ ...head, l: Math.max(head.l, OTHER_LIGHTNESS) }),
  }
}

/**
 * The user's own bubble in a project thread, filled with the project's icon colour on
 * the same white-ink terms as a DM. The grey default means no colour was picked, so
 * it keeps the plain bubble, as does anything that is not a six-digit hex.
 */
export function projectBubbleTint(project: { color: string }): BubbleTint | undefined {
  const color = project.color.trim()
  if (!/^#[0-9a-f]{6}$/i.test(color) || color.toLowerCase() === DEFAULT_PROJECT_COLOR.toLowerCase()) return undefined
  return whiteInkTint(fromHex(color))
}

/** The colour as it is, lightened only as far as dark text needs. */
function darkInkTint(color: Oklch): BubbleTint {
  const ink = fromHex(DARK_INK)
  const light = { ...color }
  while (light.l < 0.95 && contrast(fromHex(toHex(light)), ink) < DARK_INK_FLOOR) light.l += 0.01
  const fill = toHex(light)
  return { fill, ink: DARK_INK, wash: mixHex(fill, '#000000', PALE_WASH_SHARE), chip: 'rgba(0, 0, 0, 0.07)' }
}

function whiteInkTint(color: Oklch): BubbleTint {
  const fill = toHex(ensureContrast(color, WHITE, INK_FLOOR))
  return { fill, ink: '#ffffff', wash: mixHex(fill, '#000000', WASH_SHARE), chip: CHIP_VEIL }
}

/** `color-mix(in srgb, a, b share)`, which is monotone in every channel. */
function mixHex(a: string, b: string, share: number): string {
  const channel = (hex: string, at: number) => parseInt(hex.slice(1 + at * 2, 3 + at * 2), 16)
  return `#${[0, 1, 2]
    .map((at) => Math.round(channel(a, at) + (channel(b, at) - channel(a, at)) * share).toString(16).padStart(2, '0'))
    .join('')}`
}
