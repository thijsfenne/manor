import type { ProviderUsage, SingleRuntime, ThreadEvent, WorkThread } from '@manor/contracts'
import { SINGLE_CHAT_VOICE } from '@manor/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { ThreadWakeMessage } from '../src/projectThreads.js'
import { CONTINUE_MARGIN_MS, localMoment } from '../src/usageContinuation.js'
import { ThreadLanding } from '../src/threadLanding.js'
import { orderSessions, servesGoal, spentUntil, workThreadBlock, WorkThreads } from '../src/workThreads.js'
import { workThreadSessions } from '../src/workThreadSessions.js'
import type { PlanToolInput, WorkToolContext } from '../src/workTool.js'
import { harness } from './workModuleHarness.js'

const NOW = Date.parse('2026-12-26T12:00:00Z')
const GOAL = 'Long chats open at once and the app uses less memory than today.'
const opus: SingleRuntime = { driver: 'claude', model: 'claude-opus-5-6', effort: 'medium' }
const sol: SingleRuntime = { driver: 'codex', model: 'gpt-6.1-sol', effort: 'high' }

const reading = (provider: ProviderUsage['provider'], used: number, extra: Partial<ProviderUsage> = {}): ProviderUsage => ({
  provider, status: 'ok', fetchedAt: NOW - 60_000, windows: [{ label: 'Weekly limit', usedPercent: used, resetsAt: NOW + 3_600_000 }], ...extra,
}) as ProviderUsage

type Session = PlanToolInput['sessions'][number]
const session = (key: string, extra: Partial<Session> = {}): Session => ({
  key, title: `Title ${key}`, summary: `Does ${key}.`, task: `Brief of ${key}.`, provider: opus.driver, model: opus.model, effort: opus.effort, ...extra,
})
const add = (key: string, extra = {}) => ({
  assignmentKey: key, title: `Title ${key}`, summary: `Does ${key}.`, task: `Brief of ${key}.`, why: 'A measurement asks for it.', serves: 'uses less memory', ...extra,
})

async function setup(options: { usage?: ProviderUsage[] | null } = {}) {
  const h = await harness()
  const room = await h.store.createChat({ kind: 'project', projectId: h.projectId, mode: 'single', title: 'Manor' })
  await h.store.setChatOverride(room.id, SINGLE_CHAT_VOICE.id, sol)
  await h.store.setProjectThread(h.projectId, room.id)
  const clock = { now: NOW }
  const usage = { readings: options.usage === undefined ? [reading('claude', 10), reading('codex', 10)] : options.usage ?? [] }
  const wakes: { chatId: string; compose: () => Promise<ThreadWakeMessage | undefined> }[] = []
  const stopped: string[] = []
  const continued: string[] = []
  const starts: string[] = []
  const hooks: { beforeStart?: (key: string) => Promise<void> | void } = {}
  /** A second server on the same store: what a restart is. */
  const boot = () => new WorkThreads({
    store: h.store, bots: () => [], offModels: () => [],
    ...(options.usage === null ? {} : { usage: () => usage.readings }),
    isActiveTurn: () => true,
    startSession: async (start) => {
      starts.push(start.assignmentKey)
      await hooks.beforeStart?.(start.assignmentKey)
      return h.module.startApproved(start)
    },
    stopChat: (chatId) => { stopped.push(chatId) },
    isIdle: (chatId) => !h.busy.has(chatId),
    continueSession: async (chatId) => { continued.push(chatId) },
    startKickoff: (chatId) => h.module.startKickoff(chatId),
    // A project without Git: the thread gets no branch and every result waits for the user.
    openBranch: async () => undefined,
    mergeResult: async () => { throw new Error('Nothing merges by itself without a thread branch.') },
    landing: new ThreadLanding({ store: h.store, queue: () => undefined, repair: async () => undefined, changed: async () => undefined, now: () => clock.now }),
    wake: (chatId, compose) => { wakes.push({ chatId, compose }) },
    emit: () => undefined, broadcastDirectory: async () => undefined, now: () => clock.now,
  })
  const threads = boot()
  const inRoom: WorkToolContext = { chatId: room.id, botId: SINGLE_CHAT_VOICE.id, turnId: 'turn_room' }
  const thread = async (): Promise<WorkThread> => (await h.store.listWorkThreads()).at(-1)!
  const plan = async (sessions: Session[], goal = GOAL) => {
    await threads.plan(inRoom, { title: 'Performance', goal, sessions } as PlanToolInput)
    return thread()
  }
  const accept = async (revision = 1, runtime: SingleRuntime = opus, picks: Record<string, SingleRuntime> = {}) => {
    await threads.accept((await thread()).id, revision, runtime, picks)
    await threads.tick()
    return thread()
  }
  const phases = async () => Object.fromEntries((await workThreadSessions(h.store, await thread())).map(({ item, phase }) => [item.key, phase]))
  const handoffOf = async (key: string) => (await workThreadSessions(h.store, await thread())).find(({ item }) => item.key === key)!.handoff!
  const ready = async (key: string) => {
    const handoff = await handoffOf(key)
    await h.store.reachWorkGoal(handoff.id, { type: 'system_note', kind: 'info', text: 'Goal reached.', goalReport: { result: `Done ${key}.` } })
    await threads.tick()
  }
  const confirm = async (key: string, completion?: Parameters<typeof h.store.confirmWorkGoal>[2]) => {
    const handoff = await handoffOf(key)
    await h.store.confirmWorkGoal(handoff.id, handoff.version, completion)
    await threads.tick()
  }
  const notes = async (chatId?: string) => (await h.store.loadEvents(chatId ?? (await thread()).chatId))
    .filter((event): event is Extract<ThreadEvent, { type: 'system_note' }> => event.type === 'system_note')
  const lines = async (chatId?: string) => (await notes(chatId)).filter((note) => note.workThread?.as === 'line').map((note) => note.text)
  /** A turn in the work thread: the user's own message, or one Manor started. */
  const turn = async (own: boolean): Promise<WorkToolContext> => ({ chatId: (await thread()).chatId, botId: SINGLE_CHAT_VOICE.id, turnId: 'turn_work', ...(own ? {} : { noProposal: true as const }) })
  return { h, room, clock, usage, wakes, stopped, continued, starts, hooks, boot, threads, inRoom, thread, plan, accept, phases, handoffOf, ready, confirm, notes, lines, turn }
}

