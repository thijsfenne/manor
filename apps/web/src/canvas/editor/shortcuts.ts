import type { Tool } from './editorModel'

export type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>

export type EditorCommand =
  | { kind: 'tool'; tool: Tool }
  | { kind: 'nudge'; dx: number; dy: number }
  | { kind: 'undo' | 'redo' | 'duplicate' | 'delete' | 'group' | 'ungroup' | 'autoLayout' | 'removeAutoLayout' | 'selectAll' | 'selectParent' | 'selectChildren' | 'escape' | 'forward' | 'backward' | 'front' | 'back' | 'zoomIn' | 'zoomOut' | 'zoom100' | 'zoomFit' | 'zoomSelection' | 'shortcuts' }

// Maps, because the key looked up comes from the event: an object would also answer for `constructor`.
const TOOL_KEYS = new Map<string, Tool>([['v', 'select'], ['h', 'hand'], ['f', 'frame'], ['r', 'rectangle'], ['o', 'ellipse'], ['t', 'text']])

const ARROWS = new Map([
  ['ArrowLeft', { x: -1, y: 0 }],
  ['ArrowRight', { x: 1, y: 0 }],
  ['ArrowUp', { x: 0, y: -1 }],
  ['ArrowDown', { x: 0, y: 1 }],
])

const ZOOM_DIGITS = new Map<string, 'zoom100' | 'zoomFit' | 'zoomSelection'>([['Digit0', 'zoom100'], ['Digit1', 'zoomFit'], ['Digit2', 'zoomSelection']])

/** The command a key press with Cmd or Ctrl held asks for. */
function chordCommand({ key, code, shiftKey, altKey }: KeyLike): EditorCommand | null {
  // By `code`, since Alt and Shift change what these keys type.
  if (code === 'BracketRight' || code === 'BracketLeft') {
    if (shiftKey) return null
    if (code === 'BracketRight') return { kind: altKey ? 'front' : 'forward' }
    return { kind: altKey ? 'back' : 'backward' }
  }
  if (altKey) return null
  // The desktop shell hands its zoom keys on as a bare key, without a `code`.
  if (code === 'Equal' || code === 'NumpadAdd' || key === '=' || key === '+') return { kind: 'zoomIn' }
  if (!shiftKey && (code === 'Minus' || code === 'NumpadSubtract' || key === '-')) return { kind: 'zoomOut' }
  if (!shiftKey && (code === 'Digit0' || key === '0')) return { kind: 'zoom100' }
  const letter = key.toLowerCase()
  if (letter === 'z') return { kind: shiftKey ? 'redo' : 'undo' }
  if (letter === 'g') return { kind: shiftKey ? 'ungroup' : 'group' }
  if (shiftKey) return null
  if (letter === 'y') return { kind: 'redo' }
  if (letter === 'd') return { kind: 'duplicate' }
  if (letter === 'a') return { kind: 'selectAll' }
  return null
}

/** The editor command a key press asks for, or null when it asks for none. Cmd and Ctrl count as the same key. */
export function commandFor(event: KeyLike): EditorCommand | null {
  if (event.metaKey || event.ctrlKey) return chordCommand(event)
  const { key, code, shiftKey, altKey } = event
  if (key === '?') return { kind: 'shortcuts' }
  if (key === 'Backspace' || key === 'Delete') return { kind: 'delete' }
  const letter = key.toLowerCase()
  if (altKey) {
    // With Alt held a Mac types another character, so the physical key stands in when no plain letter came through.
    const isA = letter === 'a' || (code === 'KeyA' && !/^[a-z]$/.test(letter))
    return shiftKey && isA ? { kind: 'removeAutoLayout' } : null
  }
  if (key === 'Escape') return { kind: 'escape' }
  if (key === 'Enter') return { kind: shiftKey ? 'selectParent' : 'selectChildren' }
  const arrow = ARROWS.get(key)
  if (arrow !== undefined) {
    const step = shiftKey ? 10 : 1
    return { kind: 'nudge', dx: arrow.x * step, dy: arrow.y * step }
  }
  if (shiftKey) {
    const zoom = ZOOM_DIGITS.get(code)
    if (zoom !== undefined) return { kind: zoom }
    return letter === 'a' ? { kind: 'autoLayout' } : null
  }
  const tool = TOOL_KEYS.get(letter)
  return tool === undefined ? null : { kind: 'tool', tool }
}

