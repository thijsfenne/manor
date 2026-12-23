// @vitest-environment jsdom
import { ensureSyntaxTree, syntaxTreeAvailable } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as formatCommands from './formatCommands'
import { livePreviewExtensions } from './livePreview'
import { NoteFormatting } from './NoteFormatting'

vi.mock('./formatCommands', async (original) => {
  const real = await original<typeof formatCommands>()
  return { ...real, markAvailable: vi.fn(real.markAvailable) }
})
const reads = vi.mocked(formatCommands.markAvailable)

const doc = 'Plain words and **bold words** here.'
const word = (text: string) => ({ anchor: doc.indexOf(text), head: doc.indexOf(text) + text.length })
let close = () => {}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  reads.mockClear()
})
afterEach(() => close())

/** The bar over the first word of `text`, on a view that has no layout to place it by. */
function mount(text: string) {
  const parent = document.body.appendChild(document.createElement('div'))
  const view = new EditorView({ parent, state: EditorState.create({ doc: text, selection: word('Plain'), extensions: livePreviewExtensions() }) })
  view.coordsAtPos = () => null
  Object.defineProperty(view, 'hasFocus', { value: true })
  const root = createRoot(parent.appendChild(document.createElement('div')))
  let version = 0
  const draw = () => act(() => root.render(<NoteFormatting view={view} version={version += 1} quote={[]} handle={{ current: null }} />))
  close = () => { act(() => root.unmount()); view.destroy(); parent.remove() }
  const bold = () => document.querySelector('[aria-label="Bold"]')?.getAttribute('aria-pressed')
  return { view, draw, bold }
}

it('reads the marks once for a selection, not again on every scroll', () => {
  const { view, draw, bold } = mount(doc)
  draw()
  expect(bold()).toBe('false')
  const once = reads.mock.calls.length
  expect(once).toBe(4)
  act(() => { window.dispatchEvent(new Event('scroll')) })
  draw()
  expect(reads).toHaveBeenCalledTimes(once)

  view.dispatch({ selection: word('bold words') })
  draw()
  expect(reads).toHaveBeenCalledTimes(once * 2)
  expect(bold()).toBe('true')
})

it('reads them again when the parse finishes on the same state', () => {
  // Every look at the clock costs more than a parse may take, so the note opens half read.
  let now = 0
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 60)
  const { view, draw } = mount(`${doc}\n\n${'More text.\n\n'.repeat(400)}`)
  try { draw() } finally { clock.mockRestore() }
  expect(syntaxTreeAvailable(view.state)).toBe(false)
  const partial = reads.mock.calls.length
  ensureSyntaxTree(view.state, view.state.doc.length, Infinity)
  draw()
  expect(reads).toHaveBeenCalledTimes(partial + 4)
})
