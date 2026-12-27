import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { DesignEditorHost } from '../src/canvas/FrameEditorHost'

const session = vi.hoisted(() => ({ opened: [] as number[], editingText: 'layer' as string | null }))
vi.mock('@manor/canvas', async (original) => ({ ...(await original<object>()), parseDesignBody: () => ({ frames: [] }) }))
vi.mock('../src/canvas/editor/useEditorSession', () => ({
  useEditorSession: ({ opened, revision }: { opened: { revision: number }; revision: number }) => {
    session.opened.push(opened.revision)
    return { stale: revision !== opened.revision, touched: false, editingText: session.editingText, saveState: { state: 'saved' } }
  },
}))
vi.mock('../src/canvas/editor/CanvasEditor', () => ({ CanvasEditor: () => null }))

it('waits with a newer revision while a text layer is being typed in', () => {
  const nothing = () => {}
  const host = (revision: number) => (
    <DesignEditorHost designId="d" design={{ id: 'd', title: 'Home', revision } as never} held={{ revision } as never}
      onSave={() => true} onRename={() => true} requestEvents={{ subscribe: () => nothing }} onClose={nothing} />
  )
  let view!: ReturnType<typeof create>
  act(() => { view = create(host(1)) })
  act(() => view.update(host(2)))
  expect(session.opened.at(-1)).toBe(1)
  session.editingText = null
  act(() => view.update(host(2)))
  expect(session.opened.at(-1)).toBe(2)
  act(() => view.unmount())
})