/**
 * Whether a key press belongs to the control it was typed in, so the editor leaves it alone:
 * everything in a text field, list or menu, and the keys that work a button or a combobox.
 */
export function belongsToField(target: EventTarget | null, key: string) {
  if (!(target instanceof Element)) return false
  if (target instanceof HTMLElement && target.isContentEditable) return true
  if (target.closest('input, textarea, select, [contenteditable]') !== null) return true
  if (target.closest('[role="listbox"], [role="option"], [role="menu"]') !== null) return true
  const combobox = target.closest('[role="combobox"]')
  // A closed combobox has nothing for Escape to close.
  if (combobox !== null) return key !== 'Escape' || combobox.getAttribute('aria-expanded') === 'true'
  return (key === ' ' || key === 'Enter') && target.closest('button') !== null
}

/** What the editor's list of shortcuts shows: each action once, under its main keys. */
export const SHORTCUT_GROUPS: readonly { title: string; items: readonly { label: string; keys: readonly string[] }[] }[] = [
  {
    title: 'Tools',
    items: [
      { label: 'Select', keys: ['V'] },
      { label: 'Hand', keys: ['H'] },
      { label: 'Frame', keys: ['F'] },
      { label: 'Rectangle', keys: ['R'] },
      { label: 'Ellipse', keys: ['O'] },
      { label: 'Text', keys: ['T'] },
    ],
  },
  {
    title: 'Edit',
    items: [
      { label: 'Undo', keys: ['⌘', 'Z'] },
      { label: 'Redo', keys: ['⌘', '⇧', 'Z'] },
      { label: 'Duplicate', keys: ['⌘', 'D'] },
      { label: 'Delete', keys: ['⌫'] },
    ],
  },
  {
    title: 'Arrange',
    items: [
      { label: 'Group', keys: ['⌘', 'G'] },
      { label: 'Ungroup', keys: ['⌘', '⇧', 'G'] },
      { label: 'Add auto layout', keys: ['⇧', 'A'] },
      { label: 'Remove auto layout', keys: ['⌥', '⇧', 'A'] },
      { label: 'Bring forward', keys: ['⌘', ']'] },
      { label: 'Send backward', keys: ['⌘', '['] },
      { label: 'Bring to front', keys: ['⌘', '⌥', ']'] },
      { label: 'Send to back', keys: ['⌘', '⌥', '['] },
      { label: 'Nudge', keys: ['←↑↓→'] },
      { label: 'Nudge by 10', keys: ['⇧', '←↑↓→'] },
      { label: 'Snap off while dragging', keys: ['⌘'] },
    ],
  },
  {
    title: 'Selection',
    items: [
      { label: 'Select all', keys: ['⌘', 'A'] },
      { label: 'Select parent', keys: ['⇧', '↩'] },
      { label: 'Select children', keys: ['↩'] },
      { label: 'Step back or deselect', keys: ['Esc'] },
    ],
  },
  {
    title: 'View',
    items: [
      { label: 'Zoom in', keys: ['⌘', '+'] },
      { label: 'Zoom out', keys: ['⌘', '−'] },
      { label: 'Zoom to 100%', keys: ['⇧', '0'] },
      { label: 'Zoom to fit', keys: ['⇧', '1'] },
      { label: 'Zoom to selection', keys: ['⇧', '2'] },
      { label: 'Pan', keys: ['Space', 'drag'] },
      { label: 'Keyboard shortcuts', keys: ['?'] },
    ],
  },
]
