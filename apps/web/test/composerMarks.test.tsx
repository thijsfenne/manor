// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Composer } from '../src/components/Composer'
import { annotateIntoDraft, clearDrafts, writeDraft } from '../src/composerDrafts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../src/components/ImageAnnotator', () => ({
  ImageAnnotator: ({ name, note }: { name: string; note: string | null }) => <div data-editor={name}>{note}</div>,
}))

const picture = (name: string) => ({ name, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' })
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  clearDrafts()
  vi.unstubAllGlobals()
})

it('keeps the marks on a picture when another one or a send comes in before Done', async () => {
  const onSend = vi.fn(() => true)
  writeDraft('chat_1', { text: 'Look at this', images: [], files: [], documents: [] })
  await act(async () => root.render(<Composer bots={[]} draftKey="chat_1" onSend={onSend} canSend blockedNote="" />))
  await act(async () => { annotateIntoDraft('chat_1', picture('first.png')); await vi.dynamicImportSettled() })
  const editor = () => document.querySelector('[data-editor]')
  await vi.waitFor(() => expect(editor()?.getAttribute('data-editor')).toBe('first.png'))
  await act(async () => annotateIntoDraft('chat_1', picture('second.png')))
  expect(editor()!.getAttribute('data-editor')).toBe('first.png')
  expect(editor()!.textContent).toBe('Press Done or Cancel on this picture first.')
  await act(async () => document.querySelector<HTMLButtonElement>('button[title^="Send ("], button[aria-label^="Send ("]')!.click())
  expect(onSend).not.toHaveBeenCalled()
  expect(editor()).not.toBeNull()
})
