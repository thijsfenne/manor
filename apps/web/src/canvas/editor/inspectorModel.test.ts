import { describe, expect, it } from 'vitest'
import { letterSpacingPatch, letterSpacingPercent, matchFontStack, readLetterSpacing, readRotate, rotatePatch, verticalAlignOf, verticalAlignPatch } from './inspectorModel'

describe('letter spacing', () => {
  it('shows the computed pixels as a percentage of the font size and writes it back in em', () => {
    expect(letterSpacingPercent(readLetterSpacing('-0.32px'), 16)).toBeCloseTo(-2)
    expect(letterSpacingPercent(readLetterSpacing('normal'), 16)).toBe(0)
    expect(letterSpacingPercent(2, 0)).toBe(0)
    expect(letterSpacingPatch(-2)).toEqual({ 'letter-spacing': '-0.02em' })
    expect(letterSpacingPatch(12.5)).toEqual({ 'letter-spacing': '0.125em' })
  })
})

describe('vertical alignment', () => {
  const block = { flex: false, direction: 'column', reverse: false, justify: 'normal', align: 'normal', block: true } as const

  it('makes a box of words a flex column and reads it back', () => {
    const patch = verticalAlignPatch(block, 'bottom')
    expect(patch).toEqual({ display: 'flex', 'flex-direction': 'column', 'justify-content': 'flex-end' })
    expect(verticalAlignOf(block)).toBe('top')
    expect(verticalAlignOf({ ...block, flex: true, justify: 'flex-end' })).toBe('bottom')
    expect(verticalAlignPatch({ ...block, block: false }, 'top')).toMatchObject({ display: 'inline-flex' })
  })

  it('aligns a flex box on its vertical axis', () => {
    const row = { ...block, flex: true, direction: 'row' } as const
    expect(verticalAlignPatch(row, 'middle')).toEqual({ 'align-items': 'center' })
    expect(verticalAlignOf({ ...row, align: 'center' })).toBe('middle')
    const reversed = { ...block, flex: true, reverse: true }
    expect(verticalAlignPatch(reversed, 'top')).toEqual({ 'justify-content': 'flex-end' })
    expect(verticalAlignOf({ ...reversed, justify: 'flex-end' })).toBe('top')
    expect(verticalAlignOf({ ...block, flex: true, justify: 'space-between' })).toBeNull()
  })
})

describe('rotation and fonts', () => {
  it('reads and writes a rotation in degrees', () => {
    expect(readRotate('none')).toBe(0)
    expect(readRotate('45deg')).toBe(45)
    expect(readRotate('0 0 1 0.5turn')).toBe(180)
    expect(readRotate('1 0 0 30deg')).toBe(0)
    expect(readRotate('x 45deg')).toBe(0)
    expect(readRotate('y 45deg')).toBe(0)
    expect(readRotate('z 45deg')).toBe(45)
    expect(rotatePatch(0)).toEqual({ rotate: null })
    expect(rotatePatch(270)).toEqual({ rotate: '-90deg' })
    expect(rotatePatch(-360)).toEqual({ rotate: null })
  })

  it('matches a computed family however it is quoted', () => {
    expect(matchFontStack('"Helvetica Neue", Helvetica, Arial, sans-serif')?.label).toBe('Helvetica Neue')
    expect(matchFontStack('Inter, sans-serif')).toBeNull()
  })
})
