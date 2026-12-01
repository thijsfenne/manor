import { importHtml, insertLayer, parentOf, readStyle } from '@manor/canvas'
import { describe, expect, it } from 'vitest'
import {
  alignmentCell, alignmentPatch, arrangement, commit, drawParent, drawnBox, drawnLayer, dropTarget, frameSide, frameTitle, outermost, pinnedSize, pointInParent,
  newFrame, rangeSelection, readColor, readSizeMode, redo, sizePatch, startHistory, toggleSelection, typedHex, undo, withFrame, type ParentCandidate, type ParentLayout,
} from './editorModel'

const draft = (text: string) => ({ title: 'Home', width: 1280, height: 800, style: '', tree: importHtml(`<p>${text}</p>`).tree })
const design = (text: string) => ({ frames: [{ ...draft(text), id: 'home', x: 0, y: 0 }] })

describe('the editor history', () => {
  it('steps back and forth, and a new change drops what was undone', () => {
    const [a, b, c] = [design('a'), design('b'), design('c')]
    let history = commit(commit(startHistory(a), b), c)
    history = undo(undo(history))
    expect(history.present).toBe(a)
    history = redo(history)
    expect(history.present).toBe(b)
    history = commit(history, design('d'))
    expect(history.future).toEqual([])
    expect(undo(history).present).toBe(b)
    expect(undo(startHistory(a)).present).toBe(a)
  })

  it('takes the same frames again as no step', () => {
    const a = design('a')
    const history = startHistory(a)
    expect(commit(history, { ...a })).toBe(history)
  })

  it('takes a new canvas colour on the same frames as a step, and keeps it through a frame change', () => {
    const a = design('a')
    const coloured = commit(startHistory(a), { ...a, background: '#123456' })
    expect(coloured.present.background).toBe('#123456')
    expect(undo(coloured).present).toBe(a)
    expect(withFrame(coloured.present, 'home', draft('b')).background).toBe('#123456')
  })

  it('puts one frame in, and keeps the design when none of the five fields changed', () => {
    const a = { frames: [...design('a').frames, { ...draft('b'), id: 'other', x: 1360, y: 0 }] }
    const [home] = a.frames
    expect(withFrame(a, 'home', { ...draft('x'), tree: home!.tree })).toBe(a)
    expect(withFrame(a, 'gone', draft('x'))).toBe(a)
    for (const change of [{ title: 'Away' }, { width: 640 }, { height: 480 }, { style: 'background-color: red' }, { tree: draft('b').tree }]) {
      const next = withFrame(a, 'home', { ...home!, ...change })
      expect(next.frames[0], JSON.stringify(Object.keys(change))).toMatchObject({ ...change, id: 'home', x: 0, y: 0 })
      expect(next.frames[1]).toBe(a.frames[1])
    }
  })

  it('names a drawn frame after the next free number', () => {
    const a = { frames: [{ ...draft('a'), id: 'one', x: 0, y: 0, title: 'Frame 2' }] }
    const added = newFrame(a, { x: 1400, y: 0, width: 320, height: 200 })
    expect(added).toMatchObject({ title: 'Frame 3', x: 1400, width: 320, tree: { roots: [], layers: {} } })
    expect(added.id).toMatch(/^[a-z][a-z0-9]{9}$/)
  })
})

describe('the frame name and size', () => {
  it('trims a name, keeps the previous one for an empty name, and cuts a long one', () => {
    expect(frameTitle('  Landing  ', 'Home')).toBe('Landing')
    expect(frameTitle('   ', 'Home')).toBe('Home')
    expect(frameTitle('x'.repeat(200), 'Home')).toHaveLength(80)
  })

  it('keeps a side whole and within what a frame may measure', () => {
    expect(frameSide(640.4)).toBe(640)
    expect(frameSide(0)).toBe(1)
    expect(frameSide(90_000)).toBe(8000)
  })
})

describe('selection in the layer tree', () => {
  const rows = ['a', 'b', 'c', 'd', 'e']

  it('selects the visible rows from the anchor to the pressed one, the pressed one last', () => {
    expect(rangeSelection(rows, 'b', 'd')).toEqual(['b', 'c', 'd'])
    expect(rangeSelection(rows, 'd', 'b')).toEqual(['d', 'c', 'b'])
    expect(rangeSelection(rows, 'c', 'c')).toEqual(['c'])
    expect(rangeSelection(rows, null, 'c')).toEqual(['c'])
    // An anchor whose row is folded away or gone starts again at the pressed row.
    expect(rangeSelection(rows, 'hidden', 'c')).toEqual(['c'])
  })

  it('toggles one row in or out', () => {
    expect(toggleSelection(['a', 'b'], 'c')).toEqual(['a', 'b', 'c'])
    expect(toggleSelection(['a', 'b', 'c'], 'b')).toEqual(['a', 'c'])
  })

  it('moves a layer once when its holder is selected too', () => {
    const parents: Record<string, string | null> = { a: null, b: 'a', c: 'b', d: null }
    expect(outermost(['c', 'a', 'd'], (id) => parents[id] ?? null)).toEqual(['a', 'd'])
  })
})