describe('the goal card', () => {
  it('opens the thread on the model of the project thread and starts nothing', async () => {
    const t = await setup()
    const thread = await t.plan([session('chats'), session('memory', { after: ['chats'] })])
    expect(thread).toMatchObject({ state: 'proposed', title: 'Performance', proposal: { revision: 1, goal: GOAL }, items: [] })
    expect((await t.h.store.loadChatOverrides(thread.chatId))[SINGLE_CHAT_VOICE.id]).toMatchObject(sol)
    await t.threads.tick()
    expect(t.starts).toEqual([])
    expect((await t.notes()).map((note) => note.workThread)).toEqual([{ id: thread.id, as: 'card', revision: 1 }])
    expect((await t.notes(t.room.id)).at(-1)?.workThread).toEqual({ id: thread.id, as: 'door' })
  })

  it('runs the thread and every Session on the models chosen on the card', async () => {
    const t = await setup()
    await t.plan([session('chats'), session('memory')])
    const thread = await t.accept(1, opus, { memory: sol })
    expect((await t.h.store.loadChatOverrides(thread.chatId))[SINGLE_CHAT_VOICE.id]).toMatchObject(opus)
    for (const [key, runtime] of [['chats', opus], ['memory', sol]] as const) {
      const chatId = (await t.handoffOf(key)).workChatId!
      expect((await t.h.store.loadChatOverrides(chatId))[SINGLE_CHAT_VOICE.id]).toMatchObject(runtime)
    }
    expect(t.h.started.map(({ text }) => text).sort()).toEqual(['Brief of chats.', 'Brief of memory.'])
  })

  it('refuses an old version and an unknown order, and rejecting the first version closes the thread', async () => {
    const t = await setup()
    await expect(t.plan([session('a', { after: ['nobody'] })])).rejects.toThrow('not a Session of this thread')
    await expect(t.plan([session('a', { after: ['b'] }), session('b', { after: ['a'] })])).rejects.toThrow('wait for itself')
    const first = await t.plan([session('a')])
    await t.threads.plan(await t.turn(true), { title: 'Performance', goal: `${GOAL} Also on the phone.`, sessions: [session('a'), session('b')] } as PlanToolInput)
    await expect(t.accept(1)).rejects.toThrow('Version 2 replaced this card')
    await t.threads.reject(first.id, 2)
    expect((await t.thread()).state).toBe('rejected')
    expect((await t.h.store.getChat(first.chatId))?.archivedAt).not.toBeNull()
    expect((await t.lines(t.room.id)).at(-1)).toBe('The plan for “Performance” was rejected. Nothing started.')
    await t.threads.tick()
    expect(t.starts).toEqual([])
  })

  it('keeps running Sessions through a new version, drops what it leaves out, and a rejected one changes nothing', async () => {
    const t = await setup()
    await t.plan([session('a'), session('b', { after: ['a'] }), session('c', { after: ['a'] })])
    await t.accept()
    const running = await t.handoffOf('a')
    await t.threads.plan(await t.turn(true), { title: 'Performance', goal: 'A new goal for the phone app.', sessions: [session('c', { after: ['a'] }), session('d', { after: ['a'] })] } as PlanToolInput)
    expect((await t.thread()).approved?.goal).toBe(GOAL)
    await t.threads.reject((await t.thread()).id, 2)
    expect(await t.phases()).toEqual({ a: 'running', b: 'planned', c: 'planned' })
    await t.threads.plan(await t.turn(true), { title: 'Performance', goal: 'A new goal for the phone app.', sessions: [session('c', { after: ['a'] }), session('d', { after: ['a'] })] } as PlanToolInput)
    await t.accept(2)
    expect(await t.phases()).toEqual({ a: 'running', b: 'dropped', c: 'planned', d: 'planned' })
    expect((await t.handoffOf('a')).id).toBe(running.id)
  })

  it('starts nothing new while a new version waits, so a model picked on it is the one that runs', async () => {
    const t = await setup()
    await t.plan([session('a'), session('b'), session('c'), session('d', { after: ['a'] })])
    await t.accept()
    await t.threads.plan(await t.turn(true), { title: 'Performance', goal: GOAL, sessions: [session('d')] } as PlanToolInput)
    await t.ready('a')
    await t.confirm('a')
    await t.boot().tick()
    expect(await t.phases()).toEqual({ a: 'confirmed', b: 'running', c: 'running', d: 'planned' })
    await expect(t.threads.add(await t.turn(true), add('x'))).rejects.toThrow('Version 2 of the goal waits for the user')
    await t.accept(2, opus, { d: sol })
    expect((await t.h.store.loadChatOverrides((await t.handoffOf('d')).workChatId!))[SINGLE_CHAT_VOICE.id]).toMatchObject(sol)
  })

  it('is not proposed by a turn the user did not start', async () => {
    const t = await setup()
    await expect(t.threads.plan({ ...t.inRoom, noProposal: true }, { title: 'X', goal: GOAL, sessions: [session('a')] } as PlanToolInput)).rejects.toThrow('did not start from the user')
  })
})

