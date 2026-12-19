import { CURRENT_CHECKOUT, HOME_PROJECT_ID, NOTCH_ROW_LIMIT, type AgentConfig, type Chat, type Project, type ServerMessage, type WorkHandoff } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { doneCount } from './notices'
import { notchStatus } from './notchStatus'
import { emptyWorkspace, reduce, type ChatActivity, type WorkspaceState } from './state'

const agent = (id: string, name: string): AgentConfig =>
  ({ id, name, color: '#8b5cf6', allowedTools: [] }) as unknown as AgentConfig

const chat = (chat: Partial<Chat> & Pick<Chat, 'id'>): Chat => ({
  projectId: 'p1',
  kind: 'project',
  routineId: null,
  parentChatId: null,
  sideModel: null,
  sideEffort: null,
  memberIds: [],
  lastMessagePreview: null,
  title: chat.id,
  createdAt: 1_000,
  lastMessageAt: 1_000,
  settledAt: null,
  agentIds: [],
  checkout: CURRENT_CHECKOUT,
  ...chat,
  archivedAt: chat.archivedAt ?? null,
})

const dm = (id: string, member: string, extra: Partial<Chat> = {}) =>
  chat({ id, kind: 'dm', projectId: null, memberIds: [member], ...extra })

const PROJECT = { id: 'p1', name: 'Website relaunch', threadChatId: 'thread' } as unknown as Project

const activity = (extra: Partial<ChatActivity>): ChatActivity =>
  ({ unread: false, runningTurns: [], runStartedAt: null, sawStart: false, awaitingInput: [], answeredInput: [], ...extra })
const running = activity({ runningTurns: ['t'], runStartedAt: 5_000 })
const asking = activity({ runningTurns: ['t'], runStartedAt: 5_000, awaitingInput: ['q'] })
const unread = activity({ unread: true })

const handoff = (extra: Partial<WorkHandoff> & { id: string }): WorkHandoff =>
  ({ sourceChatId: 'thread', projectId: 'p1', workChatId: null, acceptedAt: 1, state: 'active', title: extra.id, version: 1, createdAt: 2_000, ...extra }) as unknown as WorkHandoff

const workspace = (chats: Chat[], extra: Partial<WorkspaceState> = {}): WorkspaceState => ({
  ...emptyWorkspace,
  agents: [agent('smith', 'Smith'), agent('wren', 'Wren')],
  projects: [PROJECT],
  hasRoster: true,
  hasDirectory: true,
  chats,
  ...extra,
})

const rows = (state: WorkspaceState) =>
  notchStatus(state).groups.map((group) => [group.label, ...group.rows.map((row) => `${row.title}|${row.detail}`)])

