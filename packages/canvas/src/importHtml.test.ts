import { describe, expect, it } from 'vitest'
import { importHtml } from './importHtml'
import { CANVAS_LIMITS, type CanvasLayerTree } from './model'

function counter() {
  let next = 0
  return () => `id${(next += 1)}`
}

const load = (html: string) => importHtml(html, { newId: counter() })

/** The forest as nested arrays: a string for a text layer, [tag, ...children] for an element. */
function outline(tree: CanvasLayerTree, ids = tree.roots): unknown[] {
  return ids.map((id) => {
    const layer = tree.layers[id]
    if (layer === undefined) throw new Error(`missing ${id}`)
    return layer.kind === 'text' ? layer.text : [layer.tag, ...outline(tree, layer.children)]
  })
}

describe('importHtml', () => {
  it('gives the same result with the same id source', () => {
    const html = '<div><p>one</p></div>'
    expect(load(html)).toEqual(load(html))
    expect(load(html).tree.roots).toEqual(['id1'])
  })

  it('keeps roots, child order and text', () => {
    const { tree, dropped } = load('<h1>Title</h1><ul><li>a</li><li><b>b</b> c</li></ul>')
    expect(outline(tree)).toEqual([['h1', 'Title'], ['ul', ['li', 'a'], ['li', ['b', 'b'], ' c']]])
    expect(dropped).toEqual([])
  })

  it('takes the frame style from the body', () => {
    const result = load('<body style="margin: 0; height: 100vh; cursor: pointer"><p>x</p></body>')
    expect(result.frameStyle).toBe('margin: 0; height: 100cqh')
    expect(result.dropped).toEqual(['style cursor: not available in a frame'])
  })

  it('imports the body of a full document and reports the style sheet', () => {
    const result = load('<!doctype html><html><head><style>p{}</style></head><body><!-- note --><p>x</p></body></html>')
    expect(outline(result.tree)).toEqual([['p', 'x']])
    expect(result.dropped).toEqual(['<style>: styles must be inline on each element'])
  })

  it('never keeps a script or an event handler', () => {
    const result = load('<script>one()</script><div onclick="two()">x<script>three()</script></div>')
    expect(JSON.stringify(result.tree)).not.toMatch(/script|onclick|one|two|three/)
    expect(result.dropped).toEqual(['<script>: not available in a frame', '<div> onclick: not available in a frame'])
  })

  it('turns an unknown tag into a div that keeps its children', () => {
    const result = load('<center data-name="hero"><my-widget>x</my-widget></center><path>y</path>')
    expect(outline(result.tree)).toEqual([['div', ['div', 'x']], ['div', 'y']])
    expect(result.tree.layers.id1).toMatchObject({ attrs: { 'data-name': 'hero' } })
    expect(result.dropped).toEqual(['<center>: kept its content as a div', '<my-widget>: kept its content as a div', '<path>: kept its content as a div'])
  })

  it('drops indentation but keeps other spaces', () => {
    const { tree } = load('<div>\n  <b>a</b> <i>b</i>\n</div>')
    expect(outline(tree)).toEqual([['div', ['b', 'a'], ' ', ['i', 'b']]])
  })

  it('keeps one space where a line break stands between two inline elements', () => {
    expect(outline(load('<p>\n  <b>Hello</b>\n  <i>world</i>\n</p>').tree)).toEqual([['p', ['b', 'Hello'], ' ', ['i', 'world']]])
    expect(outline(load('<b>Hello</b>\n<i>world</i>').tree)).toEqual([['b', 'Hello'], ' ', ['i', 'world']])
  })

  it('drops a line break a browser would not draw as a space', () => {
    expect(outline(load('<div>\n<div>a</div>\n<b>b</b>\n</div>').tree)).toEqual([['div', ['div', 'a'], ['b', 'b']]])
    for (const display of ['flex', 'inline-flex', 'grid']) {
      expect(outline(load(`<div style="gap: 8px; display: ${display}"><b>a</b>\n<i>b</i></div>`).tree)).toEqual([['div', ['b', 'a'], ['i', 'b']]])
    }
    expect(outline(load('<body style="display: flex"><b>a</b>\n<i>b</i></body>').tree)).toEqual([['b', 'a'], ['i', 'b']])
  })

  it('keeps all text inside pre', () => {
    const { tree } = load('<pre><b>a</b>\n  <b>b</b></pre>')
    expect(outline(tree)).toEqual([['pre', ['b', 'a'], '\n  ', ['b', 'b']]])
  })

  it('keeps allowed svg and drops the rest of it', () => {
    const result = load('<svg xmlns:xlink="x" viewbox="0 0 8 8">label<path d="M0 0"/><foreignObject><p>in</p></foreignObject><a><path/></a></svg>')
    expect(outline(result.tree)).toEqual([['svg', ['path']]])
    expect(result.tree.layers.id1).toMatchObject({ attrs: { viewBox: '0 0 8 8' } })
    expect(result.dropped).toEqual(['<foreignObject>: not available in a frame', '<a>: not available in a frame'])
  })

  it('reports a reason once and at most 100 of them', () => {
    expect(load('<video></video><video></video>').dropped).toEqual(['<video>: not available in a frame'])
    const many = Array.from({ length: 150 }, (_, index) => `<x-${index}></x-${index}>`).join('')
    expect(load(many).dropped).toHaveLength(100)
  })

  it('makes unique default ids', () => {
    const ids = Object.keys(importHtml('<br>'.repeat(2000)).tree.layers)
    expect(new Set(ids).size).toBe(2000)
    expect(ids.every((id) => /^[a-z][a-z0-9]{9}$/.test(id))).toBe(true)
  })

  it('never repeats an id', () => {
    const ids = ['a', 'a', 'b']
    expect(importHtml('<p>x</p>', { newId: () => ids.shift() ?? 'c' }).tree.roots).toEqual(['a'])
    expect(() => importHtml('<p>x</p>', { newId: () => 'same' })).toThrow('already in use')
  })

  it('throws over each limit and accepts a document at it', () => {
    const { sourceBytes, layers, depth, textChars } = CANVAS_LIMITS
    expect(() => load(' '.repeat(sourceBytes + 1))).toThrow('longer than')
    expect(() => load('<br>'.repeat(layers))).not.toThrow()
    expect(() => load('<br>'.repeat(layers + 1))).toThrow('layers')
    expect(() => load('<div>'.repeat(depth))).not.toThrow()
    expect(() => load('<div>'.repeat(depth + 1))).toThrow('nested deeper')
    expect(() => load('<div>'.repeat(50_000))).toThrow()
    expect(() => load('a'.repeat(textChars))).not.toThrow()
    expect(() => load('a'.repeat(textChars + 1))).toThrow('A text')
  })

  it('stops a document that the parser would multiply', () => {
    const open = Array.from({ length: 2000 }, (_, index) => `<b a=${index}>`).join('')
    expect(() => load(`<p>${open}</p>${'<p>x</p>'.repeat(2000)}`)).toThrow('expands to more than')
  })

  it('stops a document whose attributes the parser would multiply', () => {
    const picture = `url(data:image/png;base64,${'A'.repeat(200_000)})`
    expect(() => load(`<img style="background: ${picture}">`)).not.toThrow()
    expect(() => load(`<p><b style="background: ${picture}">a</p>${'<p>x</p>'.repeat(999)}`)).toThrow('attributes')
    const names = Array.from({ length: 2000 }, (_, index) => `a${index}`).join(' ')
    expect(() => load(`<p><b ${names}>a</p>${'<p>x</p>'.repeat(999)}`)).toThrow('attributes')
  })
})