describe('drawing a layer', () => {
  it('takes the box from two points in any direction', () => {
    expect(drawnBox('rectangle', { x: 10, y: 20 }, { x: 110, y: 70 }, 1)).toEqual({ left: 10, top: 20, width: 100, height: 50 })
    expect(drawnBox('rectangle', { x: 110, y: 70 }, { x: 10.4, y: 19.6 }, 1)).toEqual({ left: 10, top: 20, width: 100, height: 50 })
    expect(drawnBox('text', { x: 0, y: 0 }, { x: 200, y: 40 }, 1)).toEqual({ left: 0, top: 0, width: 200, height: null })
  })

  it('places the default size on a press that barely moved on screen', () => {
    expect(drawnBox('frame', { x: 40, y: 30 }, { x: 41, y: 31 }, 1)).toEqual({ left: 40, top: 30, width: 320, height: 200 })
    expect(drawnBox('ellipse', { x: 5, y: 5 }, { x: 5, y: 5 }, 1)).toEqual({ left: 5, top: 5, width: 120, height: 120 })
    expect(drawnBox('text', { x: 5, y: 5 }, { x: 6, y: 5 }, 1)).toEqual({ left: 5, top: 5, width: null, height: null })
    // Ten frame pixels at a tenth of the size is one screen pixel: still a press.
    expect(drawnBox('rectangle', { x: 0, y: 0 }, { x: 10, y: 0 }, 0.1).width).toBe(120)
  })

  it('places a point inside its parent through the zoom and the parent border', () => {
    expect(pointInParent({ x: 300, y: 250 }, { left: 100, top: 50, clientLeft: 2, clientTop: 4 }, 2)).toEqual({ x: 98, y: 96 })
  })

  it('writes the style each tool draws', () => {
    expect(drawnLayer('ellipse', { left: 1, top: 2, width: 3, height: 4 })).toEqual({
      name: 'Ellipse',
      style: { position: 'absolute', left: '1px', top: '2px', width: '3px', height: '4px', 'background-color': 'gainsboro', 'border-radius': '50%' },
    })
    // Without a name, so the layers list shows what is typed.
    const text = drawnLayer('text', { left: 0, top: 0, width: null, height: null })
    expect(text).toMatchObject({ text: 'Text', style: { 'white-space': 'nowrap', 'font-size': '16px' } })
    expect(text).not.toHaveProperty('name')
    expect(drawnLayer('text', { left: 0, top: 0, width: 90, height: null }).style).not.toHaveProperty('white-space')
  })

  const candidate = (id: string, traits: Partial<ParentCandidate> = {}): ParentCandidate => ({ id, holder: true, clips: false, layout: false, elementChild: false, onlyText: false, ...traits })

  it('goes into the innermost container under the press, else into the frame', () => {
    expect(drawParent([candidate('box'), candidate('card', { clips: true }), candidate('page', { elementChild: true })])).toBe('card')
    expect(drawParent([candidate('label', { onlyText: true, layout: true }), candidate('row', { layout: true })])).toBe('row')
    expect(drawParent([candidate('picture', { holder: false, elementChild: true })])).toBeNull()
    expect(drawParent([candidate('box')])).toBeNull()
    expect(drawParent([])).toBeNull()
  })

  it('lands in the chosen parent as its last child, with the drawn style', () => {
    const { tree } = importHtml('<section style="display: flex"><p>Hello</p></section>')
    const [section] = tree.roots
    const paragraph = section === undefined ? undefined : tree.layers[section]
    const label = paragraph?.kind === 'element' ? paragraph.children[0] : undefined
    if (section === undefined || label === undefined) throw new Error('fixture')
    const parent = drawParent([candidate(label, { onlyText: true }), candidate(section, { layout: true, elementChild: true })])
    const drawn = insertLayer(tree, parent, drawnLayer('rectangle', drawnBox('rectangle', { x: 10, y: 10 }, { x: 10, y: 10 }, 1)))
    expect(parentOf(drawn.tree, drawn.id)).toBe(section)
    const layer = drawn.tree.layers[drawn.id]
    expect(layer?.kind === 'element' && readStyle(layer.attrs.style ?? '').get('width')).toBe('120px')
    expect(layer?.kind === 'element' && layer.attrs['data-name']).toBe('Rectangle')
    expect(drawn.dropped).toEqual([])
  })
})

