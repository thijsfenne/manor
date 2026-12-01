import type { ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CanvasFrameView } from '../src/canvas/CanvasFrameView'
import { CanvasPanel } from '../src/canvas/CanvasPanel'
import { DesignEditorHost } from '../src/canvas/FrameEditorHost'
import { ConfirmModal } from '../src/components/Confirm'
import type { RequestEvents } from '../src/useRequest'

vi.mock('../src/canvas/CanvasFrameView', () => ({ CanvasFrameView: () => <div data-frame="" /> }))
vi.mock('../src/canvas/FrameEditorHost', () => ({ DesignEditorHost: () => null }))
vi.mock('../src/components/Confirm', () => ({ ConfirmModal: () => null }))
vi.mock('../src/canvas/frameBodies', async (original) => ({
  ...await original<typeof import('../src/canvas/frameBodies')>(),
  DesignPreview: ({ design }: { design: { frames: unknown[] } }) => <div data-preview={design.frames.length} />,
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

const place = (id: string, x = 0) => ({ id: `${id}1`, title: `Frame ${id}`, x, y: 0, width: 400, height: 300 })
const summary = (id: string, revision = 1, undo = false, redo = false) => ({ id, title: `Design ${id}`, revision, undo, redo, frames: [place(id)] })
const tree = { roots: ['t'], layers: { t: { id: 't', kind: 'text', text: 'Hi' } } }
// The tree is any value here: a test may hand the panel a body that does not read.
const held = (id: string, revision: number, body: unknown = tree) => ({ [id]: { id, title: `Design ${id}`, revision, frames: [{ ...place(id), style: '', tree: body as typeof tree }] } })
const getDesign = vi.fn((_designId: string) => true)
const onPoint = vi.fn()
const step = vi.fn()
const createDesign = vi.fn((_chatId: string | null, _folderId: string | null | undefined, _requestId: string) => true)
const remove = vi.fn((_designId: string) => true)
const save = vi.fn(() => true)
const canvas = { getDesign, step, create: createDesign, remove, save }
let listeners: Parameters<RequestEvents['subscribe']>[0][] = []
const requestEvents: RequestEvents = {
  subscribe: (listener) => {
    listeners.push(listener)
    return () => { listeners = listeners.filter((entry) => entry !== listener) }
  },
}
// One object, as the store keeps it while no body arrives: a new one reads as an answer.
const NO_BODIES = {}
const props = (extra: Partial<ComponentProps<typeof CanvasPanel>> = {}): ComponentProps<typeof CanvasPanel> => ({
  chatId: 'dm', designs: [summary('a'), summary('b')], bodies: NO_BODIES, connected: true, canvas, onPoint, requestEvents,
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
const open = (index: number) => act(() => rows()[index]?.props.onDoubleClick())

it('lists the designs newest first, each with a small preview and its frame count', () => {
  render(props({ designs: [summary('a'), { ...summary('b'), frames: [place('b'), place('c', 480)] }] }))
  expect(rows()).toHaveLength(2)
  expect(text().indexOf('Design b')).toBeLessThan(text().indexOf('Design a'))
  expect(rows().map((row) => row.findAll((node) => node.props['data-preview'] !== undefined)[0]?.props['data-preview'])).toEqual([2, 1])
  expect(text()).toContain('2 frames')
  expect(text()).toContain('1 frame')
})

it('offers a new design where there are none yet', () => {
  render(props({ designs: [] }))
  expect(text()).toContain('No designs yet')
  const offer = shown().root.find((node) => node.type === 'button' && node.children.includes('Create design'))
  expect(offer.props.disabled).toBe(false)
})

it('selects a card on a pointer click and opens it on a double click', () => {
  render(props({ designs: [summary('a'), summary('b')] }))
  act(() => rows()[1]?.props.onClick({ detail: 1 }))
  expect(rows().map((row) => row.props['aria-pressed'])).toEqual([false, true])
  expect(text()).not.toContain('All designs')
  open(1)
  expect(button('All designs')).toBeDefined()
})

it('opens a card on a click from the keyboard or a screen reader', () => {
  render(props({ designs: [summary('a')] }))
  act(() => rows()[0]?.props.onClick({ detail: 0 }))
  expect(button('All designs')).toBeDefined()
})

it('opens a design with each frame fitted to the column, and goes back to the list', () => {
  render(props({ designs: [summary('a'), { ...summary('b'), frames: [place('b'), place('c', 480)] }], bodies: held('b', 1) }))
  open(0)
  // The held body has one of the two frames; the other shows as an empty surface of its size.
  expect(shown().root.findAll((node) => node.props['data-frame'] === '')).toHaveLength(1)
  expect(shown().root.findAll((node) => node.props.style?.width === 200 && node.props.style?.height === 150)).toHaveLength(2)
  expect(text()).toContain('Frame c')
  act(() => button('All designs').props.onClick())
  expect(rows()).toHaveLength(2)
})

it('goes back to the list once the shown design leaves it', () => {
  render(props())
  open(0)
  expect(rows()).toHaveLength(0)
  render(props({ designs: [summary('a')] }))
  expect(rows()).toHaveLength(1)
})

it('asks for one body at a time, once per design and revision, and again after a reconnect', () => {
  getDesign.mockClear()
  const designs = [summary('a'), summary('b')]
  render(props({ designs }))
  render(props({ designs }))
  expect(getDesign.mock.calls).toEqual([['a']])
  render(props({ designs, bodies: held('a', 1) }))
  expect(getDesign.mock.calls.slice(1)).toEqual([['b']])
  const answered = { ...held('a', 1), b: null }
  render(props({ designs, bodies: answered }))
  render(props({ designs: [summary('a', 2), summary('b')], bodies: answered }))
  expect(getDesign.mock.calls.slice(2)).toEqual([['a']])
  render(props({ designs: [summary('a', 2), summary('b')], bodies: answered, connected: false }))
  render(props({ designs: [summary('a', 2), summary('b')], bodies: answered }))
  expect(getDesign.mock.calls.slice(3)).toEqual([['a']])
})

it('shows Undo and Redo only for a design with another version, and steps that design', () => {
  step.mockClear()
  render(props({ designs: [summary('a'), summary('b', 2, true)] }))
  open(0)
  const steps = () => shown().root.findAll((node) => node.type === 'button' && ['Undo', 'Redo'].includes(node.props['aria-label']))
  expect(steps().map((each) => [each.props['aria-label'], each.props.disabled])).toEqual([['Undo', false], ['Redo', true]])
  act(() => steps()[0]?.props.onClick())
  expect(step).toHaveBeenCalledWith('b', 'undo')
  render(props({ designs: [summary('a'), summary('b', 1, false, true)] }))
  expect(steps().map((each) => each.props.disabled)).toEqual([true, false])
})

it('says so for a body that does not read', () => {
  render(props({ designs: [summary('a')], bodies: held('a', 1, { roots: ['missing'], layers: {} }) }))
  open(0)
  expect(text()).toContain('This design could not be drawn.')
  expect(button('Edit').props.disabled).toBe(true)
})

it('opens the editor on the shown design', () => {
  render(props({ bodies: held('b', 1) }))
  open(0)
  act(() => button('Edit').props.onClick())
  expect(shown().root.findByType(DesignEditorHost).props).toMatchObject({ designId: 'b', design: summary('b') })
  act(() => shown().root.findByType(DesignEditorHost).props.onClose())
  expect(shown().root.findAllByType(DesignEditorHost)).toHaveLength(0)
})

it('removes a design only once the user confirms', () => {
  remove.mockClear()
  render(props())
  open(0)
  act(() => button('Remove design').props.onClick())
  expect(remove).not.toHaveBeenCalled()
  act(() => shown().root.findByType(ConfirmModal).props.onConfirm())
  expect(remove).toHaveBeenCalledWith('b')
  expect(shown().root.findAllByType(ConfirmModal)).toHaveLength(0)
})

it('makes a new design in this chat, shows it and opens the editor on it at once', async () => {
  createDesign.mockClear()
  listeners = []
  render(props())
  act(() => button('Create design').props.onClick())
  expect(button('Create design').props.disabled).toBe(true)
  const requestId = createDesign.mock.calls[0]?.[2] ?? ''
  // No folder named: the server puts it in this chat's project folder, if there is one.
  expect(createDesign).toHaveBeenCalledWith('dm', undefined, requestId)
  await act(async () => {
    for (const listener of [...listeners]) listener({ type: 'canvas_design_created', requestId, designId: 'c' })
  })
  expect(shown().root.findByType(DesignEditorHost).props).toMatchObject({ designId: 'c', design: undefined })
  render(props({ designs: [summary('a'), summary('b'), summary('c')] }))
  expect(rows()).toHaveLength(0)
  expect(text()).toContain('Design c')
  expect(button('Create design').props.disabled).toBe(false)
})

it('quotes a pressed layer with its design and frame, and outlines it until no layer is pressed or the chat changes', () => {
  const heading = { roots: ['h'], layers: { h: { id: 'h', kind: 'element', tag: 'h1', attrs: {}, children: ['t'] }, t: { id: 't', kind: 'text', text: 'Hi' } } }
  const next = props({ designs: [summary('a')], bodies: held('a', 1, heading) })
  render(next)
  open(0)
  const frame = () => shown().root.findByType(CanvasFrameView)
  act(() => frame().props.onSelect('h'))
  expect(onPoint).toHaveBeenCalledWith({ designId: 'a', frameId: 'a1', layerId: 'h', frameTitle: 'Frame a', label: 'Heading', text: 'Hi' })
  expect(frame().props.selectedId).toBe('h')
  // Another chat in the same panel starts on its list, with nothing picked.
  render({ ...next, chatId: 'other' })
  expect(rows()).toHaveLength(1)
  render(next)
  act(() => frame().props.onSelect(null))
  expect(frame().props.selectedId).toBeNull()
  expect(onPoint).toHaveBeenCalledTimes(1)
})

it('quotes nothing while the shown body is a revision behind the list', () => {
  onPoint.mockClear()
  const heading = { roots: ['h'], layers: { h: { id: 'h', kind: 'element', tag: 'h1', attrs: {}, children: ['t'] }, t: { id: 't', kind: 'text', text: 'Hi' } } }
  render(props({ designs: [summary('a', 2)], bodies: held('a', 1, heading) }))
  open(0)
  act(() => shown().root.findByType(CanvasFrameView).props.onSelect('h'))
  expect(onPoint).not.toHaveBeenCalled()
})
