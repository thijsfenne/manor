import type { Chat, Project, ServerMessage } from '@manor/contracts'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboxView } from '../src/components/inbox/InboxView'
import { Standing } from '../src/components/inbox/Standing'
import { activityOf, emptyWorkspace, reduce, subagentGroups, type ChatActivity, type WorkspaceState } from '../src/state'
import { useWorkspaceLists } from '../src/useWorkspaceLists'

/**
 * Which sidebar rows draw again when the workspace moves. A live row draws exactly one
 * `SessionMark` and a settled row asks for exactly one hover card, so those two count them.
 */
const drawn = vi.hoisted(() => [] as string[])
vi.mock('../src/components/inbox/SessionMark', () => ({
  SessionMark: ({ chat }: { chat: Chat }) => { drawn.push(chat.id); return null },
}))
vi.mock('../src/components/ui/useHoverCard', async (original) => {
  const real = await original<typeof import('../src/components/ui/useHoverCard')>()
  return { ...real, useHoverCard: (...args: Parameters<typeof real.useHoverCard>) => { drawn.push('settled'); return real.useHoverCard(...args) } }
})

const NOW = 1_800_000_000_000
const MINUTE = 60_000
const project: Project = { id: 'p1', name: 'Garden', icon: 'home', color: '#8A8F98', repoPaths: [], memoryScope: 'project' }
const chat = (id: string, minutesAgo: number, extra: Partial<Chat> = {}): Chat => ({
  id, projectId: project.id, kind: 'project', routineId: null, parentChatId: null, sideModel: null, sideEffort: null,
  memberIds: [], agentIds: [], title: `Plan ${id}`, createdAt: 1, lastMessageAt: NOW - minutesAgo * MINUTE, lastMessagePreview: null,
  settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null }, ...extra,
})
const directory = (chats: Chat[], projects = [project]): ServerMessage => ({ type: 'directory', projects, chats, workHandoffs: [] })
const listed = [chat('a', 1), chat('b', 2), chat('c', 3), chat('old', 9, { settledAt: NOW })]
const toolUse = (chatId: string, ts: number): ServerMessage => ({
  type: 'event', chatId,
  event: { id: `evt-${ts}`, ts, type: 'tool_use', agentId: 'single', turnId: 'turn', toolCallId: `call-${ts}`, tool: 'Read', subject: 'notes.md', targets: ['notes.md'] },
})

const agents: [] = []
const nothing = () => {}
const yes = () => true

/** The sidebar as the shell feeds it: the lists hook over the workspace, and a new open handler each time. */
function Sessions({ workspace, onOpen }: { workspace: WorkspaceState; onOpen: (chatId: string) => void }) {
  const { chatInbox } = useWorkspaceLists(workspace, false, false)
  return (
    <InboxView
      inbox={chatInbox} agents={agents} hasDirectory showChatSelection armed={null}
      onArm={nothing} onOpenChat={(chatId) => onOpen(chatId)} onDeleteChat={nothing}
      onSetSettled={yes} onSetArchived={yes} onHoldPeek={nothing}
      subagentGroups={subagentGroups(workspace)} onOpenSubagent={nothing}
    />
  )
}

let tree: ReactTestRenderer
let state: WorkspaceState
const show = (next: WorkspaceState, onOpen: (chatId: string) => void = nothing): string[] => {
  state = next
  drawn.length = 0
  act(() => tree.update(<Sessions workspace={next} onOpen={onOpen} />))
  return [...new Set(drawn)].sort()
}
const withActivity = (chatId: string, change: Partial<Pick<ChatActivity, 'unread' | 'runningTurns' | 'runStartedAt' | 'awaitingInput'>>): WorkspaceState => ({
  ...state,
  activity: { ...state.activity, [chatId]: { ...activityOf(state, chatId), ...change } },
})
const openButtons = () => tree.root.findAll((node) => node.type === 'button' && node.props['data-sidebar-section'] === 'unsettled')
const order = () => openButtons().map((node) => node.props['aria-label'])
/** What each live row's mark says, top to bottom. The mark's own fade between two states needs a browser. */
const marks = () => tree.root.findAllByType(Standing).map(({ props }) => ['waiting', 'running', 'unread'].find((name) => props[name]) ?? '')
const text = () => JSON.stringify(tree.toJSON())

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  state = reduce(emptyWorkspace, directory(listed), NOW)
  act(() => { tree = create(<Sessions workspace={state} onOpen={nothing} />) })
})
afterEach(() => {
  act(() => tree.unmount())
  vi.useRealTimers()
})