describe('starting Sessions', () => {
  it('starts every Session that may start at once, each one time, and holds only what a guard holds', async () => {
    const t = await setup({ usage: [reading('claude', 10), reading('codex', 100)] })
    const free = ['a', 'b', 'c', 'd', 'e', 'f']
    await t.plan([
      ...free.map((key) => session(key, { files: [`apps/${key}`] })),
      session('ordered', { after: ['a'] }),
      session('samefile', { files: ['apps/b/src/App.tsx'] }),
      session('low', { provider: sol.driver, model: sol.model, effort: sol.effort }),
    ])
    await t.accept()
    await Promise.all([t.threads.tick(), t.threads.tick(), t.threads.tick()])
    await t.boot().tick()
    expect(t.starts).toEqual(free)
    expect(t.h.started.map(({ text }) => text).sort()).toEqual(free.map((key) => `Brief of ${key}.`))
    expect(await t.phases()).toMatchObject({ f: 'running', ordered: 'planned', samefile: 'planned', low: 'planned' })
    await t.ready('b')
    await t.confirm('b')
    expect(t.starts).toEqual([...free, 'samefile'])
  })

  it('waits for a dependency until its result is confirmed and in the base', async () => {
    const t = await setup()
    await t.plan([session('a'), session('b', { after: ['a'] })])
    await t.accept()
    await t.ready('a')
    expect((await t.phases()).b).toBe('planned')
    const landing = { operation: 'merge', status: 'pending', repos: [], commits: [] }
    await t.confirm('a', landing as never)
    expect(await t.phases()).toEqual({ a: 'confirmed', b: 'planned' })
    vi.spyOn(t.h.store, 'workHandoffsFrom').mockImplementation(async (chatId) => (await t.h.store.listWorkHandoffs())
      .filter((handoff) => handoff.sourceChatId === chatId)
      .map((handoff) => handoff.goalCompletion === undefined ? handoff : { ...handoff, goalCompletion: { ...handoff.goalCompletion, status: 'complete' as const } }))
    await t.threads.tick()
    expect((await t.phases()).b).toBe('running')
  })

  it('runs Sessions on the same files one after another without being asked', () => {
    const items = orderSessions([], [
      { key: 'a', title: 'A', after: [], files: ['apps/web/src'] },
      { key: 'b', title: 'B', after: [], files: ['./apps/web/src/App.tsx'] },
      { key: 'c', title: 'C', after: [], files: ['apps/server'] },
      { key: 'd', title: 'D', after: ['b'], files: ['apps/web/src/**'] },
    ])
    expect(items.map(({ after }) => after)).toEqual([[], ['a'], [], ['b']])
  })

  it('does not start a failing Session again by itself', async () => {
    const t = await setup()
    t.hooks.beforeStart = (key) => { if (key === 'a') throw new Error('No worktree could be made.') }
    await t.plan([session('a'), session('b')])
    await t.accept()
    await t.threads.tick()
    await t.boot().tick()
    expect(t.starts).toEqual(['a', 'b'])
    expect(await t.phases()).toEqual({ a: 'failed', b: 'running' })
    expect(await t.lines()).toEqual(['“Title a” could not start: No worktree could be made.'])
    // Only an explicit new try does.
    delete t.hooks.beforeStart
    await t.threads.add(await t.turn(true), add('a'))
    await t.threads.tick()
    expect((await t.phases()).a).toBe('running')
  })
})