const ROW: ParentLayout = { flex: true, direction: 'row', alignItems: 'normal' }
const COLUMN_START: ParentLayout = { flex: true, direction: 'column', alignItems: 'flex-start' }
const BLOCK: ParentLayout = { flex: false, direction: 'column', alignItems: 'normal' }

describe('size modes', () => {
  it('reads Fixed, Fit and Fill from a layer style and its parent', () => {
    expect(readSizeMode('width: 680px', 'width', BLOCK, true)).toBe('fixed')
    expect(readSizeMode('', 'width', BLOCK, true)).toBe('fill')
    expect(readSizeMode('', 'width', BLOCK, false)).toBe('fit')
    expect(readSizeMode('', 'height', BLOCK, true)).toBe('fit')
    expect(readSizeMode('width: fit-content', 'width', BLOCK, true)).toBe('fit')
    expect(readSizeMode('flex: 1 1 0px', 'width', ROW, false)).toBe('fill')
    // A row stretches its children's height unless told otherwise.
    expect(readSizeMode('', 'height', ROW, false)).toBe('fill')
    expect(readSizeMode('', 'width', COLUMN_START, true)).toBe('fit')
    expect(readSizeMode('align-self: stretch', 'width', COLUMN_START, true)).toBe('fill')
    expect(readSizeMode('width: 100%', 'width', BLOCK, false)).toBe('fill')
  })

  it('writes each mode so it reads back the same', () => {
    const cases: [ParentLayout, 'width' | 'height'][] = [[ROW, 'width'], [ROW, 'height'], [COLUMN_START, 'width'], [BLOCK, 'width'], [BLOCK, 'height']]
    for (const [parent, axis] of cases) {
      for (const mode of ['fixed', 'fit', 'fill'] as const) {
        const style = Object.entries(sizePatch(mode, axis, parent, 120)).flatMap(([name, value]) => (value === null ? [] : [`${name}: ${value}`])).join('; ')
        expect(readSizeMode(style, axis, parent, true), `${mode} ${axis} in ${JSON.stringify(parent)}`).toBe(mode)
      }
    }
  })

  it('stops a Fixed layer shrinking on the main axis, and clears Fill when it leaves', () => {
    expect(sizePatch('fixed', 'width', ROW, 99.6)).toEqual({ flex: null, 'flex-grow': null, 'flex-basis': null, 'flex-shrink': '0', width: '100px' })
    expect(sizePatch('fill', 'width', ROW, 0)).toEqual({ 'flex-grow': null, 'flex-basis': null, 'flex-shrink': null, width: null, flex: '1 1 0px' })
    expect(sizePatch('fit', 'height', ROW, 0)).toEqual({ 'align-self': null, height: 'fit-content' })
  })
})

describe('the alignment grid', () => {
  it('lights the cell where the content sits, with the axes swapped in a column', () => {
    expect(alignmentCell('row', 'flex-end', 'center')).toEqual({ column: 2, row: 1 })
    expect(alignmentCell('column', 'flex-end', 'center')).toEqual({ column: 1, row: 2 })
    expect(alignmentCell('row', 'normal', 'stretch')).toEqual({ column: 0, row: 0 })
    expect(alignmentCell('row', 'space-between', 'center')).toBeNull()
  })

  it('writes the alignment for a cell, which reads back as that cell', () => {
    for (const direction of ['row', 'column'] as const) {
      const patch = alignmentPatch(direction, 2, 0)
      expect(alignmentCell(direction, patch['justify-content'], patch['align-items'])).toEqual({ column: 2, row: 0 })
    }
  })
})

describe('dropTarget', () => {
  const box = (left: number, top: number, inFlow = true) => ({ rect: { left, top, width: 100, height: 40 }, inFlow })

  it('lands before the first sibling past the pointer along the direction', () => {
    const column = [box(0, 0), box(0, 50), box(0, 100)]
    expect(dropTarget(column, { x: 10, y: 60 }, 'column')).toEqual({ index: 1, line: { x: 0, y: 50, length: 100, vertical: false } })
    expect(dropTarget(column, { x: 10, y: 500 }, 'column')).toEqual({ index: 3, line: { x: 0, y: 140, length: 100, vertical: false } })
    const row = [box(0, 0), box(110, 0)]
    expect(dropTarget(row, { x: 20, y: 0 }, 'row')).toMatchObject({ index: 0, line: { x: 0, vertical: true } })
  })

  it('counts a reversed flex in stored order while judging the drop as drawn', () => {
    // Stored first, second, third; drawn third, second, first from the left.
    const reversed = [box(220, 0), box(110, 0), box(0, 0)]
    expect(dropTarget(reversed, { x: 20, y: 0 }, 'row', true).index).toBe(3)
    expect(dropTarget(reversed, { x: 200, y: 0 }, 'row', true).index).toBe(1)
    expect(dropTarget(reversed, { x: 900, y: 0 }, 'row', true).index).toBe(0)
  })

  it('passes over a sibling that is out of the flow', () => {
    expect(dropTarget([box(0, 0), box(0, 900, false)], { x: 0, y: 500 }, 'column').index).toBe(1)
    expect(dropTarget([], { x: 0, y: 0 }, 'column')).toEqual({ index: 0, line: null })
  })
})

