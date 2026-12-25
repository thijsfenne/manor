import type { AgentConfig, Chat, Driver, RuntimeEvent, ThreadEvent, TurnInput } from '@manor/contracts'
import { CONTEXT_CLEARED_NOTE } from '@manor/contracts'
import { describe, expect, it, vi } from 'vitest'
import { AsyncQueue } from '../src/asyncQueue.js'
import { LIVE_COMPACT_DONE, ROLLOVER_COMPACT_DONE } from '../src/drivers/sessionCompact.js'
import { Orchestrator } from '../src/orchestrator.js'
import type { ChatSummary, Store } from '../src/store.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { createTurnContext } from '../src/turnContext.js'
import { marlow, sage, scratchFor } from './helpers.js'

type Placed = Record<string, unknown> & { type: ThreadEvent['type'] }

/** Numbers that look random and are the same in every run. */
const numbers = (seed: number) => () => {
  seed = (seed * 48_271) % 2_147_483_647
  return seed / 2_147_483_647
}

const AGENTS = [{ ...sage, driver: 'claude' as const }, { ...marlow, driver: 'claude' as const }]
const DM = { id: 'dm', kind: 'dm', memberIds: ['sage'], parentChatId: null } as unknown as Chat
const PAIR = { id: 'pair', kind: 'pair', memberIds: ['sage', 'marlow'], parentChatId: null } as unknown as Chat
const PAIR_EVENTS = [
  { id: 'evt_0', ts: 0, type: 'user_message', text: 'The fund said no.', mentions: [], source: 'agent_relay', authorAgentId: 'marlow', relayId: 'r' },
  { id: 'evt_1', ts: 1, type: 'agent_message', agentId: 'sage', turnId: 'p', messageId: 'p', text: 'Noted.' },
] as ThreadEvent[]

const clear = (...keepEventIds: string[]): Placed => ({ type: 'system_note', kind: 'info', text: CONTEXT_CLEARED_NOTE, contextBoundary: { keepEventIds } })

/** Lengths and distances from the end on both sides of every window a turn may read. */
const LENGTHS = [150, 201, 201, 260, 260, 900, 3_500]
const EDGES = [1, 2, 5, 40, 199, 200, 201, 202, 799, 800, 801, 3_199, 3_200, 3_201]

/** One chat with up to three `/clear` markers, and everything else that decides what a turn reads. */
function randomChat(next: () => number): { events: ThreadEvent[]; summary: ChatSummary | undefined } {
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!
  const length = pick(LENGTHS)
  const agentId = () => pick(['sage', 'sage', 'marlow'])
  const user = (extra: object = {}): Placed => ({ type: 'user_message', mentions: [], dispatchState: 'completed', ...extra })
  const kinds: (() => Placed)[] = [
    () => user(), () => user(),
    () => user({ dispatchState: pick(['pending', 'started', undefined]) }),
    () => user({ steersTurnId: 't' }),
    () => user({ mention: pick(['@browser', '@computer']) }),
    () => user({ source: pick(['background_wake', 'routine']) }),
    () => user({ source: 'project_thread', threadReason: 'report' }),
    () => ({ type: 'agent_message', agentId: agentId(), turnId: 't', ...(next() < 0.7 ? { messageId: 'm' } : {}) }),
    () => ({ type: 'turn_result', agentId: agentId(), turnId: 't', ...(next() < 0.8 ? { driver: pick(['claude', 'codex']) } : {}), ...(next() < 0.1 ? { routineOutcome: 'reported' } : {}) }),
    () => ({ type: 'agent_relay', phase: pick(['received', 'sent']), agentId: 'sage', peerAgentId: 'marlow', pairChatId: 'pair', turnId: 't', relayId: 'r' }),
    // Neither a compaction nor a rollover bounds what a turn reads.
    () => ({ type: 'system_note', kind: 'info', text: pick([LIVE_COMPACT_DONE, ROLLOVER_COMPACT_DONE]) }),
  ]
  const busy = pick([0.01, 0.1, 0.6])
  const placed = Array.from({ length }, (): Placed => next() < busy
    ? pick(kinds)() : { type: 'tool_use', agentId: 'sage', turnId: 't', toolCallId: 'c', tool: 'Read' })
  for (let count = Math.floor(next() * 4); count > 0; count -= 1) {
    const at = Math.max(0, length - pick(EDGES) - Math.floor(next() * 2))
    const near = Math.max(0, at - Math.floor(next() * 150))
    placed[at] = pick([
      clear(), clear(), clear(`evt_${near}`), clear('evt_0'), clear('evt_1', `evt_${near}`), clear('gone'),
      clear(`evt_${Math.min(length - 1, at + 1)}`),
    ])
  }
  const events = placed.map((event, index) => {
    const { mention = '', ...rest } = event
    return { id: `evt_${index}`, ts: index, ...(event.type === 'user_message' || event.type === 'agent_message' ? { text: `said ${index} ${mention as string}` } : {}), ...rest } as ThreadEvent
  })
  const through = pick([undefined, 'gone', `evt_${Math.max(0, length - pick(EDGES))}`, `evt_${Math.floor(next() * length)}`])
  return { events, summary: through === undefined ? undefined : { summary: 'What came before.', throughEventId: through } as ChatSummary }
}

