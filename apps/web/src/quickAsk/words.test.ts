import { describe, expect, it } from 'vitest'
import { shortcutFrom, shortcutLabel } from './shortcut'
import { agoInWords, failureLine, pictureLabel, placeholder } from './words'

const held = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }

describe('a quick ask shortcut', () => {
  it('is read from the place of the key, so Option does not turn a letter into another one', () => {
    expect(shortcutFrom({ ...held, code: 'Space', altKey: true, shiftKey: true })).toBe('Alt+Shift+Space')
    expect(shortcutFrom({ ...held, code: 'KeyK', altKey: true, metaKey: true })).toBe('Alt+Command+K')
    expect(shortcutFrom({ ...held, code: 'ShiftLeft', shiftKey: true })).toBeNull()
  })

  it('is written the way macOS writes one', () => {
    expect(shortcutLabel('Alt+Shift+Space')).toBe('⌥⇧Space')
    expect(shortcutLabel('Control+Command+Up')).toBe('⌃⌘↑')
  })
})

describe('the words around a question', () => {
  it('say what the bot will see', () => {
    const base = { bot: 'Marlow', over: null, followUp: false, listening: false }
    expect(placeholder(base)).toBe('Ask Marlow without a picture')
    expect(placeholder({ ...base, over: { kind: 'window' } })).toBe('Ask Marlow about this window')
    expect(placeholder({ ...base, over: { kind: 'area' } })).toBe('Ask Marlow about this area')
    expect(placeholder({ ...base, followUp: true })).toBe('Ask a follow-up')
    expect(pictureLabel({ kind: 'window', app: 'Preview', title: '' })).toBe('Preview')
    expect(pictureLabel({ kind: 'window' })).toBe('This window')
  })

  it('say what is still there after a failure, and how old the kept answer is', () => {
    expect(failureLine('Manor is offline.', true)).toBe('Manor is offline. Your question and picture are still here.')
    expect(failureLine('Manor is offline.', false)).toBe('Manor is offline. Your question is still here.')
    expect([agoInWords(0, 59_000), agoInWords(0, 60_000), agoInWords(0, 599_000), agoInWords(5, 0)]).toEqual(['Just now', '1 minute ago', '9 minutes ago', 'Just now'])
  })
})
