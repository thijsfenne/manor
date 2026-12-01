import { describe, expect, it } from 'vitest'
import { importHtml, parseLayerTree, readStyle, sanitizeTree, setLayerStyle, type CanvasLayerTree } from '@manor/canvas'
import { dropPlace } from './LayerTree'
import { keepHidden, layerStates, ownHidden, ownLocked, toggleLayers } from './layerState'

/** Ids `l1`, `l2`, … in document order, words included: in CARD `l3` is the words of `l2`. */
function load(html: string) {
  let next = 0
  return importHtml(html, { newId: () => `l${(next += 1)}` }).tree
}

const styleOf = (tree: CanvasLayerTree, id: string) => {
  const layer = tree.layers[id]
  return layer?.kind === 'element' ? layer.attrs.style ?? '' : ''
}

/** What a save and a reload do to a tree: through JSON, the stored tree check and the allowlists. */
const reload = (tree: CanvasLayerTree) => sanitizeTree(parseLayerTree(JSON.parse(JSON.stringify(tree)))).tree

const CARD = '<div style="display: flex; gap: 8px"><span>A</span><div><p>deep</p></div></div><p>after</p>'

describe('hide and lock', () => {
  it('hides as display none, keeps the display it had, and gives it back when shown', () => {
    const tree = load(CARD)
    const hidden = toggleLayers(tree, ['l1'], 'hidden')
    expect(readStyle(styleOf(hidden, 'l1')).get('display')).toBe('none')
    expect(ownHidden(hidden, 'l1')).toBe(true)
    const shown = toggleLayers(hidden, ['l1'], 'hidden')
    expect(readStyle(styleOf(shown, 'l1')).get('display')).toBe('flex')
    expect(styleOf(shown, 'l1')).not.toContain('hidden-display')
    expect(ownHidden(shown, 'l1')).toBe(false)
  })

  it('locks with a custom property that draws nothing, and unlocks without a trace', () => {
    const tree = load(CARD)
    const locked = toggleLayers(tree, ['l2'], 'locked')
    expect(ownLocked(locked, 'l2')).toBe(true)
    expect(styleOf(toggleLayers(locked, ['l2'], 'locked'), 'l2')).toBe(styleOf(tree, 'l2'))
  })

  it('survives a save and a reload, through the same allowlists as an agent’s frame', () => {
    const tree = toggleLayers(toggleLayers(load(CARD), ['l1'], 'hidden'), ['l7'], 'locked')
    const again = reload(tree)
    expect(ownHidden(again, 'l1')).toBe(true)
    expect(ownLocked(again, 'l7')).toBe(true)
    expect(readStyle(styleOf(toggleLayers(again, ['l1'], 'hidden'), 'l1')).get('display')).toBe('flex')
  })

  it('hides or locks a whole selection when any part is not yet, and passes over words', () => {
    const tree = toggleLayers(load(CARD), ['l2'], 'hidden')
    const all = toggleLayers(tree, ['l2', 'l7', 'l3'], 'hidden')
    expect(ownHidden(all, 'l2') && ownHidden(all, 'l7')).toBe(true)
    const none = toggleLayers(all, ['l2', 'l7'], 'hidden')
    expect(ownHidden(none, 'l2') || ownHidden(none, 'l7')).toBe(false)
  })

  it('keeps a hidden layer hidden when a layout change sets its display, and shows it with that display later', () => {
    const tree = toggleLayers(load(CARD), ['l4'], 'hidden')
    const laid = setLayerStyle(tree, 'l4', keepHidden(tree, 'l4', { display: 'flex', gap: '4px' })).tree
    expect(ownHidden(laid, 'l4')).toBe(true)
    expect(readStyle(styleOf(toggleLayers(laid, ['l4'], 'hidden'), 'l4')).get('display')).toBe('flex')
    expect(keepHidden(tree, 'l1', { display: 'block' })).toEqual({ display: 'block' })
    const written = load('<div style="display: NONE !important"></div>')
    expect(keepHidden(written, 'l1', { display: 'flex' })).toEqual({ '--mc-hidden-display': 'flex' })
  })

  it('covers the layers inside a hidden or locked one', () => {
    const tree = toggleLayers(toggleLayers(load(CARD), ['l4'], 'hidden'), ['l1'], 'locked')
    const { hidden, locked } = layerStates(tree)
    expect([...hidden].sort()).toEqual(['l4', 'l5', 'l6'])
    expect(locked.has('l5') && locked.has('l2') && !locked.has('l7')).toBe(true)
  })
})

describe('where a row dropped in the layers list lands', () => {
  const tree = load(CARD)
  const none = new Set<string>()

  it('before or after a row among its siblings, counted without the dragged ones', () => {
    expect(dropPlace(tree, 'l4', 'before', false, none)).toEqual({ parent: 'l1', index: 1 })
    expect(dropPlace(tree, 'l4', 'after', false, new Set(['l2']))).toEqual({ parent: 'l1', index: 1 })
    expect(dropPlace(tree, 'l7', 'after', false, none)).toEqual({ parent: null, index: 2 })
  })

  it('inside a row as its last layer, and after an open row as its first', () => {
    expect(dropPlace(tree, 'l4', 'inside', false, none)).toEqual({ parent: 'l4', index: 1 })
    expect(dropPlace(tree, 'l1', 'after', true, none)).toEqual({ parent: 'l1', index: 0 })
    expect(dropPlace(tree, null, 'inside', false, new Set(['l7']))).toEqual({ parent: null, index: 1 })
  })

  it('nowhere a layer would not be drawn: a box into a picture, or a picture’s shape out of it', () => {
    const art = load('<div><svg><path d="M0 0"></path></svg></div><p>x</p>')
    expect(dropPlace(art, 'l3', 'before', false, new Set(['l4']))).toBeNull()
    expect(dropPlace(art, 'l2', 'after', true, new Set(['l4']))).toEqual({ parent: 'l1', index: 1 })
    expect(dropPlace(art, 'l4', 'before', false, new Set(['l3']))).toBeNull()
    expect(dropPlace(art, 'l2', 'before', false, new Set(['l4']))).toEqual({ parent: 'l1', index: 0 })
    // A picture together with one of its own shapes moves as the picture.
    expect(dropPlace(art, 'l4', 'before', false, new Set(['l2', 'l3']))).toEqual({ parent: null, index: 1 })
    const nested = load('<svg><svg></svg><path d="M0 0"></path></svg>')
    expect(dropPlace(nested, 'l3', 'after', false, new Set(['l2']))).toEqual({ parent: 'l1', index: 1 })
  })

  it('nowhere onto or into a dragged layer', () => {
    expect(dropPlace(tree, 'l1', 'before', false, new Set(['l1']))).toBeNull()
    expect(dropPlace(tree, 'l5', 'inside', false, new Set(['l4']))).toBeNull()
  })
})
