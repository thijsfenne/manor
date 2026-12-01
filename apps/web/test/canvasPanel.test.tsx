import type { ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CanvasPanel } from '../src/canvas/CanvasPanel'
import { DesignEditorHost } from '../src/canvas/FrameEditorHost'
import { requestOpenDesign, useShownDesign } from '../src/canvas/designPanelStore'
import { Select } from '../src/components/ui/Select'
import { ConfirmModal } from '../src/components/Confirm'
import type { RequestEvents } from '../src/useRequest'

vi.mock('../src/canvas/FrameEditorHost', () => ({ DesignEditorHost: () => null }))
vi.mock('../src/components/Confirm', () => ({ ConfirmModal: () => null }))
vi.mock('../src/components/ui/Select', () => ({ Select: () => null }))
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
const getOverview = vi.fn(() => true)
const canvas = { getDesign, getOverview, step, create: createDesign, remove, save, rename: vi.fn((_designId: string, _title: string) => true) }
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
  chatId: 'dm', designs: [summary('a'), summary('b')], overview: null, projects: [], bodies: NO_BODIES, connected: true, canvas, onPoint, requestEvents,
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
const host = () => shown().root.findByType(DesignEditorHost)
const hosts = () => shown().root.findAllByType(DesignEditorHost)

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

it('selects a card on a pointer click and opens it for editing in the panel on a double click', () => {
  render(props({ designs: [summary('a'), summary('b')] }))
  act(() => rows()[1]?.props.onClick({ detail: 1 }))
  expect(rows().map((row) => row.props['aria-pressed'])).toEqual([false, true])
  expect(hosts()).toHaveLength(0)
  open(1)
  expect(host().props).toMatchObject({ designId: 'a', design: summary('a') })
  expect(host().props.panel).toBeDefined()
  act(() => host().props.panel?.chrome.onBack())
  expect(rows()).toHaveLength(2)
})

it('opens a card on a click from the keyboard or a screen reader', () => {
  render(props({ designs: [summary('a')] }))
  act(() => rows()[0]?.props.onClick({ detail: 0 }))
  expect(host().props.designId).toBe('a')
})

it('goes back to the list once the open design is gone', () => {
  render(props())
  open(0)
  expect(rows()).toHaveLength(0)
  act(() => host().props.onClose())
  expect(rows()).toHaveLength(2)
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

it('steps the open design for an Undo or Redo before the first edit by hand', () => {
  step.mockClear()
  render(props())
  open(0)
  act(() => host().props.panel?.onStep('undo'))
  expect(step).toHaveBeenCalledWith('b', 'undo')
})

it('removes a design only once the user confirms', () => {
  remove.mockClear()
  render(props())
  open(0)
  act(() => host().props.panel?.chrome.onRemove())
  expect(remove).not.toHaveBeenCalled()
  act(() => shown().root.findByType(ConfirmModal).props.onConfirm())
  expect(remove).toHaveBeenCalledWith('b')
  expect(shown().root.findAllByType(ConfirmModal)).toHaveLength(0)
})

it('makes a new design in this chat and opens it in the panel at once', async () => {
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
  expect(host().props).toMatchObject({ designId: 'c', design: undefined })
  render(props({ designs: [summary('a'), summary('b'), summary('c')] }))
  expect(host().props.design).toEqual(summary('c'))
})

it('quotes a layer with the open design, and starts another chat on its list', () => {
  onPoint.mockClear()
  const next = props({ designs: [summary('a')] })
  render(next)
  open(0)
  act(() => host().props.panel?.chrome.onQuote({ frameId: 'a1', layerId: 'h', frameTitle: 'Frame a', label: 'Heading', text: 'Hi' }))
  expect(onPoint).toHaveBeenCalledWith({ designId: 'a', frameId: 'a1', layerId: 'h', frameTitle: 'Frame a', label: 'Heading', text: 'Hi' })
  render({ ...next, chatId: 'other' })
  expect(rows()).toHaveLength(1)
})

it('opens the design a card asks for, and says which design is open', () => {
  const seen: (string | null)[] = []
  function Probe() {
    seen.push(useShownDesign('dm'))
    return null
  }
  act(() => {
    view = create(<><CanvasPanel {...props()} /><Probe /></>, { createNodeMock: () => ({}) })
  })
  act(() => requestOpenDesign('dm', 'a'))
  expect(host().props.designId).toBe('a')
  expect(seen.at(-1)).toBe('a')
  act(() => host().props.panel?.chrome.onBack())
  expect(seen.at(-1)).toBeNull()
})

it('lists Recent and each folder from the overview, the folder of a project by its name', () => {
  const overview = {
    designs: [
      { ...summary('x'), chatId: null, folderId: 'f1', savedAt: '2026-12-01T10:00:00Z' },
      { ...summary('y'), chatId: 'dm', folderId: null, savedAt: '2026-12-01T09:00:00Z' },
    ],
    folders: [{ id: 'f1', name: 'Old name', projectId: 'p1' }],
  }
  getOverview.mockClear()
  render(props({ overview, projects: [{ id: 'p1', name: 'Manor app' }] }))
  expect(getOverview).toHaveBeenCalled()
  const picker = () => shown().root.findByType(Select)
  expect(picker().props.options.map((option: { label: string }) => option.label)).toEqual(['This chat', 'Recent', 'Manor app'])
  act(() => picker().props.onChange('recent'))
  expect(rows()).toHaveLength(2)
  act(() => picker().props.onChange('folder:f1'))
  expect(rows()).toHaveLength(1)
  expect(text()).toContain('Design x')
  open(0)
  expect(host().props).toMatchObject({ designId: 'x', design: overview.designs[0] })
  expect(host().props.panel?.chrome.folder).toBe('Manor app')
})
