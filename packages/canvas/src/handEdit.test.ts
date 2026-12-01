import { describe, expect, it } from 'vitest'
import { duplicateLayer, insertLayer, moveLayers, moveLayersInto, parentOf, patchStyle, readStyle, sanitizeTree, setLayerStyle, siblingsOf } from './edit'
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

describe('moveLayersInto', () => {
  it('moves a layer into another parent at an index that counts the others', () => {
    const tree = load(ROW)
    const moved = moveLayersInto(tree, ['l4'], 'l8', 0)
    expect(childrenOf(moved, 'l1')).toEqual(['l2', 'l6'])
    expect(childrenOf(moved, 'l8')).toEqual(['l4', 'l9'])
    expect(() => parseLayerTree(moved)).not.toThrow()
    expect(childrenOf(tree, 'l1')).toEqual(['l2', 'l4', 'l6'])
  })

  it('moves layers from several parents to the roots in the order the list shows them', () => {
    const tree = load(ROW)
    const moved = moveLayersInto(tree, ['l9', 'l2'], null, 1)
    expect(moved.roots).toEqual(['l1', 'l2', 'l9', 'l8'])
    expect(childrenOf(moved, 'l1')).toEqual(['l4', 'l6'])
    expect(childrenOf(moved, 'l8')).toEqual([])
    expect(() => parseLayerTree(moved)).not.toThrow()
  })

  it('reorders within the same parent and gives the same tree back when nothing moves', () => {
    const tree = load(ROW)
    expect(childrenOf(moveLayersInto(tree, ['l2'], 'l1', 2), 'l1')).toEqual(['l4', 'l6', 'l2'])
    expect(moveLayersInto(tree, ['l4'], 'l1', 1)).toBe(tree)
  })

  it('takes a layer together with one inside it as the outer one alone', () => {
    const moved = moveLayersInto(load(ROW), ['l4', 'l1'], 'l8', 0)
    expect(childrenOf(moved, 'l8')).toEqual(['l1', 'l9'])
    expect(childrenOf(moved, 'l1')).toEqual(['l2', 'l4', 'l6'])
    expect(() => parseLayerTree(moved)).not.toThrow()
  })

  it('refuses a layer inside itself or into a text layer', () => {
    const tree = load(ROW)
    expect(() => moveLayersInto(tree, ['l1'], 'l2', 0)).toThrow('inside itself')
    expect(() => moveLayersInto(tree, ['l1'], 'l1', 0)).toThrow('inside itself')
    expect(() => moveLayersInto(tree, ['l2'], 'l3', 0)).toThrow('text layer')
    expect(() => moveLayersInto(tree, ['nope'], null, 0)).toThrow('nope does not exist')
  })
})

