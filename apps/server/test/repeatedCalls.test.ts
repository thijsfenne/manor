import type { Driver, RuntimeEvent, ThreadEvent, TurnInput } from '@manor/contracts'
import { describe, expect, it, vi } from 'vitest'
import { describeTool } from '../src/drivers/toolActivity.js'
import { Orchestrator } from '../src/orchestrator.js'
import { createRepeatWatch, REPEATED_CALL_LIMIT } from '../src/repeatedCalls.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { roster, scratchFor, scripted, seededChat } from './helpers.js'

type ToolUse = Extract<RuntimeEvent, { type: 'tool_use' }>

async function harness(driver: Driver) {
  const store = createMemoryStore({ agents: roster })
  const { chatId } = await seededChat(store)
  const orchestrator = new Orchestrator({
    agents: () => roster,
    store,
    mcpServers: () => [],
    skills: () => [],
    resolveDriver: () => driver,
    ensureScratchDir: scratchFor,
    emit: () => undefined,
  })
  return { orchestrator, store, chatId }
}

/** One call and its result, with the arguments the driver would describe. */
const call = (id: string, input: unknown, tool = 'mcp__mail__mail_read'): RuntimeEvent[] => [
  { type: 'tool_use', toolCallId: id, ...describeTool(tool, input) },
  { type: 'tool_result', toolCallId: id, outcome: 'success' },
]

const loop = (prefix: string, input: unknown = { uid: 7 }): RuntimeEvent[] =>
  Array.from({ length: REPEATED_CALL_LIMIT }, (_, index) => call(`${prefix}-${index}`, input)).flat()

const answer = (text: string, sessionId = 'session-1'): RuntimeEvent[] => [
  { type: 'message', messageId: `m-${text}`, text },
  { type: 'result', text, sessionId },
]

const notes = (events: readonly ThreadEvent[]) =>
  events.flatMap((event) => event.type === 'system_note' ? [event.text] : [])

const replies = (events: readonly ThreadEvent[]) =>
  events.flatMap((event) => event.type === 'agent_message' ? [event.text] : [])

