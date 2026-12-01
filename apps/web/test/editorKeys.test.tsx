// @vitest-environment jsdom
import { useRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { useEditorKeys } from '../src/canvas/editor/editorKeys'
import type { EditorSession } from '../src/canvas/editor/useEditorSession'

let view: ReactTestRenderer | undefined
afterEach(() => {
  act(() => view?.unmount())
  view = undefined
  document.body.innerHTML = ''
})

/** The editor's root and a field outside the canvas, as real page nodes the hook can find. */
function page() {
  document.body.innerHTML = '<div id="editor"><div id="stage" tabindex="-1"></div><input id="field"><button id="tool"></button></div><input id="composer">'
  const find = (id: string) => document.getElementById(id)!
  return { root: find('editor'), stage: find('stage'), field: find('field'), tool: find('tool'), composer: find('composer') }
}

function mount(root: HTMLElement, editingText: string | null, modal = false) {
  const run = vi.fn()
  const setSpaceHeld = vi.fn()
  const session = { editingText, run, setSpaceHeld } as unknown as EditorSession
  function Keys() {
    const ref = useRef(root)
    useEditorKeys(session, ref, { modal, onEscapeEmpty: () => {} })
    return null
  }
  act(() => {
    view = create(<Keys />)
  })
  return { run, setSpaceHeld }
}

const press = (target: HTMLElement | Document['body'], key: string, extra: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })
  target.dispatchEvent(event)
  return event
}

it('runs a key pressed on the canvas and keeps it from the page', () => {
  const { root, stage } = page()
  const { run } = mount(root, null)
  const event = press(stage, 'r')
  expect(run).toHaveBeenCalledWith({ kind: 'tool', tool: 'rectangle' }, expect.any(Function))
  expect(event.defaultPrevented).toBe(true)
})

it('fires nothing while the user types in a field or into a layer', () => {
  const { root, stage, field } = page()
  const typing = mount(root, null)
  for (const key of ['r', 'Backspace', 'Escape']) press(field, key)
  press(field, 'z', { metaKey: true })
  expect(typing.run).not.toHaveBeenCalled()
  act(() => view?.unmount())
  view = undefined
  const editing = mount(root, 'layer-1')
  press(stage, 'Backspace')
  press(stage, 'v')
  expect(editing.run).not.toHaveBeenCalled()
})

it('leaves keys outside the panel alone, and takes them from the page for the full screen editor', () => {
  const { root, composer } = page()
  const panel = mount(root, null)
  press(composer, 'r')
  press(document.body, 'r')
  expect(panel.run).not.toHaveBeenCalled()
  act(() => view?.unmount())
  view = undefined
  const full = mount(root, null, true)
  press(document.body, 'r')
  expect(full.run).toHaveBeenCalledTimes(1)
})

it('runs a zoom key the desktop shell hands on, and claims those keys while the panel has the focus', () => {
  const claimZoomKeys = vi.fn()
  vi.stubGlobal('manorDesktop', { claimZoomKeys })
  const { root, stage, composer } = page()
  const { run } = mount(root, null)
  stage.focus()
  expect(claimZoomKeys).toHaveBeenLastCalledWith(true)
  press(window as unknown as HTMLElement, '=', { metaKey: true })
  expect(run).toHaveBeenCalledWith({ kind: 'zoomIn' }, expect.any(Function))
  composer.focus()
  expect(claimZoomKeys).toHaveBeenLastCalledWith(false)
  press(window as unknown as HTMLElement, '=', { metaKey: true })
  expect(run).toHaveBeenCalledTimes(1)
  vi.unstubAllGlobals()
})

it('lends the hand while Space is held, but Space still presses a focused button', () => {
  const { root, stage, tool } = page()
  const { setSpaceHeld } = mount(root, null)
  press(tool, ' ')
  expect(setSpaceHeld).not.toHaveBeenCalled()
  press(stage, ' ')
  expect(setSpaceHeld).toHaveBeenLastCalledWith(true)
  window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ' }))
  expect(setSpaceHeld).toHaveBeenLastCalledWith(false)
})
