// @vitest-environment jsdom
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { useChatDialogs } from '../src/useChatDialogs'

let dialogs: ReturnType<typeof useChatDialogs>
let view: ReactTestRenderer
const mayLandRef = { current: (_requestId: string) => true }
const createChat = vi.fn((..._args: unknown[]) => true)
const nothing = () => {}
const requestEvents = { subscribe: () => nothing }
const PROJECTS = [{ id: 'project_1' }]

function Harness() {
  dialogs = useChatDialogs({
    dismissNotice: nothing, createChat: createChat as never, requestEvents, mayLandRef, pendingChatId: null, openChatId: 'chat_1',
    notice: null, projects: PROJECTS, bots: [], singleDefault: { driver: 'claude', model: 'claude-opus-5-5', effort: 'high' } as never,
    stageChatId: 'chat_1', stageHasRows: true, showChatRef: { current: nothing }, restorePageContextsRef: { current: nothing },
  })
  return null
}

afterEach(() => { act(() => view.unmount()); createChat.mockClear() })

it('lets a new chat take the stage only while its draft is still there', () => {
  act(() => { view = create(<Harness />) })
  expect(mayLandRef.current('someone-elses')).toBe(true)
  act(() => dialogs.beginDraft({ kind: 'project', projectId: 'project_1' }))
  act(() => { dialogs.submitDraft('Plan the week', { images: [], files: [], documents: [] }, []) })
  const requestId = createChat.mock.calls[0]![4] as string
  expect(mayLandRef.current(requestId)).toBe(true)
  // The user opened another chat before the server answered.
  act(() => dialogs.clearDraft())
  expect(mayLandRef.current(requestId)).toBe(false)
})
