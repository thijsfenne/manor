import type { ThreadEvent, WorkHandoff } from '@manor/contracts'
import { contextEvents } from '@manor/contracts'
import { describe, expect, it, vi } from 'vitest'
import { eventsAfter, newestEvents } from '../src/chatTail.js'
import { decidesRequest, sessionChangedFiles } from '../src/goalReview.js'
import { Orchestrator } from '../src/orchestrator.js'
import type { Store } from '../src/store.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { decidesMemoryRequest, memoryRequest } from '../src/turnRunner.js'
import { roster, scratchFor, seededChat } from './helpers.js'

async function chatOf(count: number, text = '') {
  const store = createMemoryStore({ agents: roster })
  const { chatId, projectId } = await seededChat(store)
  for (let index = 0; index < count; index += 1) await store.appendEvent(chatId, { type: 'user_message', text: `m${index}${text}`, mentions: [] })
  const all = [...await store.loadEvents(chatId)]
  return { store, chatId, projectId, all, whole: vi.spyOn(store, 'loadEvents') }
}

describe('reading the end of a chat', () => {
  it('reads what follows an event, and everything without one or when the chat does not hold it', async () => {
    const { store, chatId, all, whole } = await chatOf(4)
    expect(await eventsAfter(store, chatId, all[1]!.id)).toEqual(all.slice(2))
    expect(await eventsAfter(store, chatId, all.at(-1)!.id)).toEqual([])
    expect(whole).not.toHaveBeenCalled()
    expect(await eventsAfter(store, chatId, undefined)).toEqual(all)
    expect(await eventsAfter(store, chatId, 'gone')).toEqual(all)
  })

  // The second chat is too long for the store to keep parsed.
  it.each([['kept parsed', ''], ['read from disk', 'x'.repeat(2_000)]])('reads back in steps until the events are enough (%s)', async (_, text) => {
    const { store, chatId, all, whole } = await chatOf(730, text)
    const holding = (index: number) => newestEvents(store, chatId, (events) => events.some((event) => event.id === all[index]!.id))
    expect(await holding(530)).toEqual(all.slice(-200))
    expect(await holding(529)).toEqual(all.slice(-600))
    expect(await holding(130)).toEqual(all.slice(-600))
    expect(await holding(129)).toEqual(all)
    expect(await newestEvents(store, chatId, () => false)).toEqual(all)
    expect(whole).not.toHaveBeenCalled()
  })
})

/** The two reads of `newestEvents` over a list, so a test can place an event at every page edge. */
const reads = (events: readonly ThreadEvent[]): Pick<Store, 'loadEvents' | 'loadNewestThread' | 'loadEventsBefore'> => {
  const upTo = (end: number, limit: number) => ({ events: events.slice(Math.max(0, end - limit), end), more: end > limit })
  return {
    loadEvents: async () => events,
    loadNewestThread: async (_, limit) => ({ ...upTo(events.length, limit), sync: { epoch: 'e', rev: 0 } }),
    loadEventsBefore: async (_, before, limit) => upTo(events.findIndex((event) => event.id === before), limit),
  }
}

/** Distances from the end of a chat: around the first three page edges (200, 600 and 1,400) and inside the pages. */
const EDGES = [1, 2, 40, 198, 199, 200, 201, 202, 400, 599, 600, 601, 1_000, 1_399, 1_400, 1_401, 1_600]
/** Chats shorter than a page, exactly one or more pages long, and longer. */
const LENGTHS = [3, 150, 200, 201, 600, 1_700]

type Placed = Record<string, unknown> & { type: ThreadEvent['type'] }
/** A chat of tool calls with `placed` events at their distance from the end. */
const chatWith = (length: number, placed: readonly (readonly [distance: number, event: Placed])[]): ThreadEvent[] => {
  const at = new Map(placed.map(([distance, event]) => [length - distance, event]))
  return Array.from({ length }, (_, index) => ({
    id: `evt_${index}`, ts: index, ...(at.get(index) ?? { type: 'tool_use', agentId: 'single', turnId: 't', toolCallId: `c${index}`, tool: 'Read' }),
  }) as ThreadEvent)
}

