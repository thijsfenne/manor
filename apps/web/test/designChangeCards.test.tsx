import type { ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { DesignCardProvider, DesignChangeCards } from '../src/canvas/DesignChangeCards'
import { onDesignOpenRequest, setShownDesign, takeOpenRequest } from '../src/canvas/designPanelStore'

vi.mock('../src/canvas/frameBodies', async (original) => ({
  ...await original<typeof import('../src/canvas/frameBodies')>(),
  DesignPreview: ({ design }: { design: { frames: unknown[] } }) => <div data-preview={design.frames.length} />,
}))
vi.mock('../src/canvas/FrameEditorHost', () => ({
  DesignEditorHost: ({ designId, onClose }: { designId: string; onClose: () => void }) => <div data-editing={designId} onClick={onClose} />,
}))

let view: ReactTestRenderer | undefined
afterEach(() => {
  act(() => view?.unmount())
  view = undefined
  setShownDesign('dm', null)
  takeOpenRequest('dm')
})

const place = (id: string) => ({ id: `${id}1`, title: `Frame ${id}`, x: 0, y: 0, width: 400, height: 300 })
const summary = (id: string, frames = 1) => ({ id, title: `Design ${id}`, revision: 1, undo: false, redo: false, frames: Array.from({ length: frames }, (_, index) => place(`${id}${index}`)) })
const getDesign = vi.fn((_designId: string) => true)
const getOverview = vi.fn(() => true)
const NO_BODIES = {}
const provider = (extra: Partial<ComponentProps<typeof DesignCardProvider>> = {}): Omit<ComponentProps<typeof DesignCardProvider>, 'children'> => ({
  chatId: 'dm', designs: [summary('a', 9), summary('b')], overview: null, projects: [], bodies: NO_BODIES, connected: true, getDesign, getOverview, opens: { kind: 'panel' }, ...extra,
})
const render = (props: Omit<ComponentProps<typeof DesignCardProvider>, 'children'>, designIds: readonly string[]) => act(() => {
  const tree = <DesignCardProvider {...props}><DesignChangeCards designIds={designIds} /></DesignCardProvider>
  if (view === undefined) view = create(tree)
  else view.update(tree)
})
const shown = () => {
  if (view === undefined) throw new Error('nothing rendered')
  return view
}
const text = () => JSON.stringify(shown().toJSON())
const cards = () => shown().root.findAll((node) => node.type === 'div' && node.props['data-design-card'] !== undefined)

it('shows each changed design with its picture, frame count and folder, and asks only for those bodies', () => {
  getDesign.mockClear()
  const overview = {
    designs: [{ ...summary('a', 9), chatId: 'dm', folderId: 'f1', savedAt: '' }],
    folders: [{ id: 'f1', name: 'Old name', projectId: 'p1' }],
  }
  render(provider({ overview, projects: [{ id: 'p1', name: 'Manor app' }] }), ['a'])
  expect(cards()).toHaveLength(1)
  expect(text()).toContain('Design a')
  expect(text()).toContain('9 frames')
  expect(text()).toContain('Manor app')
  expect(shown().root.findAll((node) => node.props['data-preview'] === 9)).toHaveLength(1)
  expect(getDesign.mock.calls).toEqual([['a']])
})

it('draws a design filed from another chat, asking for its body too', () => {
  getDesign.mockClear()
  const overview = { designs: [{ ...summary('x', 2), chatId: 'other', folderId: 'f1', savedAt: '' }], folders: [{ id: 'f1', name: 'Shared', projectId: null }] }
  render(provider({ overview }), ['x'])
  expect(text()).toContain('Design x')
  expect(getDesign.mock.calls).toEqual([['x']])
})

it('asks for the folders once a card shows and none are held', () => {
  getOverview.mockClear()
  render(provider(), [])
  expect(getOverview).not.toHaveBeenCalled()
  render(provider(), ['b'])
  expect(getOverview).toHaveBeenCalledTimes(1)
})

it('asks the panel to open the design, and reads Opened with a border while the panel shows it', () => {
  const opened: string[] = []
  const stop = onDesignOpenRequest((chatId) => opened.push(chatId))
  render(provider(), ['a', 'b'])
  const open = shown().root.findAll((node) => node.type === 'button' && node.children.includes('Open'))
  expect(open).toHaveLength(2)
  act(() => open[0]?.props.onClick())
  expect(opened).toEqual(['dm'])
  act(() => setShownDesign('dm', 'a'))
  expect(cards().map((card) => card.props['data-design-card'])).toEqual(['opened', 'closed'])
  expect(text()).toContain('Opened')
  expect(shown().root.findAll((node) => node.type === 'button' && node.children.includes('Open'))).toHaveLength(1)
  stop()
})

it('opens the design full screen over a chat without a Design panel, and closes back to the chat', async () => {
  const opened: string[] = []
  const stop = onDesignOpenRequest((chatId) => opened.push(chatId))
  render(provider({ opens: { kind: 'full', onSave: () => true, onRename: () => true, requestEvents: { subscribe: () => () => {} } as never } }), ['a'])
  const editor = () => shown().root.findAll((node) => node.type === 'div' && node.props['data-editing'] !== undefined)
  expect(editor()).toHaveLength(0)
  await act(async () => {
    shown().root.find((node) => node.type === 'button' && node.children.includes('Open')).props.onClick()
    await Promise.resolve()
  })
  expect(editor().map((node) => node.props['data-editing'])).toEqual(['a'])
  expect(opened).toEqual([])
  act(() => editor()[0]?.props.onClick())
  expect(editor()).toHaveLength(0)
  stop()
})

it('offers no Open where the chat has no place to edit', () => {
  render(provider({ opens: null }), ['a'])
  expect(text()).toContain('Design a')
  expect(shown().root.findAll((node) => node.type === 'button')).toHaveLength(0)
})

it('says so for a design removed since, and offers nothing to open', () => {
  render(provider({ designs: [summary('b')] }), ['a'])
  expect(text()).toContain('Removed design')
  expect(shown().root.findAll((node) => node.type === 'button')).toHaveLength(0)
})

it('stands down outside a chat that feeds it', () => {
  act(() => {
    view = create(<DesignChangeCards designIds={['a']} />)
  })
  expect(shown().toJSON()).toBeNull()
})
