import type { Chat, Project, SingleRuntime, ThreadEvent, WorkHandoff, Track, TrackItem, TrackPlan } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { notchStatus } from './notchStatus'
import { eventNotices } from './notices'
import { groupedOverview, matchEntry, sectionCount, type GroupedOverview, type SessionEntry } from './sessionGroups'
import { projectThreadFeed, type Row } from './transcriptState'
import { emptyWorkspace, reduce, type WorkspaceState } from './workspaceState'
import { inbox, projectSessionOverview, projectThreads, sessionsDot, sessionThreadOf, waitingOnYou } from './workspaceSelectors'
import { decideGoal, pickGoalRuntime, planAfter, readGoalDraft, runningTrack, shownPlan, withTracks, type TrackAction } from './tracks'

const opus: SingleRuntime = { driver: 'claude', model: 'claude-opus-5-6', effort: 'medium' }
const project: Project = { id: 'p1', name: 'Garden', icon: 'home', color: '#8A8F98', repoPaths: [], memoryScope: 'project', threadChatId: 'room' }
const chat = (id: string, extra: Partial<Chat> = {}): Chat => ({
  id, projectId: project.id, kind: 'project', routineId: null, parentChatId: null, sideModel: null, sideEffort: null,
  memberIds: [], botIds: [], title: id, createdAt: 1, lastMessageAt: 1, lastMessagePreview: null,
  settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null }, mode: 'single', singleDriver: 'claude', ...extra,
})
const handoff = (id: string, extra: Partial<WorkHandoff> = {}): WorkHandoff => ({
  id: `h:${id}`, sourceChatId: 'work', sourceTurnId: 't', workChatId: id, projectId: project.id, projectName: project.name,
  title: id, leadBotId: 'manor-single', leadBotName: 'Manor', supportingBotIds: [], supportingBotNames: [],
  acceptedAt: 1, state: 'active', result: null, resultAt: null, version: 1, createdAt: 1, ...extra,
})
const item = (key: string, extra: Partial<TrackItem> = {}): TrackItem => ({
  key, title: key, summary: '', after: [], runtime: opus, origin: 'plan', state: 'planned', attempt: 1, ...extra,
})
const started = (key: string): TrackItem => item(key, { state: 'started', handoffId: `h:${key}` })
const plan = (revision: number, keys: string[]): TrackPlan => ({ revision, goal: 'Make it quick.', items: keys.map((key) => item(key)) })
const track = (extra: Partial<Track> = {}): Track => ({
  id: 'wt', projectId: project.id, chatId: 'work', sourceChatId: 'room', title: 'Performance', icon: 'rocket', state: 'active',
  createdAt: 1, approved: plan(1, ['a', 'b', 'c']), items: [], extrasSinceUser: 0, ...extra,
})

const reached = { goalReachedAt: 3, goalReport: { result: 'Done.' } }
const confirmed = { ...reached, goalConfirmedAt: 4, goalCompletion: { status: 'complete' as const, operation: 'none' as const, repos: [] } }

interface Setup { tracks?: Track[]; chats?: Chat[]; handoffs?: WorkHandoff[]; running?: string[]; asking?: string[] }

function workspace({ tracks = [track()], chats = [], handoffs = [], running = [], asking = [] }: Setup): WorkspaceState {
  const state = reduce(emptyWorkspace, {
    type: 'directory', projects: [project], chats: [chat('room'), chat('work', { title: 'Performance' }), ...chats],
    workHandoffs: handoffs, tracks, awaitingInput: Object.fromEntries(asking.map((id) => [id, [`ask:${id}`]])),
  })
  return running.reduce((next, id) => reduce(next, { type: 'turn_state', chatId: id, turnId: `turn:${id}`, botId: 'manor-single', state: 'running', startedAt: 1 }), state)
}

const name = (entry: SessionEntry): string => entry.kind === 'group'
  ? `[${entry.group.title}: ${entry.group.children.map((row) => `${row.title}=${row.state}`).join(', ')}]${entry.from === undefined ? '' : ` (${entry.from.title})`}`
  : `${entry.row.title}=${entry.row.state}${entry.from === undefined ? '' : ` (${entry.from.title})`}`