describe('a spent limit', () => {
  const RESET = NOW + 3_600_000
  const START = RESET + CONTINUE_MARGIN_MS

  it('starts on what little is left, and holds only the provider whose limit is spent', async () => {
    const t = await setup({ usage: [reading('claude', 100), reading('codex', 99)] })
    await t.plan([session('a'), session('b', { provider: sol.driver, model: sol.model, effort: sol.effort })])
    await t.accept()
    await t.threads.tick()
    expect(await t.phases()).toEqual({ a: 'planned', b: 'running' })
    expect(await t.lines()).toEqual([`“Title a” waits: the Claude usage limit is spent. It starts by itself at ${localMoment(START, NOW)}, after the limit resets.`])
    expect((await t.thread()).items[0]).toMatchObject({ held: { reason: 'limit', resetsAt: RESET }, runtime: opus })
    // The hold is on record, so a restart, with nothing read yet, neither starts it nor says it again.
    t.usage.readings = []
    await t.boot().tick()
    expect((await t.phases()).a).toBe('planned')
    expect((await t.lines()).length).toBe(1)
    // A reading that shows room again ends the hold early.
    t.usage.readings = [reading('claude', 1)]
    await t.threads.tick()
    expect((await t.phases()).a).toBe('running')
  })

  it('starts by itself after the reset, also when nobody read the limits again', async () => {
    const t = await setup({ usage: [reading('claude', 100)] })
    await t.plan([session('a'), session('b')])
    await t.accept()
    t.clock.now = START - 1
    await t.threads.tick()
    expect(t.starts).toEqual([])
    t.clock.now = START
    await t.boot().tick()
    expect(t.starts).toEqual(['a', 'b'])
    expect((await t.thread()).items.map(({ held }) => held)).toEqual([undefined, undefined])
  })

  it('names the new moment when another limit is still spent after the reset', async () => {
    const t = await setup({ usage: [reading('claude', 100)] })
    await t.plan([session('a')])
    await t.accept()
    t.clock.now = START
    const weekly = NOW + 3 * 86_400_000
    t.usage.readings = [reading('claude', 0, { windows: [{ label: 'Weekly', usedPercent: 100, resetsAt: weekly }] as ProviderUsage['windows'] })]
    await t.threads.tick()
    await t.threads.tick()
    expect(t.starts).toEqual([])
    expect((await t.lines()).slice(1)).toEqual([expect.stringContaining(localMoment(weekly + CONTINUE_MARGIN_MS, START))])
  })

  it('looks at the limit again before each of many starts', async () => {
    const t = await setup()
    t.hooks.beforeStart = (key) => { if (key === 'c') t.usage.readings = [reading('claude', 100), reading('codex', 10)] }
    await t.plan(['a', 'b', 'c', 'd', 'e'].map((key) => session(key)))
    await t.accept()
    expect(t.starts).toEqual(['a', 'b', 'c'])
    expect(await t.phases()).toMatchObject({ c: 'running', d: 'planned', e: 'planned' })
  })

  it('stays silent about a spent limit while the Session waits for something else', async () => {
    const t = await setup({ usage: [reading('claude', 100), reading('codex', 10)] })
    await t.plan([session('b', { provider: sol.driver, model: sol.model, effort: sol.effort }), session('a', { after: ['b'] })])
    await t.accept()
    expect(await t.lines()).toEqual([])
  })

  it('starts without a reading, since the turn itself waits out a limit it runs into', async () => {
    const t = await setup({ usage: null })
    await t.plan([session('a')])
    await t.accept()
    expect(t.starts).toEqual(['a'])
  })

  it('waits for the last of the spent windows that are this model\'s own', () => {
    const windows = [
      { label: 'Session', usedPercent: 100, resetsAt: NOW + 1_000 }, { label: 'Weekly Sonnet limit', usedPercent: 100, resetsAt: NOW + 9_000 },
      { label: 'Weekly', usedPercent: 99, resetsAt: NOW + 20_000 },
    ] as ProviderUsage['windows']
    expect(spentUntil(opus, [reading('claude', 0, { windows })], NOW)).toBe(NOW + 1_000)
    expect(spentUntil({ ...opus, model: 'claude-sonnet-5-6' }, [reading('claude', 0, { windows })], NOW)).toBe(NOW + 9_000)
    expect(spentUntil(opus, [reading('claude', 0, { windows })], NOW + 1_000 + CONTINUE_MARGIN_MS)).toBeUndefined()
    expect(spentUntil(sol, [reading('claude', 0, { windows })], NOW)).toBeUndefined()
  })
})

