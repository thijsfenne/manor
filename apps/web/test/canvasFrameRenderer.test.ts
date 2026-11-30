// @vitest-environment jsdom
import { CANVAS_LIMITS, type CanvasLayer, type CanvasLayerTree } from '@manor/canvas'
import { describe, expect, it } from 'vitest'
import { createFrameRenderer } from '../src/canvas/frameRenderer'

const element = (id: string, tag: string, children: string[] = [], attrs: Record<string, string> = {}): CanvasLayer =>
  ({ id, kind: 'element', tag, attrs, children })
const text = (id: string, value: string): CanvasLayer => ({ id, kind: 'text', text: value })
const treeOf = (roots: string[], layers: CanvasLayer[]): CanvasLayerTree =>
  ({ roots, layers: Object.fromEntries(layers.map((layer) => [layer.id, layer])) })

function setup() {
  const host = document.createElement('div')
  const root = host.attachShadow({ mode: 'open' })
  const renderer = createFrameRenderer(root)
  const frameRoot = () => {
    const found = root.children[1]
    if (!(found instanceof HTMLDivElement)) throw new Error('no frame root')
    return found
  }
  return { root, renderer, frameRoot }
}

const list = (items: string[], title = 'Today') =>
  treeOf(['main'], [
    element('main', 'main', ['heading', 'items']),
    element('heading', 'h1', ['title']),
    text('title', title),
    element('items', 'ul', items),
    element('one', 'li', ['oneText']),
    text('oneText', 'One'),
    element('two', 'li', ['twoText']),
    text('twoText', 'Two'),
    element('three', 'li', ['threeText']),
    text('threeText', 'Three'),
  ])

const LIST_IDS = Object.keys(list([]).layers)