const places = (grouped: GroupedOverview) =>
  Object.fromEntries(Object.entries(grouped).flatMap(([id, entries]) => entries.length === 0 ? [] : [[id, entries.map(name)]]))
const placed = (setup: Setup) => places(groupedOverview(projectSessionOverview(workspace(setup), 'room')))

describe('where a Track stands in the project lists', () => {
  const three = [started('a'), started('b'), started('c')]
  const chats = [chat('a'), chat('b'), chat('c')]
  const handoffs = [handoff('a'), handoff('b'), handoff('c')]

  it('keeps the whole group in Working in the plan order while one runs, and lifts out who needs the user', () => {
    const setup = { tracks: [track({ items: [...three, item('d')] })], chats, handoffs: [handoff('a', reached), handoff('b'), handoff('c')], running: ['b', 'c'], asking: ['c'] }
    expect(placed(setup)).toEqual({
      waiting: expect.arrayContaining(['a=ready (Performance)', 'c=question (Performance)']),
      working: ['[Performance: a=ready, b=working, c=question, d=planned]'],
    })
    const grouped = groupedOverview(projectSessionOverview(workspace(setup), 'room'))
    expect(sectionCount('waiting', grouped.waiting)).toBe(2)
    expect(sectionCount('working', grouped.working)).toBe(1)
    expect(grouped.waiting.every((entry) => entry.kind === 'session' && entry.from?.icon === 'rocket')).toBe(true)
  })

  it('moves the whole group to Needs you once nothing runs, without rows beside it', () => {
    const setup = { tracks: [track({ items: [item('d'), ...three] })], chats, handoffs: [handoff('a', confirmed), handoff('b', reached), handoff('c', reached)] }
    expect(placed(setup)).toEqual({ waiting: ['[Performance: b=ready, c=ready, d=planned, a=done]'] })
    expect(sectionCount('waiting', groupedOverview(projectSessionOverview(workspace(setup), 'room')).waiting)).toBe(2)
  })

  it('stands in Needs you with its plan while the goal awaits approval, and leaves when it is rejected', () => {
    const waits = { state: 'proposed' as const, approved: undefined, proposal: plan(1, ['a', 'b']) }
    expect(placed({ tracks: [track(waits)] })).toEqual({ waiting: ['[Performance: a=planned, b=planned]'] })
    expect(placed({ tracks: [track({ ...waits, state: 'rejected' })] })).toEqual({})
  })

  it('lifts a new version out while the approved Sessions carry on', () => {
    expect(placed({ tracks: [track({ items: [started('a')], proposal: plan(2, ['a', 'z']) })], chats: [chat('a')], handoffs: [handoff('a')], running: ['a'] }))
      .toEqual({ waiting: ['Performance=goal (Performance)'], working: ['[Performance: a=working]'] })
  })

  it('stands in Waiting while its Sessions only wait', () => {
    const held = item('b', { held: { reason: 'limit', at: 1 } })
    expect(placed({ tracks: [track({ items: [started('a'), held, item('c')] })], chats: [chat('a')], handoffs: [handoff('a', confirmed)] }))
      .toEqual({ background: ['[Performance: c=planned, b=waiting, a=done]'] })
  })

  it('asks the user when the Track is stuck or a Session did not start', () => {
    expect(placed({ tracks: [track({ items: [item('a')], stuckAt: 5 })] })).toEqual({ waiting: ['[Performance: a=planned]'] })
    expect(placed({ tracks: [track({ items: [item('a', { state: 'failed', error: 'No worktree' })] })] })).toEqual({ waiting: ['[Performance: a=failed]'] })
  })

  it('stays in view with every Session done until the user settles it', () => {
    const setup = { tracks: [track({ items: [started('a'), item('b', { state: 'dropped' })] })], chats: [chat('a')], handoffs: [handoff('a', confirmed)] }
    expect(placed(setup)).toEqual({ working: ['[Performance: a=done, b=dropped]'] })
    expect(placed({ ...setup, tracks: [{ ...setup.tracks[0]!, state: 'settled', settledAt: 9 }] })).toEqual({ settled: ['[Performance: a=done, b=dropped]'] })
  })

  it('counts confirmed and dropped Sessions out of all, an extra one at once', () => {
    const setup = (extra: TrackItem[]) => workspace({ tracks: [track({ items: [started('a'), started('b'), item('c', { state: 'dropped' }), ...extra] })], chats, handoffs: [handoff('a', confirmed), handoff('b')], running: ['b'] })
    expect(projectThreads(setup([]))[0]?.tracks).toMatchObject([{ done: 2, total: 3, waiting: false }])
    expect(projectThreads(setup([item('d', { origin: 'extra' })]))[0]?.tracks).toMatchObject([{ done: 2, total: 4, waiting: false }])
  })

  it('counts a Session the user put away unconfirmed as dropped', () => {
    const [entry] = groupedOverview(projectSessionOverview(workspace({
      tracks: [track({ items: [started('a')] })], chats: [chat('a', { settledAt: 5 })], handoffs: [handoff('a', { state: 'settled' })],
    }), 'room')).working
    expect(entry).toMatchObject({ kind: 'group', group: { done: 1, total: 1, children: [{ state: 'dropped' }] } })
  })
})