/** Numbers that look random and are the same in every run. */
const numbers = (seed: number) => () => {
  seed = (seed * 48_271) % 2_147_483_647
  return seed / 2_147_483_647
}
const pick = <T>(next: () => number, from: readonly T[]): T => from[Math.floor(next() * from.length)]!

/** Every edge at every length with one marker, then a few hundred chats with several events at random edges. */
function chats(markers: readonly Placed[], others: readonly Placed[]): ThreadEvent[][] {
  const next = numbers(7)
  const single = LENGTHS.flatMap((length) => EDGES.filter((edge) => edge <= length).flatMap((edge) => markers.flatMap((marker) => [
    chatWith(length, [[edge, marker]]),
    chatWith(length, [...others.map((other, index) => [index + 3, other] as const), [edge, marker]]),
    chatWith(length, [...others.map((other, index) => [length - index, other] as const), [edge, marker]]),
  ])))
  const mixed = Array.from({ length: 400 }, () => {
    const length = pick(next, LENGTHS)
    return chatWith(length, Array.from({ length: 1 + Math.floor(next() * 9) }, () =>
      [Math.min(length, pick(next, EDGES) + Math.floor(next() * 3)), pick(next, [...markers, ...others])] as const))
  })
  return [...single, ...mixed]
}

const user = (extra: object = {}): Placed => ({ type: 'user_message', text: 'do it', mentions: [], ...extra })
const note = (extra: object = {}): Placed => ({ type: 'system_note', kind: 'info', text: 'note', ...extra })
const result = (extra: object = {}): Placed => ({ type: 'turn_result', agentId: 'single', turnId: 't', ...extra })