describe('canvas frame renderer', () => {
  it('draws a nested tree with its text and sanitized styles in the shadow root', () => {
    const { root, renderer, frameRoot } = setup()
    renderer.render({
      style: 'padding: 16px; pointer-events: none',
      tree: treeOf(['card'], [
        element('card', 'section', ['heading', 'action'], { style: 'color: var(--brand); cursor: pointer' }),
        element('heading', 'h1', ['title']),
        text('title', '<b>not markup</b>'),
        element('action', 'button', ['label']),
        text('label', 'Save'),
      ]),
    })

    expect(Array.from(root.children, (child) => child.localName)).toEqual(['style', 'div'])
    expect(root.querySelector('style')?.textContent).toContain('container-type: size')
    expect(root.querySelector('style')?.textContent).toContain('button { font: inherit; }')
    expect(frameRoot().getAttribute('style')).toBe('padding: 16px')
    expect(frameRoot().innerHTML).toBe(
      '<section style="color: var(--mc-brand)"><h1>&lt;b&gt;not markup&lt;/b&gt;</h1><button tabindex="-1">Save</button></section>',
    )
  })

  it('creates svg layers in the SVG namespace and keeps the viewBox', () => {
    const { renderer } = setup()
    renderer.render({
      style: '',
      tree: treeOf(['icon'], [
        element('icon', 'svg', ['line'], { viewBox: '0 0 24 24' }),
        element('line', 'path', [], { d: 'M4 12h16', stroke: 'currentColor' }),
      ]),
    })

    const icon = renderer.nodeOf('icon') as Element
    const line = renderer.nodeOf('line') as Element
    expect(icon.namespaceURI).toBe('http://www.w3.org/2000/svg')
    expect(line.namespaceURI).toBe('http://www.w3.org/2000/svg')
    expect(icon.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(line.getAttribute('d')).toBe('M4 12h16')
    expect(line.parentNode).toBe(icon)
  })

  it('draws svg shapes only inside svg, and no html inside svg', () => {
    const { renderer, frameRoot } = setup()
    renderer.render({
      style: '',
      tree: treeOf(['loose', 'icon'], [
        element('loose', 'path', [], { d: 'M0 0' }),
        element('icon', 'svg', ['box']),
        element('box', 'div', ['inside']),
        text('inside', 'hidden'),
      ]),
    })

    expect(frameRoot().innerHTML).toBe('<svg></svg>')
    for (const id of ['loose', 'box', 'inside']) expect(renderer.nodeOf(id)).toBeUndefined()
  })

  it('never lets a script, a handler or a link target from a stored layer reach the DOM', () => {
    const { root, renderer } = setup()
    renderer.render({
      style: '',
      tree: treeOf(['bad', 'link'], [
        element('bad', 'script', ['code']),
        text('code', 'alert(1)'),
        element('link', 'a', [], { onclick: 'alert(1)', href: 'https://example.com', ONLOAD: 'alert(1)' }),
      ]),
    })

    expect(root.querySelector('script')).toBeNull()
    expect(root.textContent).not.toContain('alert(1)')
    const names = Array.from(root.querySelectorAll('*')).flatMap((node) => node.getAttributeNames())
    expect(names.filter((name) => name.startsWith('on'))).toEqual([])
    expect(names).not.toContain('href')
    expect((renderer.nodeOf('link') as Element).getAttribute('tabindex')).toBe('-1')
    expect(renderer.nodeOf('bad')).toBeUndefined()
    expect(renderer.nodeOf('code')).toBeUndefined()
  })

  it('skips missing, repeated and looping child ids', () => {
    const { renderer, frameRoot } = setup()
    const tree = treeOf(['outer', 'outer', 'gone', 'constructor'], [
      element('outer', 'div', ['inner', 'outer', 'gone']),
      element('inner', 'div', ['inner', 'outer', 'leaf', 'leaf']),
      text('leaf', 'once'),
    ])

    renderer.render({ style: '', tree })
    renderer.render({ style: '', tree })

    expect(frameRoot().innerHTML).toBe('<div><div>once</div></div>')
  })

  it('stops at the depth limit', () => {
    const { renderer } = setup()
    const ids = Array.from({ length: CANVAS_LIMITS.depth + 5 }, (_, index) => `level${index + 1}`)
    renderer.render({
      style: '',
      tree: treeOf(['level1'], ids.map((id, index) => element(id, 'div', ids.slice(index + 1, index + 2)))),
    })

    expect(renderer.nodeOf(`level${CANVAS_LIMITS.depth}`)).toBeDefined()
    expect(renderer.nodeOf(`level${CANVAS_LIMITS.depth + 1}`)).toBeUndefined()
  })

  it('stops at the layer limit', () => {
    const { renderer, frameRoot } = setup()
    const ids = Array.from({ length: CANVAS_LIMITS.layers + 5 }, (_, index) => `t${index}`)
    renderer.render({ style: '', tree: treeOf(ids, ids.map((id) => text(id, 'x'))) })

    expect(frameRoot().childNodes).toHaveLength(CANVAS_LIMITS.layers)
  })

  it('keeps every node when only one text changes', () => {
    const { root, renderer } = setup()
    renderer.render({ style: '', tree: list(['one', 'two', 'three']) })
    const before = LIST_IDS.map((id) => renderer.nodeOf(id))
    const changes: MutationRecord[] = []
    const observer = new MutationObserver((records) => changes.push(...records))
    observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true })

    renderer.render({ style: '', tree: list(['one', 'two', 'three'], 'Tomorrow') })
    changes.push(...observer.takeRecords())
    observer.disconnect()

    LIST_IDS.forEach((id, index) => expect(renderer.nodeOf(id)).toBe(before[index]))
    expect((renderer.nodeOf('title') as Text).data).toBe('Tomorrow')
    expect(changes.map((change) => [change.type, change.target])).toEqual([['characterData', renderer.nodeOf('title')]])
  })

  it('writes only the attributes that changed or vanished', () => {
    const { root, renderer } = setup()
    const box = (attrs: Record<string, string>) => ({ style: '', tree: treeOf(['box'], [element('box', 'div', [], attrs)]) })
    renderer.render(box({ style: 'color: red', 'data-name': 'Box' }))
    const node = renderer.nodeOf('box') as Element
    const observer = new MutationObserver(() => {})
    observer.observe(root, { subtree: true, childList: true, attributes: true })

    renderer.render(box({ style: 'color: blue' }))

    expect(observer.takeRecords().map((change) => change.attributeName).sort()).toEqual(['data-name', 'style'])
    observer.disconnect()
    expect(renderer.nodeOf('box')).toBe(node)
    expect(node.getAttribute('style')).toBe('color: blue')
    expect(node.hasAttribute('data-name')).toBe(false)
  })

  it('replaces the node when a layer changes its tag, keeping the children', () => {
    const { renderer, frameRoot } = setup()
    const wrap = (tag: string) => ({ style: '', tree: treeOf(['box'], [element('box', tag, ['leaf']), text('leaf', 'kept')]) })
    renderer.render(wrap('div'))
    const [box, leaf] = [renderer.nodeOf('box'), renderer.nodeOf('leaf')]

    renderer.render(wrap('section'))

    expect(frameRoot().innerHTML).toBe('<section>kept</section>')
    expect(renderer.nodeOf('leaf')).toBe(leaf)
    expect(renderer.layerIdOf(box ?? null)).toBeNull()
  })

  it('moves layers that trade places as parent and child', () => {
    const { renderer, frameRoot } = setup()
    const nest = (outer: string, inner: string) =>
      ({ style: '', tree: treeOf([outer], [element(outer, 'div', [inner]), element(inner, 'span')]) })
    renderer.render(nest('a', 'b'))

    renderer.render({ style: '', tree: treeOf(['b'], [element('b', 'span', ['a']), element('a', 'div')]) })

    expect(frameRoot().innerHTML).toBe('<span><div></div></span>')
  })

  it('removes a layer that is gone from the DOM and from nodeOf', () => {
    const { renderer, frameRoot } = setup()
    renderer.render({ style: '', tree: list(['one', 'two', 'three']) })
    const two = renderer.nodeOf('two') as Element

    renderer.render({ style: '', tree: list(['one', 'three']) })

    expect(two.isConnected).toBe(false)
    expect(frameRoot().querySelectorAll('li')).toHaveLength(2)
    expect(renderer.nodeOf('two')).toBeUndefined()
    expect(renderer.nodeOf('twoText')).toBeUndefined()
    expect(renderer.layerIdOf(two)).toBeNull()
  })

  it('reorders children without making new nodes', () => {
    const { renderer } = setup()
    renderer.render({ style: '', tree: list(['one', 'two', 'three']) })
    const [one, two, three] = ['one', 'two', 'three'].map((id) => renderer.nodeOf(id))

    renderer.render({ style: '', tree: list(['three', 'one', 'two']) })

    const children = Array.from((renderer.nodeOf('items') as Element).childNodes)
    expect(children).toHaveLength(3)
    ;[three, one, two].forEach((node, index) => expect(children[index]).toBe(node))
  })

  it('maps a node back to its layer id', () => {
    const { renderer, frameRoot } = setup()
    renderer.render({ style: '', tree: list(['one']) })

    expect(renderer.layerIdOf(renderer.nodeOf('one') ?? null)).toBe('one')
    expect(renderer.layerIdOf(renderer.nodeOf('oneText') ?? null)).toBe('oneText')
    expect(renderer.layerIdOf(frameRoot())).toBeNull()
    expect(renderer.layerIdOf(null)).toBeNull()
  })
})
