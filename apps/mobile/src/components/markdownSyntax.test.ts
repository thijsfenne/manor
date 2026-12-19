import { buildNoteIndex, resolveNote } from '@manor/client-runtime/vault-notes'
import { describe, expect, it } from 'vitest'

import { INLINE, noteLinkAt, splitRow } from './markdownSyntax'

/** What a note's line says once its wikilinks are read, with the path of each that resolves. */
function read(text: string, files: readonly string[] = []) {
  const index = buildNoteIndex(files)
  const opens: string[] = []
  let out = ''
  let last = 0
  for (const match of text.matchAll(INLINE)) {
    const link = match[11] === undefined ? null : noteLinkAt(text, match.index, match[11])
    if (link === null) continue
    const path = resolveNote(index, link.target)
    if (path !== null) opens.push(path)
    out += text.slice(last, link.from) + link.label
    last = match.index + match[0].length
  }
  return { text: out + text.slice(last), opens }
}

describe('wikilinks in a note', () => {
  it('read as their label, and open the note that exists', () => {
    expect(read('Ask [[people/robin-example|Robin]] or [[people/robin-example]].', ['people/robin-example.md']))
      .toEqual({ text: 'Ask Robin or robin-example.', opens: ['people/robin-example.md', 'people/robin-example.md'] })
  })

  it('read as their label when no note has the name', () => {
    expect(read('See [[archive/compost|the compost list]] and [[archive/compost]].')).toEqual({ text: 'See the compost list and compost.', opens: [] })
  })

  it('lose the exclamation mark of an embed', () => {
    expect(read('![[archive/compost]] Stop! [[archive/compost]]').text).toBe('compost Stop! compost')
  })

  it('keep their brackets in inline code', () => {
    expect(read('Write `[[archive/compost|Compost]]` like that.').text).toBe('Write `[[archive/compost|Compost]]` like that.')
  })
})

describe('splitRow', () => {
  it('keeps a link with an escaped pipe whole in its cell', () => {
    expect(splitRow('| Beans | [[people/robin-example\\|Robin]] |', true)).toEqual(['Beans', '[[people/robin-example|Robin]]'])
    expect(splitRow('| Beans | [[people/robin-example\\|Robin]] |', false)).toEqual(['Beans', '[[people/robin-example|Robin]]'])
  })

  it('keeps a link with a plain pipe whole only in a note', () => {
    expect(splitRow('| [[people/robin-example|Robin]] | Beans |', true)).toEqual(['[[people/robin-example|Robin]]', 'Beans'])
    expect(splitRow('| [[a|b]] | c |', false)).toEqual(['[[a', 'b]]', 'c'])
  })

  it('splits links next to each other, and rows without outer pipes', () => {
    expect(splitRow('[[a]]|[[b]]', true)).toEqual(['[[a]]', '[[b]]'])
    expect(splitRow('a | b', true)).toEqual(['a', 'b'])
  })
})
