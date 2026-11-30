import { importHtml } from '@manor/canvas'
import { describe, expect, it } from 'vitest'
import { alignmentCell, alignmentPatch, commit, dropTarget, readColor, readSizeMode, redo, sizePatch, startHistory, typedHex, undo, type ParentLayout, pinnedSize } from './editorModel'

const draft = (text: string) => ({ style: '', tree: importHtml(`<p>${text}</p>`).tree })

describe('the editor history', () => {
  it('steps back and forth, and a new change drops what was undone', () => {
    const [a, b, c] = [draft('a'), draft('b'), draft('c')]
    let history = commit(commit(startHistory(a), b), c)
    history = undo(undo(history))
    expect(history.present).toBe(a)
    history = redo(history)
    expect(history.present).toBe(b)
    history = commit(history, draft('d'))
    expect(history.future).toEqual([])
    expect(undo(history).present).toBe(b)
    expect(undo(startHistory(a)).present).toBe(a)
  })

  it('takes the same draft again as no step', () => {
    const a = draft('a')
    const history = startHistory(a)
    expect(commit(history, { ...a })).toBe(history)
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