describe('a Session with follow-ups', () => {
  const from = (id: string) => ({ fromSession: { chatId: id, title: id } })
  const chats = [chat('head', { createdAt: 1 }), chat('one', { createdAt: 2 }), chat('two', { createdAt: 3 })]
  const own = (id: string, extra: Partial<WorkHandoff> = {}) => handoff(id, { sourceChatId: 'room', ...extra })
  const base = { tracks: [], chats }

  it('heads a group with the same placement rules', () => {
    const handoffs = [own('head'), own('one', from('head')), own('two', { ...from('one'), ...reached })]
    expect(placed({ ...base, handoffs, running: ['one'] })).toEqual({ waiting: ['two=ready (head)'], working: ['[head: one=working, two=ready]'] })
    expect(placed({ ...base, handoffs })).toEqual({ waiting: ['[head: two=ready, one=idle]'] })
    const done = [own('head', confirmed), own('one', { ...from('head'), ...confirmed }), own('two', { ...from('head'), ...confirmed })]
    expect(placed({ ...base, handoffs: done })).toEqual({ settled: ['[head: one=done, two=done]'] })
  })

  describe('with a settled source', () => {
    const settled = (id: string, extra: Partial<WorkHandoff> = {}) => own(id, { ...extra, state: 'settled' })
    const chain = (head: WorkHandoff, one: WorkHandoff, two: WorkHandoff) => ({ ...base, handoffs: [head, one, two] })

    it('leaves the source in Settled and gives each open Session its own row in its own section', () => {
      const setup = { ...chain(settled('head'), own('one', from('head')), own('two', { ...from('head'), ...reached })), running: ['one'] }
      expect(placed(setup)).toEqual({ working: ['one=working (From head)'], waiting: ['two=ready (From head)'], settled: ['head=done'] })
      const grouped = groupedOverview(projectSessionOverview(workspace(setup), 'room'))
      expect([sectionCount('working', grouped.working), sectionCount('waiting', grouped.waiting), sectionCount('settled', grouped.settled)]).toEqual([1, 1, 1])
      expect(matchEntry(grouped.working[0]!, 'one')).toBe(grouped.working[0])
      expect(matchEntry(grouped.settled[0]!, 'one')).toBeNull()
    })

    it('counts a confirmed source as settled', () => {
      expect(placed(chain(own('head', confirmed), own('one', from('head')), own('two', { ...from('head'), ...confirmed }))))
        .toEqual({ working: ['one=idle (From head)'], settled: ['[head: two=done]'] })
    })

    it('puts them back together when the source is unsettled or the last one settles', () => {
      const one = own('one', from('head'))
      const two = settled('two', from('head'))
      expect(placed(chain(settled('head'), one, two))).toEqual({ working: ['one=idle (From head)'], settled: ['[head: two=done]'] })
      expect(placed(chain(own('head'), one, two))).toEqual({ working: ['[head: one=idle, two=done]'] })
      expect(placed(chain(settled('head'), settled('one', from('head')), two))).toEqual({ settled: ['[head: one=done, two=done]'] })
    })

    it('follows a chain up to the first open Session', () => {
      const one = from('head')
      const two = from('one')
      expect(placed(chain(settled('head'), settled('one', one), own('two', two)))).toEqual({ working: ['two=idle (From one)'], settled: ['[head: one=done]'] })
      expect(placed(chain(settled('head'), own('one', one), own('two', two)))).toEqual({ working: ['[one: two=idle] (From head)'], settled: ['head=done'] })
      expect(placed(chain(settled('head'), own('one', one), settled('two', two)))).toEqual({ working: ['[one: two=done] (From head)'], settled: ['head=done'] })
      const asks = { ...chain(settled('head'), own('one', one), own('two', two)), running: ['two'], asking: ['one'] }
      expect(placed(asks)).toEqual({ waiting: ['one=question (From head)'], working: ['[one: two=working] (From head)'], settled: ['head=done'] })
      // The group stays whole while its head is open, whatever settled in between.
      expect(placed(chain(own('head'), settled('one', one), own('two', two)))).toEqual({ working: ['[head: two=idle, one=done]'] })
    })

    it('names no source that is archived or deleted', () => {
      const handoffs = [settled('head'), own('one', from('head'))]
      expect(placed({ ...base, chats: [chat('head', { settledAt: 5, archivedAt: 6 }), chat('one')], handoffs })).toEqual({ working: ['one=idle'] })
      expect(placed({ ...base, chats: [chat('one')], handoffs: handoffs.slice(1) })).toEqual({ working: ['one=idle'] })
    })

    it('names it on a proposal that still waits for Accept', () => {
      const proposal = own('later', { ...from('head'), workChatId: null, acceptedAt: null })
      expect(placed({ ...base, chats: [chat('head')], handoffs: [settled('head'), proposal] }))
        .toEqual({ waiting: ['later=proposed (From head)'], settled: ['head=done'] })
    })
  })

  it('lists a follow-up that waits for Accept under its head', () => {
    const proposal = own('later', { ...from('head'), workChatId: null, acceptedAt: null })
    expect(placed({ ...base, chats: [chat('head')], handoffs: [own('head'), proposal], running: ['head'] }))
      .toEqual({ waiting: ['later=proposed (head)'], working: ['[head: later=proposed]'] })
  })

  it('gives no row a head when two Sessions name each other', () => {
    expect(placed({ ...base, chats: chats.slice(1), handoffs: [own('one', from('two')), own('two', from('one'))] }).working).toHaveLength(2)
  })

  it('finds a child by its title and keeps its head', () => {
    const [entry] = groupedOverview(projectSessionOverview(workspace({ ...base, handoffs: [own('head'), own('one', from('head')), own('two', from('head'))], running: ['one'] }), 'room')).working
    expect(name(matchEntry(entry!, 'two')!)).toBe('[head: two=idle]')
    expect(matchEntry(entry!, 'head')).toBe(entry)
    expect(matchEntry(entry!, 'nothing')).toBeNull()
  })
})

