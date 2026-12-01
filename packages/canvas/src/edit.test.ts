import { describe, expect, it } from 'vitest'
import { groupLayers, removeLayer, renameLayer, setLayerStyle, setLayerText, ungroupLayer } from './edit'
import { importHtml } from './importHtml'
import { CANVAS_LIMITS, type CanvasLayerTree } from './model'

/** A `div` with id `a` that holds the text layer `b`. */
function frame(style = 'color: red; margin: 0') {
  let next = 0
  return importHtml(`<div data-name="card" style='${style}'>hello</div>`, { newId: () => 'ab'.charAt(next++) }).tree
}

function attrsOf(tree: CanvasLayerTree) {
  const layer = tree.layers.a
  return layer?.kind === 'element' ? layer.attrs : undefined
}

describe('setLayerText', () => {
  it('sets the text without changing the input', () => {
    const tree = frame()
    const before = structuredClone(tree)
    expect(setLayerText(tree, 'b', 'bye').layers.b).toEqual({ id: 'b', kind: 'text', text: 'bye' })
    expect(tree).toEqual(before)
  })

  it('throws for a missing layer, an element and a text that is too long', () => {
    const tree = frame()
    expect(() => setLayerText(tree, 'zz', 'x')).toThrow('zz does not exist')
    expect(() => setLayerText(tree, 'constructor', 'x')).toThrow('constructor does not exist')
    expect(() => setLayerText(tree, 'a', 'x')).toThrow('a is not a text layer')
    expect(() => setLayerText(tree, 'b', 'x'.repeat(CANVAS_LIMITS.textChars + 1))).toThrow('layer b')
  })
})

describe('setLayerStyle', () => {
  it('puts the properties it sets last, without changing the input', () => {
    const tree = frame()
    const before = structuredClone(tree)
    const result = setLayerStyle(tree, 'a', { padding: '2px', Color: 'blue' })
    expect(attrsOf(result.tree)).toEqual({ 'data-name': 'card', style: 'margin: 0; padding: 2px; color: blue' })
    expect(result.dropped).toEqual([])
    expect(tree).toEqual(before)
  })

  it('removes with null, and removes an empty style attribute', () => {
    const tree = frame()
    expect(attrsOf(setLayerStyle(tree, 'a', { color: null }).tree)?.style).toBe('margin: 0')
    expect(attrsOf(setLayerStyle(tree, 'a', { color: null, margin: null }).tree)).toEqual({ 'data-name': 'card' })
  })

  it('reports an unsafe value and does not store it', () => {
    const result = setLayerStyle(frame(), 'a', { color: 'url(https://example.test/a.png)' })
    expect(attrsOf(result.tree)?.style).toBe('margin: 0')
    expect(result.dropped).toEqual(['style color: the value loads something that is not an inline picture'])
  })

  it.each(['blue; position: fixed', '"', 'calc(1px'])('does not let the value %s reach other declarations', (value) => {
    const result = setLayerStyle(frame(), 'a', { color: value })
    expect(attrsOf(result.tree)?.style).toBe('margin: 0')
    expect(result.dropped).toEqual(['style color: the value is not one complete value'])
  })

  it('does not take a declaration from a property name', () => {
    const result = setLayerStyle(frame(), 'a', { 'top: 0; left': '1px' })
    expect(attrsOf(result.tree)?.style).toBe('color: red; margin: 0')
    expect(result.dropped).toHaveLength(1)
  })

  it('does not split on a semicolon inside a data URL or a quoted string', () => {
    const style = 'background: url("data:image/png;base64,iVBORw0KGgo="); font-family: "a;b"; color: red'
    const result = setLayerStyle(frame(style), 'a', { color: 'blue' })
    expect(attrsOf(result.tree)?.style).toBe(style.replace('color: red', 'color: blue'))
    expect(result.dropped).toEqual([])
  })

  it('matches a custom property by the name it is stored under', () => {
    const tree = frame('--x: 1px; width: var(--x)')
    expect(attrsOf(setLayerStyle(tree, 'a', { '--x': '2px' }).tree)?.style).toBe('width: var(--mc-x); --mc-x: 2px')
    expect(attrsOf(setLayerStyle(tree, 'a', { '--x': null }).tree)?.style).toBe('width: var(--mc-x)')
  })

  it('keeps the last of a repeated property after the shorthand between them', () => {
    const tree = frame('margin-left: 1px; margin: 0; margin-left: 2px')
    expect(attrsOf(setLayerStyle(tree, 'a', { color: 'blue' }).tree)?.style).toBe('margin: 0; margin-left: 2px; color: blue')
  })

  it('puts a property that is set after a shorthand that would override it', () => {
    const tree = frame('padding-top: 4px; padding: 10px')
    expect(attrsOf(setLayerStyle(tree, 'a', { 'padding-top': '8px' }).tree)?.style).toBe('padding: 10px; padding-top: 8px')
  })

  it('throws for a missing layer and for a text layer', () => {
    expect(() => setLayerStyle(frame(), 'zz', {})).toThrow('zz does not exist')
    expect(() => setLayerStyle(frame(), 'b', {})).toThrow('b is a text layer')
  })
})