describe('what the end of a chat decides', () => {
  it('ranks memory for the same messages as the whole chat, a /clear and what it kept included', async () => {
    /** The rule as it read the whole chat. */
    const before = (events: readonly ThreadEvent[]) => {
      const messages = contextEvents(events).filter((event) =>
        event.type === 'agent_message' || (event.type === 'user_message' && event.dispatchState !== 'pending'))
      const latestUser = [...messages].reverse().find((event) => event.type === 'user_message')
      return { latestUser, messages: messages.slice(0, latestUser === undefined ? 0 : messages.indexOf(latestUser) + 1).slice(-6) }
    }
    const reply = { type: 'agent_message', agentId: 'single', turnId: 't', text: 'done' } as const
    let short = 0
    for (const events of chats(
      [note({ contextBoundary: { keepEventIds: [] } }), note({ contextBoundary: { keepEventIds: ['evt_0'] } }), note({ contextBoundary: { keepEventIds: ['gone'] } }), user()],
      [user(), reply, user({ dispatchState: 'pending' }), reply, user({ source: 'background_wake' }), user(), reply],
    )) {
      const tail = await newestEvents(reads(events), 'c', decidesMemoryRequest)
      if (tail.length < events.length) short += 1
      expect(memoryRequest(tail)).toEqual(before(events))
    }
    expect(short).toBeGreaterThan(200)
  })

  it('decides whether a turn opens a new round as the whole chat does, subagent edits included', async () => {
    const { store, projectId } = await chatOf(0)
    await store.updateProject(projectId, 'Manor', ['/repo'])
    const session = await store.createChat({ projectId, mode: 'single' })
    const child = async (path?: string) => {
      const { id } = await store.createChat({ projectId })
      if (path !== undefined) await store.appendEvent(id, { type: 'tool_use', agentId: 'smith', turnId: 'c', toolCallId: 'e', tool: 'Write', edits: [{ path, after: 'x' }] })
      return { type: 'tool_use', agentId: 'single', turnId: 't', toolCallId: 'd', tool: 'delegate_task', subagent: { childChatId: id } } as const
    }
    const [writes, only] = [await child('/repo/b.ts'), await child()]
    let events: readonly ThreadEvent[] = []
    const orchestrator = new Orchestrator({
      agents: () => roster, mcpServers: () => [], skills: () => [], resolveDriver: () => { throw new Error('no turn runs here') },
      ensureScratchDir: scratchFor, emit: () => undefined,
      store: {
        ...store,
        loadEvents: async (id) => id === session.id ? events : store.loadEvents(id),
        loadNewestThread: (id, limit) => reads(events).loadNewestThread(id, limit),
        loadEventsBefore: (id, event, limit) => reads(events).loadEventsBefore(id, event, limit),
      },
    }) as unknown as {
      requestEvents(chatId: string, handoffId: string): Promise<readonly ThreadEvent[]>
      requestChangedFiles(chatId: string, events: readonly ThreadEvent[], handoffId: string): Promise<boolean>
      opensNewRound(chatId: string, held: WorkHandoff, settledBefore: number | null, turn: { reported: boolean; servesConfirm: boolean }): Promise<boolean>
    }
    const held = { id: 'h', acceptedAt: 1, goalReachedAt: 2 } as WorkHandoff
    const opens = () => orchestrator.opensNewRound(session.id, held, null, { reported: false, servesConfirm: false })
    const tally = { short: 0, yes: 0, no: 0 }
    for (events of chats(
      [note({ workGoalHandoffId: 'h' }), user(), result({ fileChanges: [{ path: '/repo/a.ts', status: 'edited', added: 1, removed: 0, edits: [] }] }), writes],
      [only, note({ workGoalHandoffId: 'other' }), user({ source: 'background_wake' }), result({ fileChangesFailed: true }), note({ changedFiles: [] })],
    )) {
      const tail = await orchestrator.requestEvents(session.id, 'h')
      const changed = await orchestrator.requestChangedFiles(session.id, tail, 'h')
      expect(changed).toBe(await orchestrator.requestChangedFiles(session.id, events, 'h'))
      const opened = await opens()
      const spy = vi.spyOn(orchestrator, 'requestEvents').mockResolvedValue(events)
      expect(opened).toBe(await opens())
      spy.mockRestore()
      if (tail.length < events.length) tally.short += 1
      tally[changed ? 'yes' : 'no'] += 1
    }
    for (const count of Object.values(tally)) expect(count).toBeGreaterThan(100)
  }, 20_000)

  it('leaves a turn that changed nothing undecided until the last result is in hand', () => {
    const changed = result({ changedFiles: [], fileChangeUnmeasured: ['/repo/a.ts'] })
    expect(decidesRequest(chatWith(9, [[5, user()], [1, result()]]), 'h')).toBe(false)
    // Without the message that asked for them, a result in between may have answered these changes.
    expect(decidesRequest(chatWith(9, [[1, changed]]), 'h')).toBe(false)
    expect(decidesRequest(chatWith(9, [[5, user()], [1, changed]]), 'h')).toBe(true)
    expect(decidesRequest(chatWith(9, [[5, note({ workGoalHandoffId: 'h' })]]), 'h')).toBe(true)
  })

  it.each([['kept parsed', ''], ['read from disk', 'x'.repeat(5_000)]])('names the changed files without the events between them, rewritten ones included (%s)', async (_, text) => {
    const { store, chatId } = await chatOf(0)
    const file = (path: string) => ({ path, status: 'edited' as const, added: 1, removed: 0, edits: [] })
    for (let index = 0; index < 300; index += 1) {
      await store.appendEvent(chatId, index % 50 === 0
        ? { type: 'turn_result', agentId: 'single', turnId: `t${index}`, fileChanges: [file(`/repo/${index}.ts`)] }
        : index % 70 === 0 ? { type: 'system_note', kind: 'error', text: 'Stopped.', changedFiles: [`/repo/${index}.ts`] }
        : { type: 'user_message', text: `m${index}${text}`, mentions: [] })
    }
    const same = async () => {
      const files = sessionChangedFiles(await store.loadTurnEndings(chatId))
      expect(files).toEqual(sessionChangedFiles(await store.loadEvents(chatId)))
      return files
    }
    expect(await same()).toHaveLength(10)
    const first = (await store.loadEvents(chatId))[0]!
    if (first.type !== 'turn_result') throw new Error('Missing turn result')
    await store.replaceEvent(chatId, { ...first, fileChanges: [file('/repo/moved.ts')] })
    await store.appendEvent(chatId, { type: 'turn_result', agentId: 'single', turnId: 'last', fileChanges: [file('/repo/last.ts')] })
    expect(await same()).toEqual(expect.arrayContaining(['/repo/moved.ts', '/repo/last.ts']))
  })
})