describe('a Track and the other lists', () => {
  const setup = { tracks: [track({ items: [started('a'), item('b')] })], chats: [chat('a')], handoffs: [handoff('a')] }

  it('hangs under its project and stays out of the inbox, like its Sessions', () => {
    const state = workspace(setup)
    expect(inbox(state, { hideThreadSessions: true }).unsettled).toEqual([])
    expect(projectThreads(state)[0]?.tracks.map((row) => row.track.title)).toEqual(['Performance'])
    expect(projectThreads(workspace({ ...setup, tracks: [{ ...setup.tracks[0]!, state: 'settled' }] }))[0]?.tracks).toEqual([])
    expect(sessionThreadOf(state, 'a')?.threadChatId).toBe('work')
  })

  it('shows its own Sessions in the usual sections inside the Track', () => {
    const state = workspace({ ...setup, running: ['a'] })
    expect(places(groupedOverview(projectSessionOverview(state, 'work')))).toEqual({ working: ['a=working'], background: ['b=planned'] })
    const goal = workspace({ tracks: [track({ state: 'proposed', approved: undefined, proposal: plan(1, ['a', 'b']) })] })
    expect(projectSessionOverview(goal, 'work').waiting).toMatchObject([{ key: 'goal:wt', title: 'Performance', line: 'Approve the goal to start 2 Sessions.' }])
  })

  it('reaches the project row, the phone button and the notch when something needs the user', () => {
    const state = workspace({ ...setup, handoffs: [handoff('a', reached)] })
    expect(projectThreads(state)[0]).toMatchObject({ waiting: true, tracks: [{ waiting: true }] })
    expect(sessionsDot(projectSessionOverview(state, 'room'))).toBe('waiting')
    expect(waitingOnYou(projectSessionOverview(state, 'room'))).toBe(1)
    const goal = workspace({ tracks: [track({ state: 'proposed', approved: undefined, proposal: plan(1, ['a']) })] })
    expect(notchStatus(goal).groups).toMatchObject([{ id: 'needs', rows: [{ chatId: 'work', title: 'Performance' }] }])
  })

  it('announces a goal that starts to wait once per version', () => {
    const goal = (revision: number) => workspace({ tracks: [track({ proposal: plan(revision, ['a']) })] })
    const news = (before: WorkspaceState, after: WorkspaceState) =>
      eventNotices({ ...before, relight: null }, after, { type: 'directory', projects: [], chats: [], workHandoffs: [] }, 0).map((notice) => notice.key)
    expect(news(workspace({}), goal(1))).toEqual(['goal:wt:1'])
    expect(news(goal(1), goal(1))).toEqual([])
    expect(news(goal(1), goal(2))).toEqual(['goal:wt:2'])
  })
})