describe('renameLayer', () => {
  it('sets the name, keeps the style, and takes an empty name away', () => {
    const tree = frame('color: red')
    expect(attrsOf(renameLayer(tree, 'a', '  Price card '))).toEqual({ 'data-name': 'Price card', style: 'color: red' })
    expect(attrsOf(renameLayer(tree, 'a', ' '))).toEqual({ style: 'color: red' })
  })
  it('refuses a text layer', () => {
    expect(() => renameLayer(frame(), 'b', 'x')).toThrow(/text layer/)
  })
})

describe('removeLayer', () => {
  /** `a` is a root `div` holding `b` (a `p` with text `c`) and the text `d`; `e` is a second root. */
  function nested() {
    let next = 0
    return importHtml('<div><p>one</p>two</div><span></span>', { newId: () => 'abcde'.charAt(next++) }).tree
  }

  it('removes a layer with its descendants and takes it out of its parent', () => {
    const tree = nested()
    const before = structuredClone(tree)
    const result = removeLayer(tree, 'b')
    expect(Object.keys(result.layers)).toEqual(['a', 'd', 'e'])
    expect(result.layers.a).toMatchObject({ children: ['d'] })
    expect(tree).toEqual(before)
  })

  it('takes a root out of the roots', () => {
    const result = removeLayer(nested(), 'a')
    expect(result.roots).toEqual(['e'])
    expect(Object.keys(result.layers)).toEqual(['e'])
  })

  it('throws for a missing layer', () => {
    expect(() => removeLayer(nested(), 'zz')).toThrow('Layer zz does not exist.')
  })
})