describe('repeated tool calls', () => {
  it('fires once, at the limit, for identical calls only', () => {
    const watch = createRepeatWatch()
    const use = (input: unknown, extra: Partial<ToolUse> = {}): ToolUse => ({ type: 'tool_use', ...describeTool('mcp__mail__mail_read', input), ...extra })
    expect([1, 2, 3, 4, 5].map(() => watch.observe(use({ uid: 7 })))).toEqual([false, false, true, false, false])
    // Same tool, same summary, other arguments: never a loop.
    const differing = createRepeatWatch()
    expect([1, 2, 3, 4].map((uid) => differing.observe(use({ uid })))).toEqual([false, false, false, false])
    // Waiting on a helper is polling by design, and a helper's own calls are not this agent's.
    const waiting = createRepeatWatch()
    const poll: ToolUse = { type: 'tool_use', ...describeTool('mcp__manor__task_result', { taskId: 't1' }) }
    expect([1, 2, 3].map(() => waiting.observe(poll))).toEqual([false, false, false])
    expect([1, 2, 3].map(() => waiting.observe(use({ uid: 7 }, { parentToolCallId: 'helper' })))).toEqual([false, false, false])
    const nativeWait = createRepeatWatch()
    expect([1, 2, 3].map(() => nativeWait.observe({ type: 'tool_use', ...describeTool('manage_task', { Action: 'status' }) }))).toEqual([false, false, false])
    const namesake = createRepeatWatch()
    expect([1, 2, 3].map(() => namesake.observe({ type: 'tool_use', ...describeTool('mcp__jobs__manage_task', { run: 1 }) }))).toEqual([false, false, true])
    // A call announced before its arguments has no identity yet.
    const unknown = createRepeatWatch()
    expect([1, 2, 3].map(() => unknown.observe(use(undefined)))).toEqual([false, false, false])
  })

  it('acts once on calls sent together, at the first run\'s result', async () => {
    const seen: TurnInput[] = []
    const order: string[] = []
    const steer = vi.fn(async (_event: ThreadEvent) => {
      order.push('nudge')
      return 'accepted' as const
    })
    const uses = Array.from({ length: 6 }, (_, index): RuntimeEvent => ({ type: 'tool_use', toolCallId: `p-${index}`, ...describeTool('mcp__mail__mail_read', { uid: 7 }) }))
    const results = uses.map((_, index): RuntimeEvent => ({ type: 'tool_result', toolCallId: `p-${index}`, outcome: 'success' }))
    const inner = scripted(() => [...uses, ...results, ...answer('Found it.')], seen)
    const { orchestrator, store, chatId } = await harness({ startTurn: (input) => ({ ...inner.startTurn(input), steer }) })
    const append = store.appendEvent.bind(store)
    vi.spyOn(store, 'appendEvent').mockImplementation((id, event) => {
      if (event.type === 'tool_result') order.push(event.toolCallId)
      return append(id, event)
    })

    await orchestrator.submitUserMessage(chatId, '@Sage find the mail')

    expect(steer).toHaveBeenCalledTimes(1)
    expect(order.slice(0, 4)).toEqual(['p-0', 'p-1', 'p-2', 'nudge'])
    expect(replies(await store.loadEvents(chatId))).toEqual(['Found it.'])
  })

  it('starts the count over after acting, so calls sent with the run do not count toward the next', async () => {
    const steer = vi.fn(async (_event: ThreadEvent) => 'accepted' as const)
    const uses = Array.from({ length: 5 }, (_, index): RuntimeEvent => ({ type: 'tool_use', toolCallId: `p-${index}`, ...describeTool('mcp__mail__mail_read', { uid: 7 }) }))
    const results = uses.map((_, index): RuntimeEvent => ({ type: 'tool_result', toolCallId: `p-${index}`, outcome: 'success' }))
    const inner = scripted(() => [...uses, ...results, ...call('after', { uid: 7 }), ...answer('Found it.')], [])
    const { orchestrator, store, chatId } = await harness({ startTurn: (input) => ({ ...inner.startTurn(input), steer }) })

    await orchestrator.submitUserMessage(chatId, '@Sage find the mail')

    expect(steer).toHaveBeenCalledTimes(1)
    expect(replies(await store.loadEvents(chatId))).toEqual(['Found it.'])
  })

  it('does not end the turn for a loop while the nudge is still being delivered', async () => {
    const steer = vi.fn((_event: ThreadEvent) => new Promise<'accepted'>(() => undefined))
    const inner = scripted(() => [...loop('a'), ...loop('b'), ...answer('Found it.')], [])
    const { orchestrator, store, chatId } = await harness({ startTurn: (input) => ({ ...inner.startTurn(input), steer }) })

    await orchestrator.submitUserMessage(chatId, '@Sage find the mail')

    expect(replies(await store.loadEvents(chatId))).toEqual(['Found it.'])
  })

  it('steers the nudge into a runtime that takes mid-turn input, once', async () => {
    const seen: TurnInput[] = []
    const steer = vi.fn(async (_event: ThreadEvent) => 'accepted' as const)
    const inner = scripted(() => [...loop('a'), ...call('b', { uid: 8 }), ...answer('Found it.')], seen)
    const { orchestrator, store, chatId } = await harness({ startTurn: (input) => ({ ...inner.startTurn(input), steer }) })

    await orchestrator.submitUserMessage(chatId, '@Sage find the mail')

    expect(seen).toHaveLength(1)
    expect(steer).toHaveBeenCalledTimes(1)
    expect(steer.mock.calls[0]?.[0]).toMatchObject({ type: 'system_note', text: expect.stringContaining('3 times in a row') })
    const events = await store.loadEvents(chatId)
    // Background work: no line in the transcript, and nothing stored as the user's.
    expect(notes(events)).toEqual([])
    expect(events.filter((event) => event.type === 'user_message')).toHaveLength(1)
    expect(replies(events)).toEqual(['Found it.'])
  })

  it('does not nudge for calls whose arguments differ', async () => {
    const seen: TurnInput[] = []
    const steer = vi.fn(async (_event: ThreadEvent) => 'accepted' as const)
    const inner = scripted(() => [...call('a', { uid: 1 }), ...call('b', { uid: 2 }), ...call('c', { uid: 3 }), ...answer('Read all three.')], seen)
    const { orchestrator, store, chatId } = await harness({ startTurn: (input) => ({ ...inner.startTurn(input), steer }) })

    await orchestrator.submitUserMessage(chatId, '@Sage read them')

    expect(steer).not.toHaveBeenCalled()
    expect(notes(await store.loadEvents(chatId))).toEqual([])
  })

  it('stops and resumes the same session with the nudge where the runtime takes no mid-turn input', async () => {
    const seen: TurnInput[] = []
    const driver = scripted((_input, attempt) => attempt === 1 ? answer('Hello.')
      // Everything after the third result belongs to an attempt Manor already stopped.
      : attempt === 2 ? [...loop('a'), ...call('late', { uid: 9 }), ...answer('Never shown.')]
        : answer('Tried the search instead.'), seen)
    const { orchestrator, store, chatId } = await harness(driver)

    await orchestrator.submitUserMessage(chatId, '@Sage hi')
    await orchestrator.submitUserMessage(chatId, '@Sage find the mail')

    expect(seen).toHaveLength(3)
    expect(seen[2]?.sessionId).toBe('session-1')
    expect(seen[2]?.catchUp).toEqual([expect.objectContaining({ type: 'system_note', text: expect.stringContaining('mcp__mail__mail_read') })])
    const events = await store.loadEvents(chatId)
    expect(notes(events)).toEqual([])
    expect(events.some((event) => event.type === 'tool_use' && event.toolCallId === 'late')).toBe(false)
    expect(replies(events)).toEqual(['Hello.', 'Tried the search instead.'])
    expect(events.filter((event) => event.type === 'turn_result')).toHaveLength(2)
  })

  it('ends the turn at a second loop after the nudge', async () => {
    const seen: TurnInput[] = []
    const steer = vi.fn(async (_event: ThreadEvent) => 'accepted' as const)
    const open: RuntimeEvent = { type: 'tool_use', toolCallId: 'open', ...describeTool('Grep', { pattern: 'port' }) }
    const inner = scripted(() => [...loop('a'), open, ...loop('b', { uid: 8 }), ...call('late', { uid: 9 }), ...answer('Never shown.')], seen)
    const { orchestrator, store, chatId } = await harness({ startTurn: (input) => ({ ...inner.startTurn(input), steer }) })

    await orchestrator.submitUserMessage(chatId, '@Sage find the mail')

    expect(seen).toHaveLength(1)
    expect(steer).toHaveBeenCalledTimes(1)
    const events = await store.loadEvents(chatId)
    expect(notes(events)).toEqual([])
    expect(events.some((event) => event.type === 'tool_use' && event.toolCallId === 'late')).toBe(false)
    // A call still running when the turn ends does not stay open.
    expect(events.find((event) => event.type === 'tool_result' && event.toolCallId === 'open')).toMatchObject({ outcome: 'stopped' })
    expect(events.filter((event) => event.type === 'agent_message')).toEqual([])
    expect(events.filter((event) => event.type === 'turn_result')).toHaveLength(1)
  })

  it.each(['session', 'dm', 'group'] as const)('ends a %s turn when the resumed attempt loops again', async (kind) => {
    const seen: TurnInput[] = []
    const driver = scripted((_input, attempt) => attempt === 1 ? loop('a') : [...loop('b'), ...answer('Never shown.')], seen)
    const { orchestrator, store, chatId } = await harness(driver)
    const roomId = kind === 'session' ? chatId
      : (await store.createChat(kind === 'dm' ? { kind, memberIds: ['sage'] } : { kind, memberIds: ['sage', 'smith'] })).id

    await orchestrator.submitUserMessage(roomId, '@Sage find the mail')

    // The second loop ended the turn: no third attempt, no answer and no line.
    expect(seen).toHaveLength(2)
    // A first turn has no session to resume, so the retry reads the thread and then the nudge.
    expect(seen[1]?.sessionId).toBeUndefined()
    expect(seen[1]?.catchUp.at(-1)).toMatchObject({ type: 'system_note', text: expect.stringContaining('different approach') })
    const events = await store.loadEvents(roomId)
    expect(replies(events)).toEqual([])
    expect(notes(events)).toEqual([])
  })
})
