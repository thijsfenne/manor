// @vitest-environment jsdom
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { livePreviewExtensions } from './livePreview'

/**
 * Mounted, because a real view refuses decorations a bare state accepts: a plugin
 * that replaces a line break throws only when the editor draws.
 */
function mount(doc: string) {
  const state = EditorState.create({ doc, extensions: livePreviewExtensions() })
  ensureSyntaxTree(state, state.doc.length, 5000)
  return new EditorView({ state: state.update({}).state, parent: document.body })
}

const lines = (view: EditorView) => [...view.contentDOM.querySelectorAll('.cm-line')].map((line) => line.textContent)

describe('a link that runs over a line break opens and stays editable', () => {
  const notes: Record<string, string[]> = {
    'See [a](https://e.com\n"title") ok': ['See a', ' ok'],
    'See [a](\nhttps://e.com) ok': ['See a', ' ok'],
    'See [a](https://e.com "two\nlines") ok': ['See a', ' ok'],
    'See [a](\nhttps://e.com\n) ok': ['See a', '', ' ok'],
    'See [a\nb](https://e.com) ok': ['See a', 'b ok'],
    '> See [a](https://e.com\n> "title") ok': ['See a', ' ok'],
    'See [a](https://e.com "title") ok': ['See a ok'],
  }

  for (const [doc, shown] of Object.entries(notes)) {
    it(JSON.stringify(doc), () => {
      const view = mount(doc)
      expect(lines(view)).toEqual(shown)
      view.dispatch({ changes: { from: view.state.doc.length, insert: '!' }, userEvent: 'input.type' })
      expect(lines(view)).toEqual([...shown.slice(0, -1), `${shown.at(-1)}!`])
      expect(view.state.doc.toString()).toBe(`${doc}!`)
      view.destroy()
    })
  }
})