describe('the rows of a Track', () => {
  const note = (id: string, track: NonNullable<Extract<ThreadEvent, { type: 'system_note' }>['track']>): Row => ({
    kind: 'event', key: id, event: { id, turnId: 't', ts: 1, type: 'system_note', kind: 'info', text: id, track },
  })
  const rows = [note('v1', { id: 'wt', as: 'card', revision: 1 }), note('said', { id: 'wt', as: 'line' }), note('v2', { id: 'wt', as: 'card', revision: 2 })]

  it('draws only the newest version of the goal card, and none of the lines Manor keeps for the Track', () => {
    const state = workspace({ tracks: [track({ proposal: plan(2, ['a']) })] })
    expect(withTracks(rows, state, 'work').map((row) => row.key)).toEqual(['goal:wt'])
    // Rejecting the new version brings the approved card back.
    expect(withTracks(rows, workspace({}), 'work').map((row) => row.key)).toEqual(['goal:wt'])
  })

  it('offers to settle only when every Session is confirmed or dropped, and to resume after Stop', () => {
    const last = (extra: Partial<Track>) => withTracks([], workspace({
      tracks: [track({ items: [started('a'), item('b', { state: 'dropped' })], ...extra })], chats: [chat('a')], handoffs: [handoff('a', confirmed)],
    }), 'work').at(-1)
    expect(last({})).toMatchObject({ kind: 'track_step', step: 'settle' })
    expect(last({ stoppedAt: 5 })).toMatchObject({ step: 'resume' })
    expect(last({ proposal: plan(2, ['z']) })).toBeUndefined()
    expect(last({ items: [started('a'), item('b')] })).toBeUndefined()
    expect(last({ state: 'settled' })).toBeUndefined()
  })

  it('keeps that step below everything else in the feed', () => {
    const step: Row = { kind: 'track_step', key: 'step:wt', track: track(), step: 'settle' }
    const feed = projectThreadFeed([step, note('said', { id: 'wt', as: 'line' })])
    expect(feed.at(-1)).toBe(step)
  })

  it('shows the Track in the project thread with its count, until it is rejected', () => {
    const door = [note('door', { id: 'wt', as: 'door' })]
    const state = { tracks: [track({ items: [started('a'), item('b')] })], chats: [chat('a')], handoffs: [handoff('a', confirmed)] }
    expect(withTracks(door, workspace(state), 'room')).toMatchObject([{ kind: 'track_door', chatId: 'work', title: 'Performance', done: 1, total: 2 }])
    expect(withTracks(door, workspace({ tracks: [track({ state: 'rejected' })] }), 'room')).toEqual([])
  })
})

