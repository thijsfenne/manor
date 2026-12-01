import type { ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CanvasFrameView } from '../src/canvas/CanvasFrameView'
import { CanvasPanel } from '../src/canvas/CanvasPanel'
import { FrameEditorHost } from '../src/canvas/FrameEditorHost'
import { ConfirmModal } from '../src/components/Confirm'
import type { RequestEvents } from '../src/useRequest'

vi.mock('../src/canvas/CanvasFrameView', () => ({ CanvasFrameView: () => <div data-frame="" /> }))
vi.mock('../src/canvas/FrameEditorHost', () => ({ FrameEditorHost: () => null }))
vi.mock('../src/components/Confirm', () => ({ ConfirmModal: () => null }))
vi.mock('../src/canvas/frameBodies', async (original) => ({
  ...await original<typeof import('../src/canvas/frameBodies')>(),
  FramePreview: ({ frame }: { frame: { width: number } }) => <div data-preview={frame.width} />,
}))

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
const onCreate = vi.fn(() => true)
const onRemove = vi.fn(() => true)
const onSave = vi.fn(() => true)
let listeners: Parameters<RequestEvents['subscribe']>[0][] = []
const requestEvents: RequestEvents = {
  subscribe: (listener) => {
    listeners.push(listener)
    return () => { listeners = listeners.filter((entry) => entry !== listener) }
  },
}
const props = (extra: Partial<ComponentProps<typeof CanvasPanel>> = {}): ComponentProps<typeof CanvasPanel> => ({
  chatId: 'dm', frames: [summary('a'), summary('b')], bodies: {}, connected: true, onAsk, onStep, onCreate, onRemove, onPoint, onSave, requestEvents,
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
const button = (label: string) => shown().root.find((node) => node.type === 'button' && node.props['aria-label'] === label)
const rows = () => shown().root.findAll((node) => node.type === 'li').map((row) => row.findByType('button'))
const open = (index: number) => act(() => rows()[index]?.props.onClick())

it('lists the frames newest first, each with a small preview and its size', () => {
  render(props())
  expect(rows()).toHaveLength(2)
  expect(text().indexOf('Frame b')).toBeLessThan(text().indexOf('Frame a'))
  expect(rows().map((row) => row.findAll((node) => node.props['data-preview'] === 400).length)).toEqual([1, 1])
  expect(text()).toContain('"400"," × ","300"')
})

it('offers a new frame where there are none yet', () => {
  render(props({ frames: [] }))
  expect(text()).toContain('No designs yet')
  const offer = shown().root.find((node) => node.type === 'button' && node.children.includes('New design'))
  expect(offer.props.disabled).toBe(false)
})

it('opens a frame on its own, fitted to the column, and goes back to the list', () => {
  render(props({ bodies: held('b', 1) }))
  open(0)
  expect(shown().root.findAll((node) => node.props['data-frame'] === '')).toHaveLength(1)
  expect(shown().root.findAll((node) => node.props.style?.width === 200 && node.props.style?.height === 150)).toHaveLength(1)
  act(() => button('All frames').props.onClick())
  expect(rows()).toHaveLength(2)
})

it('goes back to the list once the shown frame leaves it', () => {
  render(props())
  open(0)
  expect(rows()).toHaveLength(0)
  render(props({ frames: [summary('a')] }))
  expect(rows()).toHaveLength(1)
})

it('asks for one body at a time, once per frame and revision, and again after a reconnect', () => {
  onAsk.mockClear()
  const frames = [summary('a'), summary('b')]
  render(props({ frames }))
  render(props({ frames }))
  expect(onAsk.mock.calls).toEqual([['dm', 'a']])
  render(props({ frames, bodies: held('a', 1) }))
  expect(onAsk.mock.calls.slice(1)).toEqual([['dm', 'b']])
  const answered = { ...held('a', 1), b: { chatId: 'dm', frame: null } }
  render(props({ frames, bodies: answered }))
  render(props({ frames: [summary('a', 2), summary('b')], bodies: answered }))
  expect(onAsk.mock.calls.slice(2)).toEqual([['dm', 'a']])
  render(props({ frames: [summary('a', 2), summary('b')], bodies: answered, connected: false }))
  render(props({ frames: [summary('a', 2), summary('b')], bodies: answered }))
  expect(onAsk.mock.calls.slice(3)).toEqual([['dm', 'a']])
})

it('shows Undo and Redo only for a frame with another version, and steps that frame', () => {
  onStep.mockClear()
  render(props({ frames: [summary('a'), summary('b', 2, true)] }))
  open(0)
  const steps = () => shown().root.findAll((node) => node.type === 'button' && ['Undo', 'Redo'].includes(node.props['aria-label']))
  expect(steps().map((step) => [step.props['aria-label'], step.props.disabled])).toEqual([['Undo', false], ['Redo', true]])
  act(() => steps()[0]?.props.onClick())
  expect(onStep).toHaveBeenCalledWith('dm', 'b', 'undo')
  render(props({ frames: [summary('a'), summary('b', 1, false, true)] }))
  expect(steps().map((step) => step.props.disabled)).toEqual([true, false])
})

it('says so for a body that does not read', () => {
  render(props({ frames: [summary('a')], bodies: held('a', 1, { roots: ['missing'], layers: {} }) }))
  open(0)
  expect(text()).toContain('This frame could not be drawn.')
  expect(button('Edit').props.disabled).toBe(true)
})

it('opens the editor on the shown frame', () => {
  render(props({ bodies: held('b', 1) }))
  open(0)
  act(() => button('Edit').props.onClick())
  expect(shown().root.findByType(FrameEditorHost).props).toMatchObject({ chatId: 'dm', frameId: 'b', frame: summary('b') })
  act(() => shown().root.findByType(FrameEditorHost).props.onClose())
  expect(shown().root.findAllByType(FrameEditorHost)).toHaveLength(0)
})

it('removes a frame only once the user confirms', () => {
  onRemove.mockClear()
  render(props())
  open(0)
  act(() => button('Remove frame').props.onClick())
  expect(onRemove).not.toHaveBeenCalled()
  act(() => shown().root.findByType(ConfirmModal).props.onConfirm())
  expect(onRemove).toHaveBeenCalledWith('dm', 'b')
  expect(shown().root.findAllByType(ConfirmModal)).toHaveLength(0)
})

it('makes a new frame, shows it and opens the editor on it at once', async () => {
  onCreate.mockClear()
  listeners = []
  render(props())
  act(() => button('New frame').props.onClick())
  expect(button('New frame').props.disabled).toBe(true)
  const requestId = (onCreate.mock.calls[0] as unknown as [string, string])[1]
  expect(onCreate).toHaveBeenCalledWith('dm', requestId)
  await act(async () => {
    for (const listener of [...listeners]) listener({ type: 'canvas_frame_created', requestId, chatId: 'dm', frameId: 'c' })
  })
  expect(shown().root.findByType(FrameEditorHost).props).toMatchObject({ chatId: 'dm', frameId: 'c', frame: undefined })
  render(props({ frames: [summary('a'), summary('b'), summary('c')] }))
  expect(rows()).toHaveLength(0)
  expect(text()).toContain('Frame c')
  expect(button('New frame').props.disabled).toBe(false)
})

it('quotes a pressed layer and outlines it until no layer is pressed or the chat changes', () => {
  const heading = { roots: ['h'], layers: { h: { id: 'h', kind: 'element', tag: 'h1', attrs: {}, children: ['t'] }, t: { id: 't', kind: 'text', text: 'Hi' } } }
  const next = props({ frames: [summary('a')], bodies: held('a', 1, heading) })
  render(next)
  open(0)
  const frame = () => shown().root.findByType(CanvasFrameView)
  act(() => frame().props.onSelect('h'))
  expect(onPoint).toHaveBeenCalledWith({ frameId: 'a', layerId: 'h', frameTitle: 'Frame a', label: 'Heading', text: 'Hi' })
  expect(frame().props.selectedId).toBe('h')
  // Another chat in the same panel starts on its list, with nothing picked.
  render({ ...next, chatId: 'other' })
  expect(rows()).toHaveLength(1)
  render(next)
  act(() => frame().props.onSelect(null))
  expect(frame().props.selectedId).toBeNull()
  expect(onPoint).toHaveBeenCalledTimes(1)
})