describe('the notch status', () => {
  it('shows nothing while no chat is active', () => {
    const state = workspace([chat({ id: 'quiet' }), dm('dm_smith', 'smith')])
    expect(notchStatus(state)).toEqual({ rest: null, groups: [], more: 0 })
  })

  it('groups chats as Needs you, Working and Done, and leaves an empty group out', () => {
    const state = workspace(
      [
        chat({ id: 'c_run', title: 'Draft the plan' }),
        chat({ id: 'c_done', title: 'Summarise the call' }),
        dm('dm_smith', 'smith', { title: 'An old name' }),
      ],
      { activity: { c_run: running, c_done: unread, dm_smith: asking } },
    )
    expect(rows(state)).toEqual([
      ['Needs you', 'Smith|'],
      ['Working', 'Draft the plan|Website relaunch'],
      ['Done', 'Summarise the call|Website relaunch'],
    ])
    expect(rows(workspace([chat({ id: 'c_run', title: 'Draft the plan' })], { activity: { c_run: running } }))).toEqual([
      ['Working', 'Draft the plan|Website relaunch'],
    ])
  })

  it('counts what waits on the user before what works, and what works before what is done', () => {
    const chats = [chat({ id: 'a' }), chat({ id: 'b' }), chat({ id: 'c' }), chat({ id: 'd' })]
    expect(notchStatus(workspace(chats, { activity: { a: asking, b: running, c: running, d: unread } })).rest).toEqual({ kind: 'needs', count: 1 })
    expect(notchStatus(workspace(chats, { activity: { b: running, c: running, d: unread } })).rest).toEqual({ kind: 'working', count: 2 })
    expect(notchStatus(workspace(chats, { activity: { d: unread } })).rest).toEqual({ kind: 'done', count: 1 })
  })

  it('lists four rows in group order, newest first, and counts the rest', () => {
    const chats = ['n1', 'n2', 'w1', 'w2', 'w3', 'd1', 'd2'].map((id, index) => chat({ id, lastMessageAt: 1_000 + index }))
    const state = workspace(chats, {
      activity: {
        n1: asking, n2: { ...asking, runStartedAt: 6_000 },
        w1: running, w2: { ...running, runStartedAt: 7_000 }, w3: { ...running, runStartedAt: 6_000 },
        d1: unread, d2: unread,
      },
    })
    const status = notchStatus(state)
    expect(status.groups.map((group) => [group.id, group.rows.map((row) => row.chatId)])).toEqual([
      ['needs', ['n2', 'n1']],
      ['working', ['w2', 'w3']],
    ])
    expect(status.groups.flatMap((group) => group.rows)).toHaveLength(NOTCH_ROW_LIMIT)
    expect(status.more).toBe(3)
    expect(status.rest).toEqual({ kind: 'needs', count: 2 })
  })

  it('reads a Session from its shared status', () => {
    const session = (id: string) => chat({ id, title: `Session ${id}` })
    const state = workspace(
      [session('ready'), session('blocked'), session('background'), session('quiet'), session('confirmed'), session('unpublished')],
      {
        workHandoffs: [
          handoff({ id: 'h1', workChatId: 'ready', goalReport: { result: 'Done.' }, goalReachedAt: 5 } as never),
          handoff({ id: 'h2', workChatId: 'blocked', goalReport: { result: 'Done.' }, goalReachedAt: 5, goalConfirmedAt: 6, goalCompletion: { status: 'blocked' } } as never),
          handoff({ id: 'h3', workChatId: 'background' }),
          handoff({ id: 'h4', workChatId: 'quiet' }),
          handoff({ id: 'h5', workChatId: 'confirmed', goalReport: { result: 'Done.' }, goalReachedAt: 5, goalConfirmedAt: 6 } as never),
          handoff({ id: 'h6', workChatId: 'unpublished', goalUnpublished: {} } as never),
        ],
        backgroundWork: { background: [{ title: 'Build', kind: 'command' }] } as never,
        // A confirmed Session is settled, so even an unread answer in it stays out.
        activity: { confirmed: unread },
      },
    )
    const status = notchStatus(state)
    expect(status.rest).toEqual({ kind: 'needs', count: 3 })
    expect(status.groups.map((group) => [group.id, group.rows.map((row) => row.chatId).sort()])).toEqual([
      ['needs', ['blocked', 'ready', 'unpublished']],
      ['working', ['background']],
    ])
    expect(status.more).toBe(0)
  })

  it('opens the chat that proposed a Session, under the proposal\'s own title', () => {
    const thread = chat({ id: 'thread', title: 'Thread' })
    const proposal = handoff({ id: 'h1', acceptedAt: null, title: 'Fix the login flow' })
    const status = notchStatus(workspace([thread], { workHandoffs: [proposal] }))
    expect(status.groups).toEqual([{ id: 'needs', label: 'Needs you', rows: [{ chatId: 'thread', title: 'Fix the login flow', detail: 'Website relaunch' }] }])
    // A proposal another one replaced, or whose chat is gone, waits on nobody.
    expect(notchStatus(workspace([thread], { workHandoffs: [{ ...proposal, supersededById: 'h2' } as WorkHandoff] })).rest).toBeNull()
    expect(notchStatus(workspace([], { workHandoffs: [proposal] })).rest).toBeNull()
  })

  it('keeps settled, archived and routine chats to the notice rules', () => {
    const state = workspace(
      [
        chat({ id: 'settled', settledAt: 9 }),
        chat({ id: 'archived', archivedAt: 9 }),
        chat({ id: 'run_done', kind: 'run', projectId: null }),
        chat({ id: 'run_live', kind: 'run', projectId: null, title: 'Morning brief' }),
        chat({ id: 'side', kind: 'side', projectId: null }),
      ],
      { activity: { settled: unread, archived: unread, run_done: unread, run_live: running, side: running } },
    )
    expect(rows(state)).toEqual([['Working', 'Morning brief|Routine']])
    expect(doneCount(state)).toBe(0)
  })

  it('names a project thread by its project, a group by its members and a room without a project as No project', () => {
    const state = workspace(
      [
        chat({ id: 'thread', title: 'Thread', lastMessageAt: 4 }),
        chat({ id: 'group', kind: 'group', projectId: null, title: 'Planning', memberIds: ['smith', 'wren'], lastMessageAt: 3 }),
        chat({ id: 'home', projectId: HOME_PROJECT_ID, title: 'New chat', lastMessageAt: 2 }),
      ],
      { activity: { thread: unread, group: unread, home: unread } },
    )
    expect(rows(state)).toEqual([['Done', 'Website relaunch|', 'Planning|Smith, Wren', 'New Session|No project']])
  })

  it('agrees with the dock about Done once a watched turn ends off screen', () => {
    const turn = (state: 'running' | 'done'): ServerMessage =>
      ({ type: 'turn_state', chatId: 'c1', turnId: 't1', agentId: 'smith', state, ...(state === 'running' ? { startedAt: 100 } : {}) }) as ServerMessage
    let state = workspace([chat({ id: 'c1', title: 'One' })], { openChatId: 'other' })
    state = reduce(state, turn('running'), 100)
    expect(notchStatus(state).rest).toEqual({ kind: 'working', count: 1 })
    state = reduce(state, turn('done'), 200)
    expect(notchStatus(state).rest).toEqual({ kind: 'done', count: doneCount(state) })
  })
})