describe('an order the Track changed', () => {
  it('shows on the rows of the planned Sessions, without a new goal card', () => {
    const rows = (after: string[]) => projectSessionOverview(workspace({
      tracks: [track({ items: [started('a'), item('b', { after }), item('c', { after: ['b'] })] })], chats: [chat('a')], handoffs: [handoff('a')], running: ['a'],
    }), 'room').tracks[0]?.rows.map((row) => row.line)
    expect(rows([])?.slice(1)).toEqual(['Planned', 'After b'])
    expect(rows(['a'])?.slice(1)).toEqual(['After a', 'After b'])
  })
})

describe('Stop in a Track', () => {
  it('is there while a Session works or still has to start, not for one that rests', () => {
    const stops = (setup: Setup) => runningTrack(workspace({ chats: [chat('a')], handoffs: [handoff('a')], ...setup }), 'work') !== undefined
    const a = started('a')
    expect(stops({ tracks: [track({ items: [a] })], running: ['a'] })).toBe(true)
    expect(stops({ tracks: [track({ items: [a] })] })).toBe(false)
    expect(stops({ tracks: [track({ items: [a, item('b')] })] })).toBe(true)
    expect(stops({ tracks: [track({ items: [a, item('b')], stoppedAt: 2 })], running: ['a'] })).toBe(false)
  })
})

describe('the goal card', () => {
  it('folds a long plan and names what a Session waits for', () => {
    const items = (count: number) => plan(1, Array.from({ length: count }, (_, index) => `s${index}`)).items
    expect(shownPlan(items(6), false)).toHaveLength(6)
    expect(shownPlan(items(7), false)).toHaveLength(5)
    expect(shownPlan(items(7), true)).toHaveLength(7)
    const own = plan(1, ['a', 'b'])
    expect(planAfter({ ...own.items[1]!, after: ['a'] }, track(), own)).toBe('After a')
    expect(planAfter(own.items[0]!, track(), own)).toBeUndefined()
  })

  it('sends the models on the card and accepts once', async () => {
    const card = { track: track({ id: 'pick', state: 'proposed' }), plan: plan(1, ['a', 'b']) }
    const terra: SingleRuntime = { driver: 'codex', model: 'gpt-6.1-terra', effort: 'high' }
    pickGoalRuntime('pick', 1, 'b', terra)
    const sent: TrackAction[] = []
    const act = async (action: TrackAction) => { sent.push(action) }
    const both = await Promise.all([decideGoal(card, { accept: terra }, act), decideGoal(card, { accept: terra }, act)])
    expect(both).toEqual([true, false])
    expect(sent).toEqual([{ type: 'accept_track', trackId: 'pick', revision: 1, runtime: terra, sessionRuntimes: { a: opus, b: terra } }])
    expect(readGoalDraft('pick', 2).runtimes).toEqual({})
  })

  it('keeps a refusal on the card and lets the user try again', async () => {
    const card = { track: track({ id: 'refused' }), plan: plan(1, ['a']) }
    await decideGoal(card, 'reject', () => Promise.reject(new Error('This goal changed.')))
    expect(readGoalDraft('refused', 1)).toMatchObject({ busy: null, error: 'This goal changed.' })
    expect(await decideGoal(card, 'reject', async () => undefined)).toBe(true)
  })
})

