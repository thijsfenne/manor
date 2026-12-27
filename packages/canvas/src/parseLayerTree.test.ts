import { describe, expect, it } from 'vitest'
import { importHtml } from './importHtml'
import { CANVAS_LIMITS } from './model'
import { parseLayerTree } from './parseLayerTree'

/** A `div` `a` holding the text `b`. */
const a = { id: 'a', kind: 'element', tag: 'div', attrs: { style: 'color: red' }, children: ['b'] }
const b = { id: 'b', kind: 'text', text: 'hello' }
const tree = (layers: Record<string, unknown>, roots: unknown = ['a']) => ({ roots, layers })
const div = (id: string, children: string[]) => ({ id, kind: 'element', tag: 'div', attrs: {}, children })
const forest = (layers: { id: string }[]) => tree(Object.fromEntries(layers.map((layer) => [layer.id, layer])), layers.map((layer) => layer.id))

describe('parseLayerTree', () => {
  it('returns an equal tree with only the known fields', () => {
    expect(parseLayerTree(tree({ a, b }))).toEqual(tree({ a, b }))
    expect(parseLayerTree({ ...tree({ a: { ...a, extra: 1 }, b }), extra: 1 })).toEqual(tree({ a, b }))
  })

  it.each([
    ['not an object', null, 'not an object'],
    ['roots that are not ids', tree({ a, b }, [1]), 'roots'],
    ['a key that differs from the id', tree({ a: { ...a, id: 'x' }, b }), 'different id'],
    ['an unknown kind', tree({ a, b: { id: 'b', kind: 'image' } }), 'neither'],
    ['a tag a frame may not hold', tree({ a: { ...a, tag: 'script' }, b }), 'tag'],
    ['an attribute that is not text', tree({ a: { ...a, attrs: { width: 3 } }, b }), 'attributes'],
    ['a style that is too long', tree({ a: { ...a, attrs: { style: 'x'.repeat(CANVAS_LIMITS.styleChars + 1) } }, b }), 'style'],
    ['a text that is too long', tree({ a, b: { ...b, text: 'x'.repeat(CANVAS_LIMITS.textChars + 1) } }), 'text of layer b'],
    ['a missing child', tree({ a: { ...a, children: ['b', 'z'] }, b }), 'z does not exist'],
    ['a shared child', tree({ a, b }, ['a', 'b']), 'more than once'],
    ['a cycle', tree({ a: div('a', ['c']), c: div('c', ['a']) }), 'more than once'],
    ['an orphan', tree({ a, b, c: { ...b, id: 'c' } }), 'no root reaches'],
  ])('refuses %s', (_name, value, reason) => {
    expect(() => parseLayerTree(value)).toThrow(reason)
  })

  it('does not count an inline picture as style, as the importer does not', () => {
    const picture = `url("data:image/png;base64,${'A'.repeat(CANVAS_LIMITS.styleChars)}")`
    const { tree: imported } = importHtml(`<div style='background-image: ${picture}'>x</div>`)
    expect(JSON.stringify(imported)).toContain('AAAA')
    expect(parseLayerTree(imported)).toEqual(imported)
  })

  it('refuses a tree over the depth, count or byte budget', () => {
    const deep = Array.from({ length: CANVAS_LIMITS.depth + 1 }, (_, index) => div(`l${index}`, index === CANVAS_LIMITS.depth ? [] : [`l${index + 1}`]))
    expect(() => parseLayerTree({ ...forest(deep), roots: ['l0'] })).toThrow('deeper')
    const many = Array.from({ length: CANVAS_LIMITS.layers + 1 }, (_, index) => div(`l${index}`, []))
    expect(() => parseLayerTree(forest(many))).toThrow(`more than ${CANVAS_LIMITS.layers} layers`)
    const texts = Array.from({ length: 60 }, (_, index) => ({ ...b, id: `t${index}`, text: 'x'.repeat(CANVAS_LIMITS.textChars) }))
    expect(() => parseLayerTree(forest(texts))).toThrow('larger than')
    // Counted as stored bytes: these fit as characters and not as UTF-8.
    const accented = texts.slice(0, 30).map((layer) => ({ ...layer, text: 'é'.repeat(CANVAS_LIMITS.textChars) }))
    expect(() => parseLayerTree(forest(accented))).toThrow('larger than')
  })
})
