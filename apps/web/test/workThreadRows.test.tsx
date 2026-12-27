import type { Chat, Project, SingleRuntime, WorkThread, WorkThreadPlan } from '@manor/contracts'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectThreadsSection } from '../src/components/inbox/ProjectThreadsSection'
import { SingleRuntimeControl } from '../src/components/SingleRuntimeControl'
import { GoalCard, WorkThreadDoor, WorkThreadStep } from '../src/components/WorkThreadRows'
import type { WorkThreadAction } from '../src/state'

const opus: SingleRuntime = { driver: 'claude', model: 'claude-opus-5-6', effort: 'medium' }
const sol: SingleRuntime = { driver: 'codex', model: 'gpt-6.1-sol', effort: 'high' }
const plan = (revision: number, count = 2, extra: Partial<WorkThreadPlan> = {}): WorkThreadPlan => ({
  revision, goal: 'Long chats open quickly.',
  items: Array.from({ length: count }, (_, index) => ({
    key: `s${index}`, title: `Session ${index}`, summary: 'What it does', after: index === 1 ? ['s0'] : [], runtime: opus,
  })),
  ...extra,
})
const thread = (id: string, extra: Partial<WorkThread>): WorkThread => ({
  id, projectId: 'p1', chatId: 'work', sourceChatId: 'room', title: 'Performance', icon: 'rocket', state: 'proposed',
  createdAt: 1, items: [], extrasSinceUser: 0, ...extra,
})

let tree: ReactTestRenderer
afterEach(() => act(() => tree.unmount()))
const words = (node = tree.root): string => node.children.map((child) => typeof child === 'string' ? child : words(child)).join(' ')
const button = (label: string) => tree.root.findAllByType('button').find((node) => words(node).trim() === label)

const show = (held: WorkThread, shown: WorkThreadPlan, sent: WorkThreadAction[] = [], pickThread = vi.fn(), openChat = vi.fn()) => {
  act(() => {
    tree = create(
      <GoalCard
        row={{ kind: 'goal_card', key: `goal:${held.id}`, thread: held, plan: shown }}
        controls={{ connected: true, runtime: { override: sol, fallback: opus, onChange: pickThread }, act: async (action) => { sent.push(action) }, onOpenChat: openChat }}
      />,
    )
  })
  return sent
}

describe('the goal card', () => {
  it('opens on the thread\'s own model and each Session\'s, and accepts exactly what was picked', async () => {
    const proposal = plan(1)
    const pickThread = vi.fn()
    const sent = show(thread('pick', { proposal }), proposal, [], pickThread)
    const pickers = tree.root.findAllByType(SingleRuntimeControl)
    expect(pickers.map((picker) => (picker.props as { override: SingleRuntime }).override)).toEqual([sol, opus, opus])
    expect(words()).toContain('After Session 0')

    act(() => (pickers[0]!.props as { onChange: (next: SingleRuntime) => void }).onChange(opus))
    expect(pickThread).toHaveBeenCalledWith(opus)
    act(() => (pickers[2]!.props as { onChange: (next: SingleRuntime) => void }).onChange(sol))
    await act(async () => button('Accept')!.props.onClick())
    expect(sent).toEqual([{ type: 'accept_work_thread', workThreadId: 'pick', revision: 1, runtime: sol, sessionRuntimes: { s0: opus, s1: sol } }])
  })

  it('offers only Reject and Accept, and names a later version', async () => {
    const proposal = plan(2)
    const sent = show(thread('again', { proposal }), proposal)
    expect(words()).toMatch(/v\s*2/)
    expect(words()).not.toMatch(/Worktree|Edit|at once|limit/)
    await act(async () => button('Reject')!.props.onClick())
    expect(sent).toEqual([{ type: 'reject_work_thread', workThreadId: 'again', revision: 2 }])
  })

  it('goes back to the project thread when Reject ends the thread, and stays when only a later version falls', async () => {
    const openChat = vi.fn()
    const first = plan(1)
    const held = thread('first', { proposal: first })
    show(held, first, [], undefined, openChat)
    await act(async () => button('Reject')!.props.onClick())
    expect(openChat).toHaveBeenCalledWith(held.sourceChatId)
    act(() => tree.unmount())
    openChat.mockClear()
    const later = plan(2)
    show(thread('later', { state: 'active', approved: plan(1), proposal: later }), later, [], undefined, openChat)
    await act(async () => button('Reject')!.props.onClick())
    expect(openChat).not.toHaveBeenCalled()
  })

  it('keeps the agreed models as text once accepted, with nothing left to press', () => {
    const approved = plan(1, 2, { acceptedAt: 5, runtime: sol })
    show(thread('done', { state: 'active', approved }), approved)
    expect(words()).toContain('Accepted')
    expect(tree.root.findAllByType('button')).toHaveLength(0)
    expect(words()).toContain('Opus')
    expect(words()).toContain('Sol')
  })

  it('folds a long plan behind Show all', () => {
    const proposal = plan(1, 8)
    show(thread('long', { proposal }), proposal)
    expect(tree.root.findAllByType('li')).toHaveLength(5)
    act(() => tree.root.findAllByType('button').find((node) => /Show all/.test(words(node)))!.props.onClick())
    expect(tree.root.findAllByType('li')).toHaveLength(8)
  })
})