describe('a Track on its own branch', () => {
  const branch = { name: 'manor/0a1b2c3d', into: 'main' }
  const merge = (status: 'complete' | 'pending' | 'blocked' = 'complete'): Partial<WorkHandoff> => ({
    ...reached, goalConfirmedAt: 4,
    goalCompletion: {
      status, operation: 'merge' as const, ...(status === 'complete' ? { completedAt: 5 } : {}),
      repos: [{ path: '/w/a', branch: 'manor/11111111', before: 'b', tree: 't', files: ['a.md'], mergeInto: branch.name }],
    },
  })
  const setup = (extra: Partial<Track> = {}, handoffs = [handoff('a', merge()), handoff('b', merge())]) =>
    workspace({ tracks: [track({ branch, items: [started('a'), started('b')], ...extra })], chats: [chat('a'), chat('b')], handoffs })
  const step = (state: WorkspaceState) => withTracks([], state, 'work').at(-1)
  const lists = (state: WorkspaceState) => places(groupedOverview(projectSessionOverview(state, 'room')))

  it('shows a merged Session as In Track and offers the step to main, with the user on turn once all are done', () => {
    const state = setup()
    expect(lists(state)).toEqual({ waiting: ['[Performance: a=merged, b=merged]'] })
    expect(projectSessionOverview(state, 'work').settled.map((row) => row.line)).toEqual(['In Track', 'In Track'])
    expect(projectThreads(state)[0]).toMatchObject({ waiting: true, tracks: [{ done: 2, total: 2, waiting: true }] })
    expect(step(state)).toMatchObject({ step: 'land', landing: { into: 'main', busy: false, finished: true, sessions: [{ key: 'a' }, { key: 'b' }] } })
  })

  it('leaves the user alone midway, but keeps the step there for an urgent one', () => {
    const state = setup({}, [handoff('a', merge()), handoff('b')])
    expect(waitingOnYou(projectSessionOverview(state, 'room'))).toBe(0)
    expect(step(state)).toMatchObject({ step: 'land', landing: { finished: false, sessions: [{ key: 'a' }] } })
  })

  it('has only what is new on the card after a step, and settles once nothing waits', () => {
    expect(step(setup({ landed: { a: 5 } }))).toMatchObject({ landing: { sessions: [{ key: 'b' }] } })
    const state = setup({ landed: { a: 5, b: 5 } })
    expect(step(state)).toMatchObject({ step: 'settle' })
    expect(lists(state)).toEqual({ working: ['[Performance: a=done, b=done]'] })
  })

  it('says what it does while it merges, and why it stopped', () => {
    const landing = { step: 'main' as const, state: 'pending' as const, keys: ['a', 'b'] }
    expect(step(setup({ landing }))).toMatchObject({ landing: { busy: true } })
    const stopped = setup({ landing: { ...landing, state: 'blocked', message: 'main moved on.' } })
    expect(step(stopped)).toMatchObject({ landing: { busy: false, problem: 'main moved on.' } })
    const directory = { type: 'directory' as const, projects: [], chats: [], workHandoffs: [], tracks: [], awaitingInput: {} }
    expect(eventNotices(setup({ landing }), stopped, directory, 9)).toMatchObject([{ kind: 'ready', title: 'Commit needs you', chatId: 'work' }])
    expect(eventNotices(setup({}, [handoff('a', merge()), handoff('b', merge('pending'))]), setup(), directory, 9)).toMatchObject([{ title: 'Ready for main', chatId: 'work' }])
  })

  it('shows no card for main while the final check still has to finish, but keeps one midway', () => {
    const check = item('check', { check: true })
    const late = (b: WorkHandoff, extra: Partial<Track> = {}) => step(setup({ items: [started('a'), started('b'), check], ...extra }, [handoff('a', merge()), b]))
    expect(late(handoff('b'))).toMatchObject({ step: 'land', landing: { action: 'Merge' } })
    expect(late(handoff('b', merge()))).toBeUndefined()
    // Manor takes main in for the check: still nothing to press. Once that stops, there is.
    const landing = { step: 'check' as const, state: 'pending' as const, keys: [] }
    expect(late(handoff('b', merge()), { landing })).toBeUndefined()
    expect(late(handoff('b', merge()), { landing: { ...landing, state: 'blocked', message: 'A conflict.' } })).toMatchObject({ landing: { action: 'Try again', problem: 'A conflict.' } })
    // A step confirmed midway stays in sight when the last Session ends under it.
    expect(late(handoff('b', merge()), { landing: { step: 'main', state: 'pending', keys: ['a'] } })).toMatchObject({ landing: { busy: true } })
  })

  it('brings the card back when the final check is over, however it ended', () => {
    const ended = (check: Partial<TrackItem>, held: { handoff?: Partial<WorkHandoff>; settledAt?: number } = {}) => step(workspace({
      tracks: [track({ branch, items: [started('a'), item('check', { check: true, ...check })] })],
      chats: [chat('a'), chat('check', held.settledAt === undefined ? {} : { settledAt: held.settledAt })],
      handoffs: [handoff('a', merge()), ...(held.handoff === undefined ? [] : [handoff('check', held.handoff)])],
    }))
    const run = { state: 'started' as const, handoffId: 'h:check' }
    expect(ended(run, { handoff: {} })).toBeUndefined()
    expect(ended(run, { handoff: confirmed })).toMatchObject({ landing: { action: 'Merge', busy: false, finished: true } })
    // Settled by the user before it was done: they can merge, or settle the Track without.
    expect(ended(run, { handoff: {}, settledAt: 6 })).toMatchObject({ landing: { action: 'Merge', busy: false, finished: true } })
    expect(ended({ state: 'failed' })).toMatchObject({ landing: { action: 'Merge', busy: false } })
  })

  it('waits midway too when it holds work from after an earlier check', () => {
    const checked = item('check', { check: true, state: 'started', handoffId: 'h:check' })
    const again = item('check-2', { check: true })
    const midway = (acceptedAt: number) => step(workspace({
      tracks: [track({ branch, landed: { a: 1 }, items: [started('a'), checked, started('b'), again] })], chats: [chat('a'), chat('check'), chat('b')],
      handoffs: [handoff('a', merge()), handoff('check', { ...confirmed, acceptedAt }), handoff('b')],
    }))
    // a merged again at 5: the check that began at 4 has not seen that, the one at 6 has.
    expect(midway(4)).toBeUndefined()
    expect(midway(6)).toMatchObject({ step: 'land', landing: { action: 'Merge' } })
    // The only Session checked itself, and work that joined later merged while more is under way.
    const joined = (a: Partial<WorkHandoff>) => step(workspace({
      tracks: [track({ branch, landed: { a: 1 }, items: [{ ...started('a'), checksAll: true }, started('b'), started('c'), again] })], chats: [chat('a'), chat('b'), chat('c')],
      handoffs: [handoff('a', a), handoff('b', merge()), handoff('c')],
    }))
    const goalCompletion = merge().goalCompletion!
    const first = { ...goalCompletion, completedAt: 3 }
    expect(joined({ ...merge(), goalCompletion: first })).toBeUndefined()
    // Sent back to work, its first round still stands as the check it was.
    expect(joined({ goalConfirmations: [{ confirmedAt: 4, version: 1, completion: first }] })).toBeUndefined()
  })

  it('counts a Session only once its merge is through', () => {
    expect(projectThreads(setup({}, [handoff('a', merge()), handoff('b', merge('pending'))]))[0]?.tracks).toMatchObject([{ done: 1, total: 2 }])
  })

  it('works on through a result it merges itself, and asks with the reason when it does not', () => {
    const own = setup({}, [handoff('a', { ...reached, intoTrack: {} }), handoff('b', { ...reached, intoTrack: { hold: 'Its tests failed.' } })])
    expect(projectSessionOverview(own, 'room').tracks[0]?.rows.map((row) => [row.state, row.line])).toEqual([['working', ''], ['ready', 'Its tests failed.']])
    expect(lists(own).waiting).toEqual(['b=ready (Performance)'])
  })

  it('stands under Needs you while the merge of one of its Sessions waits for the user', () => {
    const own = setup({}, [handoff('a', merge('blocked')), handoff('b')])
    expect(projectThreads(own)[0]?.tracks).toMatchObject([{ waiting: true }])
    expect(lists(own).waiting).toEqual(['[Performance: a=blocked, b=idle]'])
  })
})
