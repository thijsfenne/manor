import { describe, expect, it } from 'vitest'
import { sanitizeAttributes, sanitizeStyle } from './sanitize'

const PICTURE = 'data:image/png;base64,iVBORw0KGgo='

describe('sanitizeStyle', () => {
  it('keeps a normal style unchanged', () => {
    const style = 'display: flex; gap: 8px; color: #333; padding: calc(4px + 1em)'
    expect(sanitizeStyle(style)).toEqual({ style, dropped: [] })
  })

  it('changes nothing the second time', () => {
    const first = sanitizeStyle(`--gap: 4px; margin: var(--gap); height: 50vh; background: url("${PICTURE}")`)
    expect(first.dropped).toEqual([])
    expect(sanitizeStyle(first.style)).toEqual({ style: first.style, dropped: [] })
  })

  it('prefixes custom properties where they are declared and read', () => {
    expect(sanitizeStyle('--brand: red; color: var(--brand)').style).toBe('--mc-brand: red; color: var(--mc-brand)')
  })

  it('turns viewport units into frame units', () => {
    expect(sanitizeStyle('height: 100vh; width: 50dvw').style).toBe('height: 100cqh; width: 50cqw')
  })

  it('leaves quoted text alone', () => {
    const style = 'font-family: "--brand 100vh"'
    expect(sanitizeStyle(style).style).toBe(style)
  })

  it.each([
    'background: url(https://example.test/a.png)',
    'background: url(//example.test/a.png)',
    'background: URL(https://example.test/a.png)',
    'background: \\75 rl(https://example.test/a.png)',
    'color: red /* note */',
    'background: image-set("a.png" 1x)',
    'width: expression(alert(1))',
    'pointer-events: none',
    'cursor: pointer',
    'animation: spin 1s',
    'transition: color 1s',
    'color: red {',
    'background: url("data:image/svg+xml;base64,PHN2Zz4=")',
  ])('drops %s', (declaration) => {
    const result = sanitizeStyle(declaration)
    expect(result.style).toBe('')
    expect(result.dropped).toHaveLength(1)
  })

  it('keeps a raster picture as a background', () => {
    expect(sanitizeStyle(`background: url(${PICTURE})`)).toEqual({ style: `background: url("${PICTURE}")`, dropped: [] })
  })

  it('drops the whole style when a quote never closes', () => {
    const result = sanitizeStyle('color: red; font-family: "Mono')
    expect(result.style).toBe('')
    expect(result.dropped).toHaveLength(1)
  })

  it('keeps a gradient written over several lines', () => {
    expect(sanitizeStyle('background: linear-gradient(\n  red,\n  blue\n)').style).toBe('background: linear-gradient(   red,   blue )')
  })
})

describe('sanitizeAttributes', () => {
  it('drops attributes that run, link or name an element', () => {
    const result = sanitizeAttributes('a', { onclick: 'go()', href: '/x', class: 'a', id: 'b', srcdoc: '<p>' })
    expect(result.attrs).toEqual({})
    expect(result.dropped).toHaveLength(5)
  })

  it('keeps only a raster data URL as an image source', () => {
    expect(sanitizeAttributes('img', { src: PICTURE }).attrs).toEqual({ src: PICTURE })
    for (const src of ['https://example.test/a.png', 'javascript:alert(1)']) {
      expect(sanitizeAttributes('img', { src }).attrs).toEqual({})
    }
  })

  it('keeps drawing attributes of svg but no reference', () => {
    expect(sanitizeAttributes('path', { fill: 'url(#a)' }).attrs).toEqual({})
    const attrs = { fill: 'currentColor', d: 'M0 0L4 4' }
    expect(sanitizeAttributes('path', attrs).attrs).toEqual(attrs)
    expect(sanitizeAttributes('svg', { viewBox: '0 0 16 16' }).attrs).toEqual({ viewBox: '0 0 16 16' })
  })

  it('keeps nothing for a tag off the allowlist', () => {
    expect(sanitizeAttributes('script', { 'data-name': 'x', style: 'color: red' }).attrs).toEqual({})
  })
})

describe('hostile input', () => {
  it('answers at once for values built to make a pattern backtrack', () => {
    const started = performance.now()
    expect(sanitizeAttributes('g', { transform: 'scale(1) '.repeat(50) + 'x' }).attrs).toEqual({})
    expect(sanitizeAttributes('rect', { width: '1'.repeat(40_000) + 'x', opacity: '1'.repeat(40_000) + 'x' }).attrs).toEqual({})
    expect(sanitizeStyle(`color: ${'a'.repeat(7000)}`).style).not.toBe('')
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('does not answer for names every object has', () => {
    expect(sanitizeAttributes('img', { constructor: '1', __proto__: '1', toString: '1' }).attrs).toEqual({})
    expect(sanitizeAttributes('svg', { constructor: '1', hasOwnProperty: '1' }).attrs).toEqual({})
  })

  it('drops a blocked property under a vendor prefix', () => {
    expect(sanitizeStyle('-webkit-animation: spin 1s infinite; -webkit-transition: all 1s; -moz-user-select: none; color: red').style).toBe('color: red')
  })

  it('stores a picture quoted and leaves its data alone', () => {
    const { style } = sanitizeStyle('background: url(data:image/png;base64,AAAA1vh/AAAA)')
    expect(style).toBe('background: url("data:image/png;base64,AAAA1vh/AAAA")')
    expect(sanitizeStyle(style).style).toBe(style)
  })

  it('renames a custom property with a double dash inside it only once', () => {
    const { style } = sanitizeStyle('--color--primary: red; ---x: 1px; color: var(--color--primary)')
    expect(style).toBe('--mc-color--primary: red; --mc--x: 1px; color: var(--mc-color--primary)')
    expect(sanitizeStyle(style).style).toBe(style)
  })

  it('judges the length of a value in the form that is stored', () => {
    const first = sanitizeStyle(`margin: ${'1vh '.repeat(1999)}`)
    expect(sanitizeStyle(first.style)).toEqual({ style: first.style, dropped: [] })
  })

  it('leaves a picture that is spelled inside a quoted string alone', () => {
    const style = 'font-family: "url(data:image/png;base64,AAAA)"'
    expect(sanitizeStyle(style).style).toBe(style)
  })

  it('takes a picture only from a function named url', () => {
    expect(sanitizeStyle('background: noturl(data:image/png;base64,AAAA)').style).toBe('')
    expect(sanitizeStyle('--picture: \u00e9url(data:image/png;base64,AAAA)').style).toBe('')
    expect(sanitizeStyle('font-family: "Caf\u00e9 Sans"').style).toBe('font-family: "Caf\u00e9 Sans"')
  })

  it('drops native editing and a container of its own', () => {
    expect(sanitizeStyle('-webkit-user-modify: read-write; container-type: size; container: card / size; color: red').style).toBe('color: red')
  })

  it('keeps a group in a calculation', () => {
    const style = 'width: calc(100px - (10px + 20px))'
    expect(sanitizeStyle(style).style).toBe(style)
  })

  it('keeps a custom property out of an svg paint', () => {
    expect(sanitizeAttributes('rect', { fill: 'var(--accent)', stroke: 'currentColor' }).attrs).toEqual({ stroke: 'currentColor' })
  })

  it('takes a style with more bad declarations than a call takes arguments', () => {
    expect(sanitizeAttributes('div', { style: 'x:;'.repeat(150_000) }).attrs).toEqual({})
  })
})
