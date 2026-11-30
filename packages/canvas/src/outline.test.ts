import { describe, expect, it } from 'vitest'
import { importHtml } from './importHtml'
import { outlineLayers } from './outline'

function load(html: string) {
  let next = 0
  return importHtml(html, { newId: () => `id${(next += 1)}` }).tree
}

describe('outlineLayers', () => {
  it('writes one indented line per layer', () => {
    const tree = load('<div style="color: red"><p>hi "you"</p></div><img alt="logo">')
    expect(outlineLayers(tree)).toEqual({
      text: ['id1 div style="color: red"', '  id2 p', '    id3 "hi \\"you\\""', 'id4 img alt="logo"'].join('\n'),
      layers: 4,
      shown: 4,
    })
  })

  it('shortens long values from the roots and shows text and style in full from a layer', () => {
    const text = 'x'.repeat(130)
    const style = `width: ${'1'.repeat(300)}px`
    const alt = 'a'.repeat(90)
    const tree = load(`<div style="${style}"><p>${text}</p></div><img alt="${alt}">`)
    expect(outlineLayers(tree).text.split('\n')).toEqual([
      `id1 div style="${style.slice(0, 240)}…"`,
      '  id2 p',
      `    id3 "${text.slice(0, 120)}…"`,
      `id4 img alt="${alt.slice(0, 80)}…"`,
    ])
    expect(outlineLayers(tree, { root: 'id1' }).text.split('\n')[0]).toBe(`id1 div style="${style}"`)
    expect(outlineLayers(tree, { root: 'id3' })).toEqual({ text: `id3 "${text}"`, layers: 1, shown: 1 })
    expect(outlineLayers(tree, { root: 'id4' }).text).toBe(`id4 img alt="${alt.slice(0, 80)}…"`)
  })

  it('stops before passing maxChars and counts what is under the start', () => {
    const tree = load('<ul><li>one</li><li>two</li></ul>')
    expect(outlineLayers(tree, { maxChars: 20 })).toEqual({ text: 'id1 ul\n  id2 li', layers: 5, shown: 2 })
    expect(outlineLayers(tree, { root: 'id4' })).toEqual({ text: 'id4 li\n  id5 "two"', layers: 2, shown: 2 })
    expect(outlineLayers(tree, { root: 'id5', maxChars: 3 })).toEqual({ text: 'id5 "two"', layers: 1, shown: 1 })
  })

  it('throws for an unknown root', () => {
    expect(() => outlineLayers(load('<p>a</p>'), { root: 'zz' })).toThrow('Layer zz does not exist.')
  })
})
