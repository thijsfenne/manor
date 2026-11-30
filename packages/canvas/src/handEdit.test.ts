import { describe, expect, it } from 'vitest'
import { duplicateLayer, moveLayer, parentOf, patchStyle, readStyle, sanitizeTree, setLayerStyle, siblingsOf } from './edit'
import { importHtml } from './importHtml'
import { layerTitle } from './layerName'
import { parseLayerTree } from './parseLayerTree'
import type { CanvasLayerTree } from './model'

/** Ids `l1`, `l2`, … in document order. */
function load(html: string) {
  let next = 0
  return importHtml(html, { newId: () => `l${(next += 1)}` }).tree
}

const ROW = '<div style="display: flex"><span>A</span><span>B</span><span>C</span></div><p>after</p>'

function childrenOf(tree: CanvasLayerTree, id: string) {
  const layer = tree.layers[id]
  return layer?.kind === 'element' ? layer.children : undefined
}

describe('moveLayer', () => {
  it('reorders a layer among its siblings and leaves every id as it was', () => {
    const tree = load(ROW)
    expect(childrenOf(tree, 'l1')).toEqual(['l2', 'l4', 'l6'])
    const moved = moveLayer(tree, 'l2', 2)
    expect(childrenOf(moved, 'l1')).toEqual(['l4', 'l6', 'l2'])
    expect(Object.keys(moved.layers).sort()).toEqual(Object.keys(tree.layers).sort())
    expect(childrenOf(moveLayer(tree, 'l6', 0), 'l1')).toEqual(['l6', 'l2', 'l4'])
    expect(childrenOf(tree, 'l1')).toEqual(['l2', 'l4', 'l6'])
  })

  it('reorders roots, clamps the index, and keeps a tree that parses', () => {
    const tree = load(ROW)
    expect(moveLayer(tree, 'l8', -4).roots).toEqual(['l8', 'l1'])
    expect(moveLayer(tree, 'l1', 99).roots).toEqual(['l8', 'l1'])
    expect(() => parseLayerTree(moveLayer(tree, 'l4', 1))).not.toThrow()
    expect(() => moveLayer(tree, 'nope', 0)).toThrow('nope does not exist')
  })
})

describe('parentOf and siblingsOf', () => {
  it('finds the holder and the row a layer sits in', () => {
    const tree = load(ROW)
    expect(parentOf(tree, 'l1')).toBeNull()
    expect(parentOf(tree, 'l3')).toBe('l2')
    expect(siblingsOf(tree, 'l4')).toEqual(['l2', 'l4', 'l6'])
    expect(siblingsOf(tree, 'l8')).toEqual(['l1', 'l8'])
  })
})

describe('duplicateLayer', () => {
  it('copies a layer and its content right after it under new ids', () => {
    const tree = load(ROW)
    let next = 0
    const { tree: grown, copy } = duplicateLayer(tree, 'l2', () => `c${(next += 1)}`)
    expect(copy).toBe('c1')
    expect(childrenOf(grown, 'l1')).toEqual(['l2', 'c1', 'l4', 'l6'])
    expect(grown.layers.c1).toEqual({ id: 'c1', kind: 'element', tag: 'span', attrs: {}, children: ['c2'] })
    expect(grown.layers.c2).toEqual({ id: 'c2', kind: 'text', text: 'A' })
    // The original keeps its ids, so a quote that pointed at it still finds it.
    expect(grown.layers.l2).toBe(tree.layers.l2)
    expect(() => parseLayerTree(grown)).not.toThrow()
  })

  it('never hands out an id the tree already uses', () => {
    const tree = load(ROW)
    const ids = ['l3', 'l4', 'fresh', 'fresh2']
    const { copy, tree: grown } = duplicateLayer(tree, 'l2', () => ids.shift() ?? 'x')
    expect(copy).toBe('fresh')
    expect(childrenOf(grown, 'fresh')).toEqual(['fresh2'])
  })
})

describe('patchStyle and readStyle', () => {
  it('reads declarations by their stored names and patches a frame style', () => {
    expect([...readStyle('Padding: 4px; color: red; padding: 8px')]).toEqual([['color', 'red'], ['padding', '8px']])
    expect(patchStyle('background: white; padding: 4px', { padding: null, 'border-radius': '6px' })).toEqual({ style: 'background: white; border-radius: 6px', dropped: [] })
  })

  it('runs a typed value through the same allowlist as agent HTML', () => {
    const tree = load('<div style="padding: 4px">x</div>')
    // What a user could type into the fill field.
    const result = setLayerStyle(tree, 'l1', { 'background-color': 'url(https://example.com/x.png)' })
    expect(result.tree.layers.l1).toEqual({ id: 'l1', kind: 'element', tag: 'div', attrs: { style: 'padding: 4px' }, children: ['l2'] })
    expect(result.dropped).toEqual(['style background-color: the value loads something that is not an inline picture'])
    expect(patchStyle('', { opacity: '1; pointer-events: auto' }).style).toBe('')
    expect(patchStyle('', { transition: 'all 1s' })).toEqual({ style: '', dropped: ['style transition: not available in a frame'] })
    expect(patchStyle('', { color: 'var(--color-text)' }).style).toBe('color: var(--mc-color-text)')
  })
})

describe('sanitizeTree', () => {
  it('drops what a hand edited tree may not hold, whatever the client sent', () => {
    const sent = parseLayerTree({
      roots: ['a', 'b'],
      layers: {
        a: { id: 'a', kind: 'element', tag: 'div', attrs: { style: 'color: red; animation: spin 1s; background: url(https://x.test/a.png)', onclick: 'alert(1)', 'data-name': 'Card' }, children: ['t'] },
        t: { id: 't', kind: 'text', text: '<script>alert(1)</script>' },
        b: { id: 'b', kind: 'element', tag: 'img', attrs: { src: 'https://x.test/a.png', alt: 'logo' }, children: [] },
      },
    })
    const { tree, dropped } = sanitizeTree(sent)
    expect(tree.layers.a).toEqual({ id: 'a', kind: 'element', tag: 'div', attrs: { style: 'color: red', 'data-name': 'Card' }, children: ['t'] })
    // A text layer is drawn as text, never as markup, so it stays as written.
    expect(tree.layers.t).toEqual(sent.layers.t)
    expect(tree.layers.b).toEqual({ id: 'b', kind: 'element', tag: 'img', attrs: { alt: 'logo' }, children: [] })
    expect(dropped).toEqual(expect.arrayContaining(['<div> onclick: not available in a frame', '<img> src: the value is not allowed']))
  })

  it('changes nothing in a tree that came from the importer', () => {
    const tree = load('<div style="display: flex; gap: 8px; --accent: red; color: var(--accent)"><b>x</b></div>')
    expect(sanitizeTree(tree)).toEqual({ tree, dropped: [] })
  })
})

describe('layerTitle', () => {
  it('names a layer by its given name, its own words, or what it is', () => {
    const tree = load('<div data-name="Hero"><h2>Plans for the year ahead of us, long enough to be cut short here</h2><div><span>x</span></div><svg></svg><ul></ul></div>')
    expect(layerTitle(tree, 'l1')).toBe('Hero')
    expect(layerTitle(tree, 'l2')).toBe('Plans for the year ahead of us, long enough to …')
    expect(layerTitle(tree, 'l4')).toBe('Box')
    expect(layerTitle(tree, 'l6')).toBe('x')
    expect(layerTitle(tree, 'l7')).toBe('Drawing')
    expect(layerTitle(tree, 'l8')).toBe('List')
    expect(layerTitle(tree, 'missing')).toBe('')
  })
})
