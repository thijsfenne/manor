/** The modifiers in the order macOS writes them, by the name Electron knows them by. */
const MODIFIERS = [
  { name: 'Control', sign: '⌃', held: 'ctrlKey' },
  { name: 'Alt', sign: '⌥', held: 'altKey' },
  { name: 'Shift', sign: '⇧', held: 'shiftKey' },
  { name: 'Command', sign: '⌘', held: 'metaKey' },
] as const

const NAMED: Record<string, string> = {
  Space: 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
  Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`',
}
const ARROWS: Record<string, string> = { Up: '↑', Down: '↓', Left: '←', Right: '→' }

/**
 * The shortcut a key press spells, as Electron writes it, or null while only modifiers are
 * held. Read from the key's place, because Option turns a letter into another character.
 */
export function shortcutFrom(event: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): string | null {
  const key = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : /^Digit\d$/.test(event.code) ? event.code.slice(5) : /^F\d+$/.test(event.code) ? event.code : NAMED[event.code]
  if (key === undefined) return null
  return [...MODIFIERS.filter(({ held }) => event[held]).map(({ name }) => name), key].join('+')
}

/** The same shortcut as a Mac shows it: ⌥⇧Space. */
export function shortcutLabel(shortcut: string): string {
  const parts = shortcut.split('+')
  const key = parts.pop() ?? ''
  return MODIFIERS.filter(({ name }) => parts.includes(name)).map(({ sign }) => sign).join('') + (ARROWS[key] ?? key)
}