describe('grouping and ungrouping', () => {
  /** `a` is a root `div` holding the boxes `b`, `c` and `d`; `e` is a second root with the text `f`. */
  function boxes() {
    let next = 0
    const at = (left: number, top: number) => `<div style="position: absolute; left: ${left}px; top: ${top}px"></div>`
    return importHtml(`<div>${at(10, 20)}${at(100, 5)}${at(50, 80)}</div><p>text</p>`, { newId: () => 'abcdef'.charAt(next++) }).tree
  }

  const measured = { b: { left: 10, top: 20, width: 30, height: 30 }, d: { left: 50, top: 80, width: 40, height: 10 } }

  function styleOf(tree: CanvasLayerTree, id: string) {
    const layer = tree.layers[id]
    return layer?.kind === 'element' ? layer.attrs.style : undefined
  }

  it('puts absolute siblings in a box around them, in their order and at the first one\'s place', () => {
    const tree = boxes()
    const before = structuredClone(tree)
    const result = groupLayers(tree, ['d', 'b'], { boxes: measured, newId: () => 'g' })
    expect(result.tree.layers.a).toMatchObject({ children: ['g', 'c'] })
    expect(result.tree.layers.g).toEqual({
      id: 'g', kind: 'element', tag: 'div', children: ['b', 'd'],
      attrs: { 'data-name': 'Group', style: 'position: absolute; left: 10px; top: 20px; width: 80px; height: 70px' },
    })
    expect(styleOf(result.tree, 'b')).toBe('position: absolute; left: 0px; top: 0px')
    expect(styleOf(result.tree, 'd')).toBe('position: absolute; left: 40px; top: 60px')
    expect(result).toMatchObject({ id: 'g', dropped: [] })
    expect(tree).toEqual(before)
  })

  it('gives the group no position without a box for every layer, and groups roots', () => {
    const tree = boxes()
    const result = groupLayers(tree, ['b', 'c'], { boxes: measured, name: 'Row', style: { display: 'flex' }, newId: () => 'g' })
    expect(result.tree.layers.g).toMatchObject({ attrs: { 'data-name': 'Row', style: 'display: flex' } })
    expect(styleOf(result.tree, 'b')).toBe(styleOf(tree, 'b'))
    expect(groupLayers(tree, ['e', 'a'], { newId: () => 'g' }).tree.roots).toEqual(['g'])
  })

  it('reports a style it does not keep', () => {
    const result = groupLayers(boxes(), ['b'], { style: { cursor: 'pointer', gap: '4px' }, newId: () => 'g' })
    expect(styleOf(result.tree, 'g')).toBe('gap: 4px')
    expect(result.dropped).toEqual(['style cursor: not available in a frame'])
  })

  it('refuses no layers, a missing layer and layers that are not side by side', () => {
    expect(() => groupLayers(boxes(), [])).toThrow('no layers')
    expect(() => groupLayers(boxes(), ['b', 'zz'])).toThrow('zz does not exist')
    expect(() => groupLayers(boxes(), ['b', 'e'])).toThrow('Only layers side by side can be grouped.')
  })

  it('keeps a frame within its depth and number of layers', () => {
    const deep = importHtml(`${'<div>'.repeat(CANVAS_LIMITS.depth)}${'</div>'.repeat(CANVAS_LIMITS.depth)}`).tree
    expect(() => groupLayers(deep, [deep.roots[0]!])).toThrow('levels deep')
    const full = importHtml('<br>'.repeat(CANVAS_LIMITS.layers)).tree
    expect(() => groupLayers(full, [full.roots[0]!])).toThrow('at most')
  })

  it('puts the layers back where the group stood, moved by its place', () => {
    const grouped = groupLayers(boxes(), ['b', 'c'], { boxes: { ...measured, c: { left: 100, top: 5, width: 10, height: 10 } }, newId: () => 'g' })
    const result = ungroupLayer(grouped.tree, 'g', { left: 10, top: 5 })
    expect(result.children).toEqual(['b', 'c'])
    expect(result.tree).toEqual(boxes())
    expect(result.tree.layers.a).toMatchObject({ children: ['b', 'c', 'd'] })
    expect(Object.hasOwn(result.tree.layers, 'g')).toBe(false)
  })

  it('counts a missing inset as 0, keeps one written another way and leaves layers in flow alone', () => {
    let next = 0
    const tree = importHtml('<div><i style="position: absolute; top: 50%"></i><b style="left: 3px"></b></div>', { newId: () => 'abc'.charAt(next++) }).tree
    const result = ungroupLayer(tree, 'a', { left: 7, top: -2 })
    expect(result.tree.roots).toEqual(['b', 'c'])
    expect(styleOf(result.tree, 'b')).toBe('position: absolute; left: 7px; top: calc(50% + -2px)')
    expect(styleOf(result.tree, 'c')).toBe('left: 3px')
  })

  it('refuses a missing layer, a text, and an element that holds words or nothing', () => {
    expect(() => ungroupLayer(boxes(), 'zz')).toThrow('zz does not exist')
    for (const id of ['f', 'e', 'b']) expect(() => ungroupLayer(boxes(), id)).toThrow('Only a layer that holds other layers can be ungrouped.')
  })
})