describe('sidebar rows across workspace updates', () => {
  it('draws only the row of the chat an event landed in', () => {
    expect(show(reduce(state, toolUse('a', NOW), NOW))).toEqual(['a'])
    expect(show(reduce(state, toolUse('a', NOW + 1), NOW))).toEqual(['a'])
  })

  it('draws a row again for a new title, project, helper or mark, and leaves the rest', () => {
    const renamed = listed.map((entry) => entry.id === 'b' ? { ...entry, title: 'Plant the hedge' } : entry)
    expect(show(reduce(state, directory(renamed), NOW))).toEqual(['b'])
    expect(order()).toEqual(['Open Plan a', 'Open Plant the hedge', 'Open Plan c'])

    expect(show(withActivity('b', { unread: true }))).toEqual(['b'])
    expect(marks()).toEqual(['', 'unread', ''])

    expect(show(withActivity('c', { awaitingInput: ['ask'] }))).toEqual(['c'])
    expect(marks()).toEqual(['', 'unread', 'waiting'])
    expect(show(withActivity('a', { runningTurns: ['turn'], runStartedAt: NOW }))).toEqual(['a'])
    expect(marks()).toEqual(['running', 'unread', 'waiting'])

    expect(show({ ...state, subagents: [{ id: 'child', parentChatId: 'a', title: 'Check', agentId: 'sage', turnId: 't', toolCallId: 'call', driver: 'claude', model: 'claude-sonnet-5', effort: 'high', state: 'running', startedAt: NOW, depth: 1 }] })).toEqual(['a'])
    expect(tree.root.findAllByProps({ 'aria-label': 'Collapse Plan a' }).length).toBeGreaterThan(0)

    expect(show({ ...state, projects: [{ ...project, name: 'Orchard' }] })).toEqual(['a', 'b', 'c', 'settled'])
    expect(text()).not.toContain('Garden')
  })

  it('follows a new order, and the selection', () => {
    expect(show(reduce(state, toolUse('c', NOW), NOW))).toEqual(['c'])
    expect(order()).toEqual(['Open Plan c', 'Open Plan a', 'Open Plan b'])
    // A run that starts moves its chat up without a new message.
    expect(show(withActivity('b', { runningTurns: ['turn'], runStartedAt: NOW + 1 }))).toEqual(['b'])
    expect(order()).toEqual(['Open Plan b', 'Open Plan c', 'Open Plan a'])

    show({ ...state, openChatId: 'a' })
    expect(show({ ...state, openChatId: 'c' })).toEqual(['a', 'c'])
    expect(openButtons().filter((node) => node.props['aria-current'] === 'page').map((node) => node.props['aria-label'])).toEqual(['Open Plan c'])
  })

  it('moves every age on with the clock', () => {
    expect(text()).toContain('"2m"')
    drawn.length = 0
    act(() => { vi.advanceTimersByTime(MINUTE) })
    expect([...new Set(drawn)].sort()).toEqual(['a', 'b', 'c', 'settled'])
    expect(text()).toContain('"4m"')
    expect(text()).toContain('"10m"')
  })

  it('opens through the newest handler from a row that did not draw again', () => {
    const newest = vi.fn()
    expect(show({ ...state }, newest)).toEqual([])
    act(() => openButtons()[1]!.props.onClick())
    expect(newest).toHaveBeenCalledWith('b')
  })
})