describe('the other rows of a work thread', () => {
  it('opens from its row in the project thread', () => {
    const open = vi.fn()
    act(() => { tree = create(<WorkThreadDoor row={{ kind: 'work_thread_door', key: 'd', chatId: 'work', title: 'Performance', icon: 'rocket', mark: 'working', done: 1, total: 4 }} onOpen={open} />) })
    expect(words()).toContain('1/4')
    act(() => tree.root.findByType('button').props.onClick())
    expect(open).toHaveBeenCalledWith('work')
  })

  it('settles or resumes, and says why the server refused', async () => {
    const act_ = vi.fn(() => Promise.reject(new Error('A Session still runs.')))
    const controls = { connected: true, runtime: { override: opus, fallback: opus, onChange: vi.fn() }, act: act_, onOpenChat: vi.fn() }
    const held = thread('step', { state: 'active' })
    act(() => { tree = create(<WorkThreadStep row={{ kind: 'work_thread_step', key: 's', thread: held, step: 'settle' }} controls={controls} />) })
    await act(async () => { await button('Settle thread')!.props.onClick() })
    expect(act_).toHaveBeenCalledWith({ type: 'settle_work_thread', workThreadId: 'step' })
    expect(words()).toContain('A Session still runs.')
    act(() => tree.update(<WorkThreadStep key="resume" row={{ kind: 'work_thread_step', key: 's', thread: held, step: 'resume' }} controls={controls} />))
    await act(async () => { await button('Resume')!.props.onClick() })
    expect(act_).toHaveBeenLastCalledWith({ type: 'set_work_thread_stopped', workThreadId: 'step', stopped: false })
  })

  it('confirms exactly the Sessions on the card for main, and settles without them only when asked', async () => {
    const sent: WorkThreadAction[] = []
    const controls = { connected: true, runtime: { override: opus, fallback: opus, onChange: vi.fn() }, act: async (action: WorkThreadAction) => { sent.push(action) }, onOpenChat: vi.fn() }
    const landing = { into: 'main', sessions: [{ key: 'a', title: 'Less memory', mergedAt: 5 }, { key: 'b', title: 'Faster start', mergedAt: 6 }], busy: false, waits: false, action: 'Merge' as const, finished: true }
    const card = (extra: Partial<typeof landing> & { problem?: string } = {}) =>
      <WorkThreadStep row={{ kind: 'work_thread_step', key: 's', thread: thread('land', { state: 'active' }), step: 'land', landing: { ...landing, ...extra } }} controls={controls} />
    act(() => { tree = create(card()) })
    expect(words()).toMatch(/^\s*Merge into\s+main\s+Less memory\s+Faster start\s+Settle without merging\s+Merge\s*$/)
    await act(async () => { await button('Merge')!.props.onClick() })
    await act(async () => { await button('Settle without merging')!.props.onClick() })
    expect(sent).toEqual([
      { type: 'land_work_thread', workThreadId: 'land', sessions: [{ key: 'a', mergedAt: 5 }, { key: 'b', mergedAt: 6 }] },
      { type: 'settle_work_thread', workThreadId: 'land', unmerged: true },
    ])
    act(() => tree.update(card({ finished: false, problem: 'main moved on.' })))
    expect(button('Settle without merging')).toBeUndefined()
    expect(words()).toContain('main moved on.')
    act(() => tree.update(card({ waits: true })))
    expect(button('Merge')!.props.disabled).toBe(true)
    act(() => tree.update(card({ busy: true })))
    expect(button('Merging…')!.props.disabled).toBe(true)
  })

  it('hangs under its project in the left sidebar, with its count and a dot when it needs the user', () => {
    const project: Project = { id: 'p1', name: 'Garden', color: '#8A8F98', icon: 'home', memoryScope: 'project', repoPaths: [], threadChatId: 'room' }
    const chat: Chat = {
      id: 'room', projectId: 'p1', kind: 'project', routineId: null, parentChatId: null, sideModel: null, sideEffort: null, memberIds: [], botIds: [],
      title: 'Garden', createdAt: 1, lastMessageAt: 1, lastMessagePreview: null, settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null },
    }
    const open = vi.fn()
    const entry = { thread: thread('left', { state: 'active' }), chat: { ...chat, id: 'work' }, selected: true, waiting: true, done: 2, total: 5 }
    act(() => {
      tree = create(
        <ProjectThreadsSection
          rows={[{ project, chat, selected: false, unread: false, running: 0, waiting: true, lastActivityAt: 1, threads: [entry] }]}
          hasDirectory available={[]} showSelection onOpen={open}
          onCreate={() => {}} onNewProject={() => {}} onEdit={() => {}} onDelete={() => {}} onRemove={() => {}}
        />,
      )
    })
    const row = tree.root.findByProps({ 'aria-label': 'Open work thread Performance, 2 of 5 Sessions done, needs you' })
    expect(row.props['aria-current']).toBe('page')
    expect(words(row)).toContain('2/5')
    expect(row.findAllByProps({ title: 'Needs you' })).toHaveLength(1)
    act(() => row.props.onClick())
    expect(open).toHaveBeenCalledWith('work')
  })
})
