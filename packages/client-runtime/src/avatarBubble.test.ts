import { fromHex, toHex } from '@manor/blobatar'
import { describe, expect, it } from 'vitest'
import { DEFAULT_PROJECT_COLOR } from '@manor/contracts'
import { dmBubbleTints, projectBubbleTint } from './avatarBubble'
import { BLOB_TONES } from './blobShapes'

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
const hexAt = (hue: number) => {
  const toByte = (value: number) => Math.round(value * 255).toString(16).padStart(2, '0')
  const angle = (hue * Math.PI) / 180
  return `#${toByte(0.5 + 0.4 * Math.cos(angle))}${toByte(0.5 + 0.4 * Math.cos(angle - 2.1))}${toByte(0.5 + 0.4 * Math.cos(angle + 2.1))}`
}

const TONES = [...BLOB_TONES.map((entry) => entry.value), 0.3] // 0.3 is not offered in the picker but can be stored.
const hueOf = (hex: string) => (fromHex(hex).h + 360) % 360

describe('dmBubbleTints', () => {
  const own = (color: string, avatarTone?: number) => {
    const { fill, ink } = dmBubbleTints({ color, avatarTone }, false)!.own
    return [fill, ink]
  }

  it('keeps the vivid fill under white text for green, blue and purple faces', () => {
    expect(own('#6b3498', 0.5)).toEqual(['#9c48de', '#ffffff'])
    expect(own('#4C9F70')).toEqual(['#00844e', '#ffffff'])
    expect(own('#7AA2F7', 0.7)).toEqual(['#2e66f3', '#ffffff'])
  })

  it('wears the colour of every other face, tone included, under dark text', () => {
    expect(own('#E0AF68', 0.9)).toEqual(['#ffca7e', '#16181b'])
    expect(own('#ffc800', 0.9)).toEqual(['#ffcd40', '#16181b'])
    expect(own('#52BCCF', 0.1)).toEqual(['#8ce0f1', '#16181b'])
    expect(own('#6FA8A0', 0.7)).toEqual(['#00b0a2', '#16181b'])
    expect(own('#E5817C', 0.7)).toEqual(['#fb7571', '#16181b'])
    expect(own('#C77DBB', 0.1)).toEqual(['#f3bde9', '#16181b'])
  })

  it('draws the line between the two at hue 138 to 172 and 240 to 320', () => {
    const inkAt = (h: number) => dmBubbleTints({ color: toHex({ l: 0.65, c: 0.09, h }) }, false)!.own.ink
    for (const hue of [141, 169, 243, 317]) expect(inkAt(hue), `hue ${hue}`).toBe('#ffffff')
    for (const hue of [135, 175, 237, 323]) expect(inkAt(hue), `hue ${hue}`).toBe('#16181b')
  })

  it('in a shared DM is vivid for the viewer and the face for the other person', () => {
    const shared = dmBubbleTints({ color: '#C77DBB', avatarTone: 0.1 }, true)!
    expect([shared.own.fill, shared.own.ink]).toEqual(['#c033b1', '#ffffff'])
    expect([shared.other.fill, shared.other.ink]).toEqual(['#f3bde9', '#16181b'])
  })

  it('keeps text readable on the fill and the wash at every hue and tone, in both kinds of DM', () => {
    for (const tone of TONES) {
      for (let hue = 0; hue < 360; hue += 3) {
        for (const shared of [false, true]) {
          const tints = dmBubbleTints({ color: hexAt(hue), avatarTone: tone }, shared)!
          for (const { fill, ink, wash } of [tints.own, tints.other]) {
            expect(contrast(ink, fill)).toBeGreaterThanOrEqual(ink === '#ffffff' ? 4.5 : 6.5)
            expect(contrast(ink, wash)).toBeGreaterThanOrEqual(4.5)
          }
        }
      }
    }
  })

  it('in a shared DM gives every face a vivid own fill, never brown, and a clearly lighter one for the other', () => {
    for (const tone of TONES) {
      for (let hue = 0; hue < 360; hue += 3) {
        const { own: mine, other } = dmBubbleTints({ color: hexAt(hue), avatarTone: tone }, true)!
        expect(mine.ink).toBe('#ffffff')
        // Teal tops out near 0.09 in sRGB at this lightness; a dulled face colour sits near 0.05.
        expect(fromHex(mine.fill).c).toBeGreaterThan(0.085)
        expect(hueOf(mine.fill) < 50 || hueOf(mine.fill) > 135).toBe(true)
        expect(other.ink).toBe('#16181b')
        expect(fromHex(other.fill).l).toBeGreaterThan(0.85)
        expect(contrast(mine.fill, other.fill)).toBeGreaterThan(2.5)
      }
    }
  })

  it('keeps the plain bubble for a portrait or a colour that is not a hex', () => {
    expect(dmBubbleTints({ color: '#4a9eff', avatar: 'data:image/png;base64,AAAA' }, false)).toBeUndefined()
    expect(dmBubbleTints({ color: 'var(--color-primary)' }, true)).toBeUndefined()
  })
})

describe('projectBubbleTint', () => {
  it('fills with the project colour under white ink, darkened only as far as AA needs', () => {
    const dark = projectBubbleTint({ color: '#1f4e8c' })
    expect(dark).toEqual({ fill: '#1f4e8c', ink: '#ffffff', wash: expect.any(String), chip: expect.stringMatching(/^rgba\(255, 255, 255, 0\./) })
    for (const color of ['#E0AF68', '#9ECE6A']) {
      const tint = projectBubbleTint({ color })
      expect(tint?.ink).toBe('#ffffff')
      expect(contrast('#ffffff', tint?.fill ?? '#ffffff')).toBeGreaterThanOrEqual(4.5)
      expect(luminance(tint?.fill ?? '')).toBeLessThan(luminance(color))
    }
  })

  it('keeps the plain bubble when the project has no colour of its own', () => {
    expect(projectBubbleTint({ color: DEFAULT_PROJECT_COLOR })).toBeUndefined()
    expect(projectBubbleTint({ color: DEFAULT_PROJECT_COLOR.toLowerCase() })).toBeUndefined()
    expect(projectBubbleTint({ color: 'var(--color-primary)' })).toBeUndefined()
  })
})
