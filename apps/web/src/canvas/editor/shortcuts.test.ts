// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { SHORTCUT_GROUPS, belongsToField, commandFor, type EditorCommand, type KeyLike } from './shortcuts'

type Held = Partial<Pick<KeyLike, 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>>

const press = (key: string, held: Held = {}) => commandFor({ key, code: '', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...held })
const cmd = { metaKey: true }
const shift = { shiftKey: true }
const cmdShift = { metaKey: true, shiftKey: true }

describe('the editor shortcuts', () => {
  it.each([['v', 'select'], ['h', 'hand'], ['a', 'frame'], ['f', 'frame'], ['r', 'rectangle'], ['o', 'ellipse'], ['t', 'text']])('picks the tool of %s, only on its own', (key, tool) => {
    expect(press(key)).toEqual({ kind: 'tool', tool })
    expect(press(key.toUpperCase())).toEqual({ kind: 'tool', tool })
    for (const held of [cmd, { ctrlKey: true }, shift, { altKey: true }]) expect(press(key, held)?.kind).not.toBe('tool')
  })

  const bindings: [string, Held, EditorCommand['kind']][] = [
    ['z', cmd, 'undo'], ['z', { ctrlKey: true }, 'undo'], ['Z', cmdShift, 'redo'], ['y', cmd, 'redo'], ['d', cmd, 'duplicate'],
    ['Backspace', {}, 'delete'], ['Delete', {}, 'delete'],
    ['g', cmd, 'group'], ['G', cmdShift, 'ungroup'], ['A', shift, 'autoLayout'],
    ['Å', { code: 'KeyA', altKey: true, shiftKey: true }, 'removeAutoLayout'], ['A', { code: 'KeyA', altKey: true, shiftKey: true }, 'removeAutoLayout'],
    ['a', cmd, 'selectAll'], ['Escape', {}, 'escape'], ['Enter', shift, 'selectParent'], ['Enter', {}, 'selectChildren'],
    [']', { ...cmd, code: 'BracketRight' }, 'forward'], ['[', { ...cmd, code: 'BracketLeft' }, 'backward'],
    ['‘', { ...cmd, altKey: true, code: 'BracketRight' }, 'front'], ['“', { ...cmd, altKey: true, code: 'BracketLeft' }, 'back'],
    ['=', { ...cmd, code: 'Equal' }, 'zoomIn'], ['+', { ...cmdShift, code: 'Equal' }, 'zoomIn'], ['+', { ...cmd, code: 'NumpadAdd' }, 'zoomIn'],
    ['-', { ...cmd, code: 'Minus' }, 'zoomOut'], ['-', { ...cmd, code: 'NumpadSubtract' }, 'zoomOut'],
    // As the desktop shell hands its zoom keys on: the key alone.
    ['=', cmd, 'zoomIn'], ['-', cmd, 'zoomOut'], ['0', cmd, 'zoom100'], ['0', { ...cmd, code: 'Digit0' }, 'zoom100'],
    [')', { ...shift, code: 'Digit0' }, 'zoom100'], ['!', { ...shift, code: 'Digit1' }, 'zoomFit'], ['@', { ...shift, code: 'Digit2' }, 'zoomSelection'],
    ['?', shift, 'shortcuts'],
    ['H', cmdShift, 'toggleHidden'], ['L', cmdShift, 'toggleLocked'], ['h', { ctrlKey: true, shiftKey: true }, 'toggleHidden'],
    ['Tab', {}, 'nextSibling'], ['Tab', shift, 'previousSibling'],
  ]

  it.each(bindings)('reads %s with %o as %s', (key, held, kind) => {
    expect(press(key, held)).toEqual({ kind })
  })

  // With Alt a Mac types another character, so the physical key decides.
  it.each([['KeyA', 'left'], ['KeyH', 'hcenter'], ['KeyD', 'right'], ['KeyW', 'top'], ['KeyV', 'vcenter'], ['KeyS', 'bottom']])('aligns with Alt and %s', (code, to) => {
    expect(press('å', { code, altKey: true })).toEqual({ kind: 'align', to })
    expect(press('x', { code, altKey: true, metaKey: true })?.kind).not.toBe('align')
  })

  it('steps the font size with Cmd Shift < and >, and the weight with Cmd Alt', () => {
    expect(press('>', { ...cmdShift, code: 'Period' })).toEqual({ kind: 'fontSize', step: 1 })
    expect(press('<', { ...cmdShift, code: 'Comma' })).toEqual({ kind: 'fontSize', step: -1 })
    expect(press('≥', { ...cmd, altKey: true, code: 'Period' })).toEqual({ kind: 'fontWeight', step: 1 })
    expect(press('≤', { ...cmd, altKey: true, shiftKey: true, code: 'Comma' })).toEqual({ kind: 'fontWeight', step: -1 })
    expect(press('.', { ...cmd, code: 'Period' })).toBeNull()
  })

  it.each([['ArrowLeft', -1, 0], ['ArrowRight', 1, 0], ['ArrowUp', 0, -1], ['ArrowDown', 0, 1]])('nudges with %s, ten times as far with Shift', (key, x, y) => {
    expect(press(key)).toEqual({ kind: 'nudge', dx: x, dy: y })
    expect(press(key, shift)).toEqual({ kind: 'nudge', dx: x * 10, dy: y * 10 })
    expect(press(key, cmd)).toBeNull()
  })

  it('takes no command from other presses', () => {
    expect(press(' ', { code: 'Space' })).toBeNull()
    expect(press('x')).toBeNull()
    expect(press('constructor')).toBeNull()
    expect(press('0', { code: 'Digit0' })).toBeNull()
    expect(press('0', { ...cmdShift, code: 'Digit0' })).toBeNull()
    expect(press('Backspace', cmd)).toBeNull()
    for (const letter of ['v', 'h', 'f', 'r', 'o', 't']) expect(press(letter, cmd)).toBeNull()
  })

  it('lists each set of keys once', () => {
    expect(SHORTCUT_GROUPS.map((group) => group.title)).toEqual(['Tools', 'Edit', 'Text', 'Arrange', 'Selection', 'View'])
    const items = SHORTCUT_GROUPS.flatMap((group) => group.items)
    expect(new Set(items.map((item) => item.label)).size).toBe(items.length)
    expect(new Set(items.map((item) => item.keys.join(' '))).size).toBe(items.length)
    expect(items).toContainEqual({ label: 'Pan', keys: ['Space', 'drag'] })
    expect(items).toContainEqual({ label: 'Snap off while dragging', keys: ['⌘'] })
  })
})

