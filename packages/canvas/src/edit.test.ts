import { describe, expect, it } from 'vitest'
import { removeLayer, setLayerStyle, setLayerText } from './edit'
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
