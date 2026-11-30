import type { ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CanvasFrameView } from '../src/canvas/CanvasFrameView'
import { CanvasPanel } from '../src/canvas/CanvasPanel'

vi.mock('../src/canvas/CanvasFrameView', () => ({ CanvasFrameView: () => <div data-frame="" /> }))

let view: ReactTestRenderer | undefined
beforeEach(() => {
  // The column measures 200px wide.
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: (entries: { contentRect: { width: number } }[]) => void) {}
    observe() { this.callback([{ contentRect: { width: 200 } }]) }
    disconnect() {}
  })
})
afterEach(() => {
  act(() => view?.unmount())
  view = undefined
  vi.unstubAllGlobals()
})

const summary = (id: string, revision = 1, undo = false, redo = false) => ({ id, title: `Frame ${id}`, width: 400, height: 300, revision, undo, redo })
const tree = { roots: ['t'], layers: { t: { id: 't', kind: 'text', text: 'Hi' } } }
const held = (id: string, revision: number, body: unknown = tree) => ({ [id]: { chatId: 'dm', frame: { id, title: `Frame ${id}`, width: 400, height: 300, revision, style: '', tree: body } } })
const onAsk = vi.fn(() => true)
const onPoint = vi.fn()
const onStep = vi.fn()
const onSave = vi.fn(() => true)
const requestEvents = { subscribe: () => () => {} }
const props = (extra: Partial<ComponentProps<typeof CanvasPanel>> = {}): ComponentProps<typeof CanvasPanel> => ({
  chatId: 'dm', frames: [summary('a'), summary('b')], bodies: {}, connected: true, onAsk, onStep, onPoint, onSave, requestEvents,
  width: 420, resizing: false, resizeProps: {}, onClose: () => {}, ...extra,
})
const render = (next: ComponentProps<typeof CanvasPanel>) => act(() => {
  if (view === undefined) view = create(<CanvasPanel {...next} />, { createNodeMock: () => ({}) })
  else view.update(<CanvasPanel {...next} />)
})
const shown = () => {
  if (view === undefined) throw new Error('nothing rendered')
  return view
}
const text = () => JSON.stringify(shown().toJSON())

it('lists each frame under its caption, fitted to the column', () => {
  render(props({ bodies: held('a', 1) }))
  expect(text()).toContain('Frame a')
  expect(text()).toContain('"400"," × ","300"')
  expect(shown().root.findAll((node) => node.props['data-frame'] === '')).toHaveLength(1)
  expect(shown().root.findAll((node) => node.props.style?.width === 200 && node.props.style?.height === 150)).toHaveLength(2)
})

it('asks for one body at a time, once per frame and revision, and again after a reconnect', () => {
  onAsk.mockClear()
  const frames = [summary('a'), summary('b')]
  render(props({ frames }))
  render(props({ frames }))
  expect(onAsk.mock.calls).toEqual([['dm', 'a']])
  render(props({ frames, bodies: held('a', 1) }))
  expect(onAsk.mock.calls.slice(1)).toEqual([['dm', 'b']])
  // An unreadable frame answers null, which ends its request and is not asked again.
  const answered = { ...held('a', 1), b: { chatId: 'dm', frame: null } }
  render(props({ frames, bodies: answered }))
  expect(text()).toContain('This frame could not be drawn.')
  render(props({ frames: [summary('a', 2), summary('b')], bodies: answered }))
  expect(onAsk.mock.calls.slice(2)).toEqual([['dm', 'a']])
  render(props({ frames: [summary('a', 2), summary('b')], bodies: answered, connected: false }))
  render(props({ frames: [summary('a', 2), summary('b')], bodies: answered }))
  expect(onAsk.mock.calls.slice(3)).toEqual([['dm', 'a']])
})

it('asks again for a revision it asked for before once an undo goes back to it', () => {
  onAsk.mockClear()
  render(props({ frames: [summary('a', 1)] }))
  render(props({ frames: [summary('a', 2, true)], bodies: held('a', 1) }))
  render(props({ frames: [summary('a', 1, false, true)], bodies: held('a', 2) }))
  expect(onAsk.mock.calls).toEqual([['dm', 'a'], ['dm', 'a'], ['dm', 'a']])
})

it('shows Undo and Redo only for a frame with another version, and steps that frame', () => {
  onStep.mockClear()
  render(props({ frames: [summary('a'), summary('b', 2, true)] }))
  const buttons = () => shown().root.findAll((node) => node.type === 'button' && ['Undo', 'Redo'].includes(node.props['aria-label']))
  expect(buttons().map((button) => [button.props['aria-label'], button.props.disabled])).toEqual([['Undo', false], ['Redo', true]])
  act(() => buttons()[0]?.props.onClick())
  expect(onStep).toHaveBeenCalledWith('dm', 'b', 'undo')
  render(props({ frames: [summary('a'), summary('b', 1, false, true)] }))
  expect(buttons().map((button) => button.props.disabled)).toEqual([true, false])
})

it('says so for a body that does not read, and for an empty canvas', () => {
  render(props({ bodies: held('a', 1, { roots: ['missing'], layers: {} }) }))
  expect(text()).toContain('This frame could not be drawn.')
  render(props({ frames: [] }))
  expect(text()).toContain('No frames on this canvas.')
})

it('quotes a pressed layer and outlines it until no layer is pressed or the chat changes', () => {
  const heading = { roots: ['h'], layers: { h: { id: 'h', kind: 'element', tag: 'h1', attrs: {}, children: ['t'] }, t: { id: 't', kind: 'text', text: 'Hi' } } }
  const next = props({ frames: [summary('a')], bodies: held('a', 1, heading) })
  render(next)
  const frame = () => shown().root.findByType(CanvasFrameView)
  act(() => frame().props.onSelect('h'))
  expect(onPoint).toHaveBeenCalledWith({ frameId: 'a', layerId: 'h', frameTitle: 'Frame a', label: 'Heading', text: 'Hi' })
  expect(frame().props.selectedId).toBe('h')
  render({ ...next, chatId: 'other' })
  expect(frame().props.selectedId).toBeNull()
  render(next)
  act(() => frame().props.onSelect(null))
  expect(frame().props.selectedId).toBeNull()
  expect(onPoint).toHaveBeenCalledTimes(1)
})
