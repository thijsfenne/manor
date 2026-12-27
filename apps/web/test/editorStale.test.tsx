import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { DesignDraft } from '../src/canvas/editor/editorModel'
import { useEditorSession, type EditorSession } from '../src/canvas/editor/useEditorSession'
import { UnansweredError } from '../src/canvas/canvasRequest'
import { SAVE_IDLE_MS, SAVE_RETRY_MS } from '../src/canvas/editor/saveQueue'

const frame = { id: 'f', title: 'Card', x: 0, y: 0, width: 400, height: 300, style: {}, tree: { roots: [], layers: {} } }
const opened = { revision: 1, frames: [frame] } as unknown as DesignDraft & { revision: number }

it('drops the changed-elsewhere notice once a save with a lost answer lands again', async () => {
  vi.useFakeTimers()
  const save = vi.fn<(draft: DesignDraft, base: number, editId: string) => Promise<number>>()
    .mockRejectedValueOnce(new UnansweredError('no answer')).mockResolvedValue(3)
  let session!: EditorSession
  function Host({ revision }: { revision: number }) {
    session = useEditorSession({ title: 'Home', onRename: () => {}, revision, opened, save })
    return null
  }
  let view!: ReturnType<typeof create>
  act(() => { view = create(<Host revision={1} />) })
  act(() => session.setFrame({ width: 500 }))
  await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_IDLE_MS) })
  // The save landed as revision 2, which only the list says.
  act(() => view.update(<Host revision={2} />))
  expect(session.stale).toBe(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_RETRY_MS) })
  act(() => view.update(<Host revision={3} />))
  expect(session.stale).toBe(false)
  act(() => view.unmount())
  vi.useRealTimers()
})