describe('Sessions on the fly', () => {
  it('adds one within the goal at once, with one line, and refuses work outside it', async () => {
    const t = await setup()
    await t.plan([session('a')])
    await t.accept()
    await t.threads.add(await t.turn(true), add('scroll', { provider: sol.driver, model: sol.model, effort: sol.effort }))
    await t.threads.tick()
    expect((await t.thread()).items.at(-1)).toMatchObject({ key: 'scroll', origin: 'extra', runtime: sol })
    expect(await t.phases()).toEqual({ a: 'running', scroll: 'running' })
    expect(await t.lines()).toEqual([expect.stringMatching(/^Added “Title scroll”: Does scroll\. A measurement asks for it\. .*Sol.*, High\.$/)])
    await expect(t.threads.add(await t.turn(true), add('login', { serves: 'a new login screen' }))).rejects.toThrow('plan_work_thread')
    await expect(t.threads.add(await t.turn(true), { ...add('login'), serves: undefined })).rejects.toThrow('approved goal')
    expect((await t.thread()).items.length).toBe(2)
  })

  it('takes nothing before the goal is approved', async () => {
    const t = await setup()
    await t.plan([session('a')])
    await expect(t.threads.add(await t.turn(true), add('b'))).rejects.toThrow('has not approved the goal')
  })

  it('holds them to the same limit and order', async () => {
    const t = await setup({ usage: [reading('claude', 100), reading('codex', 10)] })
    const codex = { provider: sol.driver, model: sol.model, effort: sol.effort }
    await t.plan([session('a', codex)])
    await t.accept()
    const turn = await t.turn(true)
    await t.threads.add(turn, add('d', codex))
    await t.threads.add(turn, add('e', { provider: opus.driver, model: opus.model, effort: opus.effort }))
    await t.threads.add(turn, add('f', { ...codex, after: ['a'] }))
    await t.threads.tick()
    expect(t.starts).toEqual(['a', 'd'])
    expect(await t.phases()).toEqual({ a: 'running', d: 'running', e: 'planned', f: 'planned' })
  })

  it('stops an endless chain: three by itself, then it waits for the user, also after a restart', async () => {
    const t = await setup()
    await t.plan([session('a')])
    await t.accept()
    const wake = await t.turn(false)
    for (const key of ['x', 'y', 'z']) await t.threads.add(wake, add(key))
    await expect(t.threads.add(wake, add('w'))).rejects.toThrow('already added 3 Sessions')
    await expect(t.boot().add(wake, add('w'))).rejects.toThrow('already added 3 Sessions')
    const lead = { chatId: (await t.handoffOf('a')).workChatId!, botId: SINGLE_CHAT_VOICE.id, turnId: 'turn_a', fromSession: true as const }
    await expect(t.threads.add(lead, add('w'))).rejects.toThrow('already added 3 Sessions')
    expect((await t.thread()).stuckAt).toBeDefined()
    expect((await t.lines()).filter((line) => line.startsWith('Paused adding Sessions'))).toHaveLength(1)
    expect((await t.thread()).items).toHaveLength(4)
    await t.threads.userWrote((await t.thread()).chatId)
    expect((await t.thread()).stuckAt).toBeUndefined()
    await t.threads.add(wake, add('w'))
    expect((await t.thread()).items).toHaveLength(5)
  })

  it('waits for a confirmed result that has not landed yet', async () => {
    const t = await setup()
    await t.plan([session('a')])
    await t.accept()
    await t.ready('a')
    await t.confirm('a', { operation: 'merge', status: 'pending', repos: [], commits: [] } as never)
    await t.threads.add(await t.turn(true), add('x', { after: ['a'] }))
    await t.threads.tick()
    expect((await t.thread()).items.at(-1)).toMatchObject({ key: 'x', after: ['a'], state: 'planned' })
  })

  it('takes one from a Session of the thread into the same list, never a second level', async () => {
    const t = await setup()
    await t.plan([session('a')])
    await t.accept()
    const chatId = (await t.handoffOf('a')).workChatId!
    const lead: WorkToolContext = { chatId, botId: SINGLE_CHAT_VOICE.id, turnId: 'turn_a', fromSession: true }
    expect((await t.threads.joins(lead))?.thread.title).toBe('Performance')
    await t.threads.add(lead, add('found'))
    await t.threads.tick()
    expect((await t.thread()).items.at(-1)).toMatchObject({ key: 'found', fromSession: { chatId } })
    expect((await t.handoffOf('found')).sourceChatId).toBe((await t.thread()).chatId)
    expect(await t.threads.joins(t.inRoom)).toBeUndefined()
  })

  it('drops a planned Session with its reason, never a started one', async () => {
    const t = await setup()
    await t.plan([session('a'), session('b', { after: ['a'] })])
    await t.accept()
    await t.threads.drop(await t.turn(false), { session: 'Title b', why: 'The first one already solved it' })
    expect((await t.phases()).b).toBe('dropped')
    expect(await t.lines()).toEqual(['Dropped “Title b”: The first one already solved it.'])
    await expect(t.threads.drop(await t.turn(false), { session: 'a', why: 'x' })).rejects.toThrow('has started')
  })

  it('lets a Session wait for what a dropped one waited for', async () => {
    const t = await setup()
    const files = ['src/x.ts']
    await t.plan([session('a', { files }), session('b', { after: ['a'], files }), session('c', { after: ['b'], files })])
    await t.accept()
    await t.threads.drop(await t.turn(false), { session: 'b', why: 'Not needed.' })
    await t.threads.tick()
    expect(await t.phases()).toEqual({ a: 'running', b: 'dropped', c: 'planned' })
    expect((await t.thread()).items.at(-1)?.after).toEqual(['a'])
    await t.ready('a')
    await t.confirm('a')
    expect(await t.phases()).toEqual({ a: 'confirmed', b: 'dropped', c: 'running' })
  })

  it('needs real words of the goal', () => {
    expect(servesGoal(GOAL, '“uses less memory”')).toBe(true)
    expect(servesGoal(GOAL, 'memory')).toBe(false)
    expect(servesGoal(GOAL, 'uses more memory')).toBe(false)
    expect(servesGoal('Faster', 'faster')).toBe(true)
  })
})