describe('a key press that belongs to a control', () => {
  /** The element marked `data-target` in a piece of page. */
  function target(markup: string) {
    document.body.innerHTML = markup
    return document.querySelector('[data-target]')
  }

  it.each([
    '<input data-target>',
    '<textarea data-target></textarea>',
    '<select data-target></select>',
    '<div contenteditable="true"><span data-target></span></div>',
    '<ul role="listbox"><li data-target></li></ul>',
    '<div role="menu"><button data-target></button></div>',
    '<button role="combobox" aria-expanded="true" data-target></button>',
  ])('keeps every key in %s', (markup) => {
    for (const key of ['v', 'Escape', 'Backspace']) expect(belongsToField(target(markup), key)).toBe(true)
  })

  it('lets Escape out of a closed combobox only', () => {
    const closed = target('<button role="combobox" aria-expanded="false" data-target></button>')
    expect(belongsToField(closed, 'Escape')).toBe(false)
    expect(belongsToField(closed, 'ArrowDown')).toBe(true)
  })

  it('keeps only Space and Enter on a button', () => {
    const button = target('<button data-target></button>')
    expect(belongsToField(button, ' ')).toBe(true)
    expect(belongsToField(button, 'Enter')).toBe(true)
    expect(belongsToField(button, 'v')).toBe(false)
  })

  it('takes nothing for a plain element, the window or no target', () => {
    expect(belongsToField(target('<div data-target></div>'), 'Enter')).toBe(false)
    expect(belongsToField(window, 'v')).toBe(false)
    expect(belongsToField(null, 'v')).toBe(false)
  })
})