describe('moveLayers', () => {
  it('reorders a layer among its siblings and leaves every id as it was', () => {
    const tree = load(ROW)
    expect(childrenOf(tree, 'l1')).toEqual(['l2', 'l4', 'l6'])
    const moved = moveLayers(tree, ['l2'], 2)
    expect(childrenOf(moved, 'l1')).toEqual(['l4', 'l6', 'l2'])
    expect(Object.keys(moved.layers).sort()).toEqual(Object.keys(tree.layers).sort())
    expect(childrenOf(moveLayers(tree, ['l6'], 0), 'l1')).toEqual(['l6', 'l2', 'l4'])
    expect(childrenOf(tree, 'l1')).toEqual(['l2', 'l4', 'l6'])
  })

  it('reorders roots, clamps the index, and keeps a tree that parses', () => {
    const tree = load(ROW)
    expect(moveLayers(tree, ['l8'], -4).roots).toEqual(['l8', 'l1'])
    expect(moveLayers(tree, ['l1'], 99).roots).toEqual(['l8', 'l1'])
    expect(() => parseLayerTree(moveLayers(tree, ['l4'], 1))).not.toThrow()
    expect(() => moveLayers(tree, ['nope'], 0)).toThrow('nope does not exist')
  })

  it('moves several siblings together, in the order they had, to where the first one lands', () => {
    const tree = load('<div><i>A</i><i>B</i><i>C</i><i>D</i></div><p>after</p>')
    expect(childrenOf(tree, 'l1')).toEqual(['l2', 'l4', 'l6', 'l8'])
    // Named last first, apart from each other: they land side by side as they stood.
    expect(childrenOf(moveLayers(tree, ['l8', 'l2'], 1), 'l1')).toEqual(['l4', 'l2', 'l8', 'l6'])
    expect(childrenOf(moveLayers(tree, ['l2', 'l4'], 2), 'l1')).toEqual(['l6', 'l8', 'l2', 'l4'])
    // A layer that is not beside the first one, or is gone, stays out of it.
    const mixed = moveLayers(tree, ['l6', 'l10', 'l3', 'gone'], 0)
    expect(childrenOf(mixed, 'l1')).toEqual(['l6', 'l2', 'l4', 'l8'])
    expect(mixed.roots).toEqual(tree.roots)
    expect(childrenOf(mixed, 'l2')).toEqual(childrenOf(tree, 'l2'))
  })

  it('moves words that stand between elements along with them', () => {
    const tree = load('<div style="display: flex"><span>A</span>Label<span>B</span></div>')
    expect(childrenOf(tree, 'l1')).toEqual(['l2', 'l4', 'l5'])
    expect(childrenOf(moveLayers(tree, ['l2', 'l4'], 1), 'l1')).toEqual(['l5', 'l2', 'l4'])
  })

  it('gives the same tree back when nothing changes place', () => {
    const tree = load(ROW)
    expect(moveLayers(tree, ['l2', 'l4'], 0)).toBe(tree)
    expect(moveLayers(tree, ['l4'], 1)).toBe(tree)
    expect(moveLayers(tree, [], 3)).toBe(tree)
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

describe('insertLayer', () => {
  const ids = () => {
    let next = 0
    return () => `n${(next += 1)}`
  }
  const BOX = { position: 'absolute', left: '10px', top: '20px', width: '100px', height: '50px', 'background-color': 'gainsboro' }

  it('adds a drawn box on top of the roots or inside the container it was drawn in', () => {
    const tree = load(ROW)
    const top = insertLayer(tree, null, { style: BOX, name: 'Rectangle' }, ids())
    expect(top.tree.roots).toEqual(['l1', 'l8', 'n1'])
    expect(top.tree.layers.n1).toEqual({
      id: 'n1', kind: 'element', tag: 'div', children: [],
      attrs: { 'data-name': 'Rectangle', style: 'position: absolute; left: 10px; top: 20px; width: 100px; height: 50px; background-color: gainsboro' },
    })
    expect(top).toMatchObject({ id: 'n1', text: null, dropped: [] })
    expect(layerTitle(top.tree, 'n1')).toBe('Rectangle')

    const inside = insertLayer(tree, 'l1', { style: BOX }, ids())
    expect(childrenOf(inside.tree, 'l1')).toEqual(['l2', 'l4', 'l6', 'n1'])
    expect(inside.tree.roots).toEqual(tree.roots)
    expect(parentOf(inside.tree, 'n1')).toBe('l1')
    expect(childrenOf(tree, 'l1')).toEqual(['l2', 'l4', 'l6'])
    expect(() => parseLayerTree(inside.tree)).not.toThrow()
  })

  it('gives a text box its own text layer', () => {
    const drawn = insertLayer(load(ROW), 'l1', { style: { 'font-size': '16px' }, text: 'Text' }, ids())
    expect(drawn).toMatchObject({ id: 'n1', text: 'n2' })
    expect(drawn.tree.layers.n1).toMatchObject({ children: ['n2'], attrs: { style: 'font-size: 16px' } })
    expect(drawn.tree.layers.n2).toEqual({ id: 'n2', kind: 'text', text: 'Text' })
  })

  it('keeps only what the allowlists keep and never reuses an id', () => {
    const drawn = insertLayer(load(ROW), null, { style: { ...BOX, transition: 'all 1s', 'background-image': 'url(https://x.test/a.png)' } }, (() => {
      const queue = ['l1', 'l2', 'fresh']
      return () => queue.shift() ?? 'spare'
    })())
    expect(drawn.id).toBe('fresh')
    expect(drawn.tree.layers.fresh).toMatchObject({ attrs: { style: 'position: absolute; left: 10px; top: 20px; width: 100px; height: 50px; background-color: gainsboro' } })
    expect(drawn.dropped).toHaveLength(2)
    expect(sanitizeTree(drawn.tree).tree).toEqual(drawn.tree)
  })

  it('refuses a text layer or a missing layer as the parent', () => {
    const tree = load(ROW)
    expect(() => insertLayer(tree, 'l3', { style: BOX })).toThrow('l3 is a text layer and holds no layers')
    expect(() => insertLayer(tree, 'nope', { style: BOX })).toThrow('nope does not exist')
  })
})
