// @vitest-environment jsdom
import { emptyWorkspace } from '@manor/client-runtime/state'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import NewChatScreen from '@/app/(tabs)/(bots,sessions,knowledge,search)/new-chat'

const mac = vi.hoisted(() => ({
  socket: 1,
  sent: [] as string[],
  createdChat: null as { chatId: string; requestId: string } | null,
  notice: null as { kind: 'error'; text: string; requestId: string } | null,
  opened: [] as string[],
}))
const nothing = vi.hoisted(() => () => undefined)

vi.mock('@/providers/WorkspaceProvider', () => {
  const createChat = (_target: unknown, _opening: unknown, _pins: unknown, requestId: string) => {
    mac.createdChat = null
    return mac.sent.push(requestId) > 0
  }
  const openChat = (id: string) => mac.opened.push(id)
  return {
    useWorkspace: () => ({
      workspace: { ...emptyWorkspace, notice: mac.notice },
      status: 'live', createdChat: mac.createdChat, createdProject: null, createChat, openChat,
      clearCreatedChat: nothing, clearCreatedProject: nothing, closeDirs: nothing, listRepoFiles: nothing,
    }),
    useWorkspaceSocket: () => mac.socket,
  }
})
vi.mock('react-native', async () => {
  const views = await import('@/test/nativeViews')
  return { ...views, KeyboardAvoidingView: views.View, ActivityIndicator: () => null, Switch: () => null }
})
vi.mock('expo-router', () => ({ router: { replace: nothing, back: nothing } }))
vi.mock('@hugeicons/react-native', () => ({ HugeiconsIcon: () => null }))
vi.mock('@/components/Text', () => import('@/test/nativeViews'))
vi.mock('@/components/TextInput', () => ({ TextInput: () => null }))
vi.mock('@/components/ConnectGate', () => ({ ConnectGate: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/Composer', () => ({
  Composer: ({ onSend, submitting }: { onSend: (text: string) => void; submitting: boolean }) => (
    <>
      <button disabled={submitting} onClick={() => onSend('Plan the week')}>Send</button>
      <button disabled={submitting} onClick={() => onSend('Plan the month')}>Send edited</button>
    </>
  ),
}))
vi.mock('@/components/customIcons', () => ({ AiBotHeadLookingIcon: null }))
vi.mock('@/components/EdgeScrim', async () => ({ ScrimScrollView: (await import('@/test/nativeViews')).View }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: () => null }))
vi.mock('@/components/GlassIconButton', () => ({ GlassIconButton: () => null }))
vi.mock('@/components/ProviderMark', () => ({ ProviderMark: () => null }))
vi.mock('@/components/RuntimeSheet', () => ({ RuntimeSheet: () => null, SingleRuntimeSheet: () => null }))
vi.mock('@/components/SectionScaffold', () => ({ ScrimFrame: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/SegmentedControl', () => ({ SegmentedControl: () => null }))
vi.mock('@/lib/bench', () => ({ useBenchScreen: nothing }))
vi.mock('@/useHostAuto', () => ({ useHostAuto: () => false }))

let root: Root
let host: HTMLElement
const draw = () => flushSync(() => root.render(<NewChatScreen />))
const press = (label: string) => {
  flushSync(() => [...host.querySelectorAll('button')].find((button) => button.textContent === label)!.click())
  draw()
}
const loseConnection = () => {
  mac.socket += 1
  draw()
}

beforeEach(() => {
  Object.assign(mac, { socket: 1, sent: [], createdChat: null, notice: null, opened: [] })
  host = document.createElement('div')
  root = createRoot(host)
  draw()
  const noProject = [...host.querySelectorAll('native-pressable')].find((row) => row.textContent === 'No project')!
  flushSync(() => noProject.dispatchEvent(new MouseEvent('click', { bubbles: true })))
})
afterEach(() => flushSync(() => root.unmount()))

it('opens the chat the Mac already made when an unchanged form is sent again', () => {
  press('Send')
  loseConnection()
  expect(host.textContent).toContain('dropped before Manor confirmed the chat')
  press('Send')
  expect(mac.sent).toHaveLength(2)
  expect(mac.sent[1]).toBe(mac.sent[0])
  mac.createdChat = { chatId: 'chat-1', requestId: mac.sent[0]! }
  draw()
  expect(mac.opened).toEqual(['chat-1'])
})

it('asks for a new chat after an edit, and after a refusal', () => {
  press('Send')
  loseConnection()
  press('Send edited')
  expect(mac.sent[1]).not.toBe(mac.sent[0])
  mac.notice = { kind: 'error', text: 'Refused.', requestId: mac.sent[1]! }
  draw()
  press('Send edited')
  expect(new Set(mac.sent).size).toBe(3)
  // The old refusal does not unlock the new request.
  expect(host.textContent).toContain('Sending…')
})
