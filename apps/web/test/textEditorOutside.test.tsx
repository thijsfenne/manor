// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { TextEditor } from '../src/components/ui/TextEditor'

it('does not report text that came from outside as an edit, which would rewrite mixed line endings', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const onChange = vi.fn()
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const editor = (text: string) => <TextEditor path="a.md" text={text} extensions={[]} onChange={onChange} />
  act(() => root.render(editor('one')))
  act(() => root.render(editor('one\r\ntwo\nthree')))
  expect(host.textContent).toContain('three')
  expect(onChange).not.toHaveBeenCalled()
  act(() => root.unmount())
  vi.unstubAllGlobals()
})