/** The reads a turn does, over a list, with a count of the times it took the whole chat. */
function storeOf(events: readonly ThreadEvent[], summary: ChatSummary | undefined, windows: boolean) {
  const read = { whole: 0 }
  const store = {
    getChat: async (id: string) => id === 'pair' ? PAIR : DM,
    getChatSummary: async () => summary,
    getSideSession: async () => undefined,
    loadEvents: async (id: string) => {
      if (id === 'pair') return PAIR_EVENTS
      read.whole += 1
      return events
    },
    loadNewestThread: async (_: string, limit: number) => windows
      ? { events: events.slice(-limit), more: events.length > limit, sync: { epoch: 'e', rev: 0 } }
      : { events, more: false, sync: { epoch: 'e', rev: 0 } },
    hasStartedUserBefore: async (_: string, before: string) => events.slice(0, events.findIndex((event) => event.id === before))
      .some((event) => event.type === 'user_message' && event.dispatchState === 'started'),
  } as unknown as Store
  return { read, context: createTurnContext({ store, agents: () => AGENTS }) }
}

describe('what a turn reads after /clear', () => {
  it('is the same from the end of the chat as from all of it, for every place and kind of boundary', async () => {
    const next = numbers(11)
    const tally = { short: 0, shortFresh: 0, whole: 0 }
    for (let round = 0; round < 400; round += 1) {
      const { events, summary } = randomChat(next)
      const windowed = storeOf(events, summary, true)
      const all = storeOf(events, summary, false)
      const boundary = events.reduce((last, event, index) => event.type === 'system_note' && event.contextBoundary !== undefined ? index : last, -1)
      const note = events[boundary]
      const kept = note?.type === 'system_note' ? note.contextBoundary?.keepEventIds ?? [] : []
      for (const agentId of ['sage', 'marlow']) for (const driver of ['claude', 'codex'] as const) for (const turn of [
        { sessionId: 's' }, { sessionId: undefined }, { sessionId: 's', reviewHop: true },
        { sessionId: undefined, routineOnly: true }, { sessionId: 's', catchUpOverride: [] },
      ]) {
        const input = { chatId: 'dm', agentId, driver, room: DM, cwd: '/tmp/manor-test/dm', allowComputerTarget: true, ...turn }
        windowed.read.whole = 0
        const prepared = await windowed.context.prepareAttempt(input)
        expect(prepared, `round ${round}, ${agentId} on ${driver}, ${JSON.stringify(turn)}`).toEqual(await all.context.prepareAttempt(input))
        // Said outright as well, because nothing worse can happen here.
        expect(prepared.catchUp.filter((event) => event.ts <= boundary && !kept.includes(event.id))).toEqual([])
        if (boundary === -1 || events.length <= 200) continue
        if (windowed.read.whole > 0) tally.whole += 1
        else tally[turn.sessionId === undefined ? 'shortFresh' : 'short'] += 1
      }
    }
    // Both ways are taken often, so neither answer is right by never being tried.
    for (const count of Object.values(tally)) expect(count).toBeGreaterThan(300)
  }, 60_000)

  it('does not load a long chat for the first or the second turn after it', async () => {
    const seen: TurnInput[] = []
    const driver: Driver = {
      startTurn(input) {
        seen.push(input)
        const queue = new AsyncQueue<RuntimeEvent>()
        queue.push({ type: 'result', text: 'Answered.', sessionId: input.sessionId ?? 'fresh' })
        queue.close()
        return { events: queue, stop: () => queue.close() }
      },
    }
    const agents: AgentConfig[] = [sage]
    const store = createMemoryStore({ agents })
    const { id: chatId } = await store.createChat({ kind: 'dm', memberIds: [sage.id] })
    for (let turn = 0; turn < 100; turn += 1) {
      await store.appendEvent(chatId, { type: 'user_message', text: `Old ${turn}`, mentions: [], dispatchState: 'completed' })
      await store.appendEvent(chatId, { type: 'agent_message', agentId: sage.id, turnId: `t${turn}`, messageId: `m${turn}`, text: 'Old answer' })
      await store.appendEvent(chatId, { type: 'turn_result', agentId: sage.id, turnId: `t${turn}`, driver: 'mock' })
    }
    const orchestrator = new Orchestrator({
      agents: () => agents, store, mcpServers: () => [], skills: () => [], resolveDriver: () => driver,
      ensureScratchDir: scratchFor, emit: () => undefined,
    })
    // The first message since the server started looks through the whole DM for untold reactions, once.
    await orchestrator.submitUserMessage(chatId, 'Old question')
    seen.length = 0
    await orchestrator.submitUserMessage(chatId, '/clear')
    const loads = vi.spyOn(store, 'loadEvents')
    await orchestrator.submitUserMessage(chatId, 'First')
    await orchestrator.submitUserMessage(chatId, 'Second')
    expect(loads.mock.calls.filter(([id]) => id === chatId)).toEqual([])
    expect(seen.map((input) => [input.sessionId, input.isFullCatchUp])).toEqual([[undefined, true], ['fresh', false]])
    expect(JSON.stringify(seen.map((input) => input.catchUp))).not.toContain('Old')
  })
})