describe('colours', () => {
  it('reads computed colours and typed hex', () => {
    expect(readColor('rgb(16, 185, 129)')).toEqual({ hex: '#10b981', alpha: 1 })
    expect(readColor('rgba(0, 0, 0, 0)')).toEqual({ hex: '#000000', alpha: 0 })
    expect(readColor('rgb(255 255 255 / 8%)')).toEqual({ hex: '#ffffff', alpha: 0.08 })
    expect(readColor('color(srgb 1 0.5 0)')).toEqual({ hex: '#ff8000', alpha: 1 })
    expect(readColor('oklch(0.7 0.1 200)')).toBeNull()
    expect(typedHex('4A9EFF')).toBe('#4a9eff')
    expect(typedHex('#fff')).toBe('#ffffff')
    expect(typedHex('red')).toBeNull()
  })
})

describe('pinnedSize', () => {
  const metrics = { width: 220, height: 90, extraX: 20, extraY: 10 }
  it('writes down the size opposite insets gave a layer it moves', () => {
    expect(pinnedSize(new Map([['left', '0'], ['right', '0']]), metrics)).toEqual({ right: null, bottom: null, inset: null, width: '200px' })
    expect(pinnedSize(new Map([['inset', '0']]), metrics)).toEqual({ right: null, bottom: null, inset: null, width: '200px', height: '80px' })
  })
  it('leaves a size the content sets alone', () => {
    expect(pinnedSize(new Map([['right', '12px']]), metrics)).toEqual({ right: null, bottom: null, inset: null })
    expect(pinnedSize(new Map([['inset', 'auto 12px auto auto']]), metrics)).toEqual({ right: null, bottom: null, inset: null })
    expect(pinnedSize(new Map([['inset', 'auto 0']]), metrics)).toEqual({ right: null, bottom: null, inset: null, width: '200px' })
    expect(pinnedSize(new Map([['left', '0'], ['right', '0'], ['width', 'auto']]), metrics)).toMatchObject({ width: '200px' })
  })
  it('leaves a declared size alone', () => {
    expect(pinnedSize(new Map([['right', '0'], ['width', '50%']]), metrics)).toEqual({ right: null, bottom: null, inset: null })
  })
})

describe('auto layout from what the layers show', () => {
  const box = (left: number, top: number, width = 40, height = 20) => ({ left, top, width, height })
  it('lays out a row in the order from the left, with the mean space between them as the gap', () => {
    expect(arrangement([{ id: 'c', box: box(200, 0) }, { id: 'a', box: box(0, 4) }, { id: 'b', box: box(60, 2) }], 1))
      .toEqual({ direction: 'row', order: ['a', 'b', 'c'], gap: 60 })
  })
  it('lays out a column when the layers stand above each other, the gap in design pixels at any zoom', () => {
    expect(arrangement([{ id: 'b', box: box(0, 100) }, { id: 'a', box: box(4, 0) }], 2))
      .toEqual({ direction: 'column', order: ['a', 'b'], gap: 40 })
  })
  it('reads the same arrangement wherever the canvas is panned', () => {
    const column = [{ id: 'a', box: box(0, 0) }, { id: 'b', box: box(4, 100) }]
    const panned = column.map(({ id, box: { left, top, width, height } }) => ({ id, box: { left: left - 900, top: top - 50, width, height } }))
    expect(arrangement(panned, 1)).toEqual(arrangement(column, 1))
    expect(arrangement(panned, 1).direction).toBe('column')
  })
  it('takes no gap below zero for layers that overlap, and a column for one layer', () => {
    expect(arrangement([{ id: 'a', box: box(0, 0, 100) }, { id: 'b', box: box(50, 0, 100) }], 1).gap).toBe(0)
    expect(arrangement([{ id: 'a', box: box(0, 0) }], 1)).toEqual({ direction: 'column', order: ['a'], gap: 0 })
  })
})