describe('restart, Stop and settling', () => {
  it('finishes an interrupted start after a restart without a second Session', async () => {
    const t = await setup()
    await t.plan([session('a'), session('b', { after: ['a'] })])
    let reached = false
    // The process dies after the Session was made and before the thread wrote it down.
    const update = t.h.store.updateWorkThread.bind(t.h.store)
    const spy = vi.spyOn(t.h.store, 'updateWorkThread').mockImplementation(async (id, change) => update(id, (held) => {
      const next = change(held)
      if (next?.items.some((item) => item.state === 'started')) { reached = true; throw new Error('process died') }
      return next?.items.some((item) => item.state === 'failed') ? undefined : next
    }))
    await t.accept()
    expect(reached).toBe(true)
    expect((await t.thread()).items[0]?.state).toBe('starting')
    spy.mockRestore()
    await t.boot().tick()
    expect((await t.h.store.listWorkHandoffs()).filter((handoff) => handoff.title === 'Title a')).toHaveLength(1)
    expect(t.h.started).toHaveLength(1)
    expect(await t.phases()).toEqual({ a: 'running', b: 'planned' })
  })

  it('checks the limit again when a restart cut a start off before the Session was accepted', async () => {
    const t = await setup()
    await t.plan([session('a')])
    t.usage.readings = [reading('claude', 100)]
    const id = (await t.thread()).id
    await t.accept()
    await t.h.store.updateWorkThread(id, (thread) => ({ ...thread, items: thread.items.map((item) => ({ ...item, state: 'starting' as const })) }))
    await t.boot().tick()
    expect(t.starts).toEqual([])
    expect(await t.phases()).toEqual({ a: 'planned' })
    t.usage.readings = [reading('claude', 10)]
    await t.boot().tick()
    expect(t.starts).toEqual(['a'])
  })

  it('sends the brief again after a restart that came before the first turn, and only then', async () => {
    const t = await setup()
    await t.plan([session('a'), session('b')])
    await t.accept()
    const [a, b] = [(await t.handoffOf('a')).workChatId!, (await t.handoffOf('b')).workChatId!]
    await t.h.store.appendEvent(b, { type: 'system_note', kind: 'info', text: 'At work.', turnId: 'turn_b' } as never)
    t.h.started.length = 0
    const next = t.boot()
    next.start()
    await next.tick()
    next.stop()
    await vi.waitFor(() => expect(t.h.started.map(({ chatId }) => chatId)).toEqual([a]))
    expect(t.h.started[0]!.text).toBe('Brief of a.')
    expect(t.starts).toEqual(['a', 'b'])
  })

  it('stops the thread and its Sessions, starts nothing until Resume, also after a restart', async () => {
    const t = await setup()
    await t.plan([session('a'), session('b'), session('c'), session('d', { after: ['b'] })])
    await t.accept()
    const [a, b] = [(await t.handoffOf('a')).workChatId!, (await t.handoffOf('b')).workChatId!]
    t.h.busy.add(a)
    const id = (await t.thread()).id
    await t.threads.setStopped(id, true)
    expect(t.stopped).toEqual([(await t.thread()).chatId, a])
    await t.ready('b')
    await t.confirm('b')
    await t.boot().tick()
    expect(t.starts).toEqual(['a', 'b', 'c'])
    expect(t.wakes).toEqual([])
    t.h.busy.delete(a)
    await t.threads.setStopped(id, false)
    await t.threads.tick()
    // Only the one Stop ended goes on, and what became ready to start meanwhile starts.
    expect(t.continued).toEqual([a])
    expect(t.continued).not.toContain(b)
    expect(t.starts).toEqual(['a', 'b', 'c', 'd'])
    expect(await t.lines()).toEqual(['Stopped, with “Title a”. Nothing new starts until you resume.', 'Resumed.'])
  })

  it('goes on with what Stop ended when the user approves a new version instead of pressing Resume', async () => {
    const t = await setup()
    await t.plan([session('a')])
    await t.accept()
    const a = (await t.handoffOf('a')).workChatId!
    t.h.busy.add(a)
    await t.threads.setStopped((await t.thread()).id, true)
    t.h.busy.delete(a)
    await t.threads.plan(await t.turn(true), { title: 'Performance', goal: GOAL, sessions: [session('b')] } as PlanToolInput)
    expect(t.continued).toEqual([])
    await t.accept(2)
    expect(t.continued).toEqual([a])
    expect(t.starts).toEqual(['a', 'b'])
  })

  it('a Stop during a start holds the ones after it', async () => {
    const t = await setup()
    await t.plan(['a', 'b', 'c', 'd', 'e'].map((key) => session(key)))
    t.hooks.beforeStart = async (key) => { if (key === 'c') void t.threads.setStopped((await t.thread()).id, true) }
    await t.accept()
    expect(t.starts).toEqual(['a', 'b', 'c'])
  })

  it('lets a drop and a new version in between two of many starts', async () => {
    const t = await setup()
    await t.plan(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((key) => session(key)))
    const inThread = await t.turn(true)
    const calls: Promise<unknown>[] = []
    t.hooks.beforeStart = (key) => {
      if (key === 'a') calls.push(t.threads.drop(inThread, { session: 'd', why: 'Not needed.' }))
      if (key === 'c') calls.push(t.threads.plan(inThread, { title: 'Performance', goal: GOAL, sessions: [session('h')] } as PlanToolInput))
    }
    await t.accept()
    await Promise.all(calls)
    await t.threads.tick()
    expect(await t.phases()).toMatchObject({ a: 'running', b: 'running', c: 'running', d: 'dropped', g: 'planned', h: 'planned' })
  })

  it('tells the thread once per round of news, and once when all is done', async () => {
    const t = await setup()
    await t.plan([session('a'), session('b')])
    await t.accept()
    await t.ready('a')
    await t.ready('b')
    expect(t.wakes).toHaveLength(1)
    const news = await t.wakes[0]!.compose()
    expect(news?.instruction).toContain('“Title a” (a) is ready: Done a.')
    expect(news?.instruction).toContain('“Title b” (b) is ready: Done b.')
    await t.threads.tick()
    expect(t.wakes).toHaveLength(1)
    await t.confirm('a')
    await t.confirm('b')
    expect(t.wakes).toHaveLength(2)
    expect((await t.wakes[1]!.compose())?.instruction).toContain('Every Session is now confirmed or dropped')
    await t.threads.tick()
    expect(t.wakes).toHaveLength(2)
  })

  it('settles only once every Session is confirmed or dropped, and never confirms one', async () => {
    const t = await setup()
    await t.plan([session('a'), session('b', { after: ['a'] })])
    await t.accept()
    const id = (await t.thread()).id
    await t.ready('a')
    await expect(t.threads.settle(id)).rejects.toThrow('not confirmed or dropped yet')
    expect((await t.handoffOf('a')).goalConfirmedAt).toBeUndefined()
    await t.threads.drop(await t.turn(true), { session: 'b', why: 'Not needed.' })
    await t.confirm('a')
    await t.threads.settle(id)
    expect((await t.thread()).state).toBe('settled')
    expect((await t.lines(t.room.id)).at(-1)).toBe('“Performance” is settled: 1 Session confirmed, 1 dropped.')
    await t.threads.userWrote((await t.thread()).chatId)
    expect((await t.thread()).state).toBe('active')
  })

  it('counts a Session the user closed without Confirm as dropped', async () => {
    const t = await setup()
    await t.plan([session('a'), session('b', { after: ['a'] })])
    await t.accept()
    await t.h.store.setChatSettled((await t.handoffOf('a')).workChatId!, true)
    await t.threads.tick()
    expect(await t.phases()).toEqual({ a: 'closed', b: 'running' })
  })

  it('shows its turn where every Session stands', async () => {
    const t = await setup()
    await t.plan([session('a'), session('b', { after: ['a'] })])
    const thread = await t.accept()
    const block = await workThreadBlock(t.h.store, thread.id)
    expect(block).toContain(GOAL)
    expect(block).toContain('0/2 confirmed or dropped')
    expect(block).toContain('- b: Title b. Planned, after a.')
  })
})
