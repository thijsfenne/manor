// @vitest-environment jsdom
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { searchWords } from '@manor/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { frontmatterRange } from './knowledge/noteSyntax'
import { editorFind, FIND_CHANGED, findSkip, textFindIn, type FindChanged } from './textFind'

const views: EditorView[] = []
afterEach(() => { for (const view of views.splice(0)) view.destroy() })

function editor(doc: string, extensions = [editorFind]) {
  const parent = document.createElement('div')
  document.body.append(parent)
  const view = new EditorView({ parent, state: EditorState.create({ doc, extensions }) })
  views.push(view)
  // jsdom lays nothing out; the editor counts as shown.
  view.dom.getClientRects = () => [{}] as unknown as DOMRectList
  return { root: parent, view }
}

const marked = (view: EditorView) => [...view.contentDOM.querySelectorAll('.cm-find-match')].map((element) => ({
  text: element.textContent,
  current: element.classList.contains('cm-find-current'),
}))

describe('find in an editor', () => {
  it('marks where a word starts, counts them and leaves the text alone', () => {
    const doc = 'Plan the trip. Planning ahead, unplanned, then plan B.'
    const { root, view } = editor(doc)
    const find = textFindIn(root)
    expect(find.mark(searchWords('plan'))).toBe(3)
    expect(find.show(1)).toBe(3)
    expect(marked(view)).toEqual([
      { text: 'Plan', current: false },
      { text: 'Plan', current: true },
      { text: 'plan', current: false },
    ])
    expect(view.state.doc.toString()).toBe(doc)
    find.clear()
    expect(marked(view)).toEqual([])
    expect(view.state.doc.toString()).toBe(doc)
  })

  it('leaves a note\'s sealed frontmatter out', () => {
    const { root } = editor('---\ntags: plan\n---\nThe plan.', [editorFind, findSkip.of(frontmatterRange)])
    expect(textFindIn(root).mark(searchWords('plan'))).toBe(1)
  })

  it('marks the new text after an edit while the bar is open, and says so', () => {
    const { root, view } = editor('one plan')
    const heard: unknown[] = []
    root.addEventListener(FIND_CHANGED, (event) => heard.push((event as FindChanged).detail))
    const find = textFindIn(root)
    expect(find.mark(searchWords('plan'))).toBe(1)
    view.dispatch({ changes: { from: 0, insert: 'plan ' } })
    expect(heard).toEqual([{ count: 2, current: 0 }])
    expect(find.show(0)).toBe(2)
    expect(marked(view).map((mark) => mark.text)).toEqual(['plan', 'plan'])
  })
})

describe('find in rendered text', () => {
  it('counts the words a page draws and skips the find bar\'s own field', () => {
    const root = document.createElement('div')
    root.innerHTML = '<div role="search"><span>plan</span></div><p>A plan, and <b>another plan</b>.</p>'
    document.body.append(root)
    for (const element of root.querySelectorAll('*')) element.getClientRects = () => [{}] as unknown as DOMRectList
    expect(textFindIn(root).mark(searchWords('plan'))).toBe(2)
    root.remove()
  })
})
