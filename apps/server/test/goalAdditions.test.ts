import type { Driver, RuntimeEvent, TurnInput } from '@manor/contracts'
import { describe, expect, it, vi } from 'vitest'
import { AsyncQueue } from '../src/asyncQueue.js'
import { interactionMcpAttachment } from '../src/mcp/interactionAttachment.js'
import { Orchestrator } from '../src/orchestrator.js'
import { RuntimeDiagnostics } from '../src/runtimeDiagnostics.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { GOAL_CONTINUE_NUDGE } from '../src/turnRunner.js'
import { roster, scratchFor, seededChat, until } from './helpers.js'

interface Attempt {
  input: TurnInput
  /** What the provider was handed mid-turn; `read` is the model's next request taking it in. */
  added: { read: () => void }[]
  say(...events: RuntimeEvent[]): void
  end(text: string): void
  fail(): void
}

/** A Single goal Session whose lead and subagents run until the test ends each attempt. */
async function session(steering: 'live' | 'restart') {
  const attempts: Attempt[] = []
  const provider = { refuses: false }
  const driver: Driver = {
    startTurn(input) {
      const queue = new AsyncQueue<RuntimeEvent>()
      const attempt: Attempt = {
        input, added: [],
        fail() {
          queue.push({ type: 'error', message: 'provider fell over' })
          queue.close()
        },
        say: (...events) => { for (const event of events) queue.push(event) },
        end(text) {
          queue.push({ type: 'result', text, sessionId: `s-${input.threadId}` })
          queue.close()
        },
      }
      attempts.push(attempt)
      return {
        events: queue,
        stop: () => queue.close(),
        ...(steering === 'restart' ? {} : {
          steer: async (_event: unknown, onRead?: () => void) => {
            if (provider.refuses) return 'refused' as const
            attempt.added.push({ read: () => onRead?.() })
            return 'accepted' as const
          },
        }),
      }
    },
  }
  const store = createMemoryStore({ bots: roster })
  const { projectId } = await seededChat(store)
  let live = { chatId: '', botId: '', turnId: '' }
  const orchestrator = new Orchestrator({
    bots: () => roster, store, mcpServers: () => [], skills: () => [], resolveDriver: () => driver,
    ensureScratchDir: scratchFor, emit: () => undefined,
    // As in the real server, where it wraps every turn's handle.
    diagnostics: new RuntimeDiagnostics(),
    interactionMcp: (chatId, bot, turnId, allowAsk, permissions) => {
      live = { chatId, botId: bot.id, turnId }
      return interactionMcpAttachment('http://127.0.0.1:8787/internal/user-input', 'capability', { allowAsk, allowGoal: permissions?.allowGoal === true })
    },
  })
  const source = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
  const { handoff } = await store.reserveWorkHandoff({
    sourceChatId: source.id, sourceTurnId: 'proposal', projectId, projectName: 'Manor', title: 'Fix the bug',
    task: 'Fix the bug.', authorBotId: 'sage', leadBotId: 'smith', leadBotName: 'Smith', supportingBotIds: [], supportingBotNames: [],
  })
  const chatId = (await store.materializeWorkHandoff(handoff.id, { driver: 'claude', model: 'claude-opus-5', effort: 'high' })).workChatId!
  await store.acceptWorkHandoff(chatId)

  const lead = () => attempts.filter(({ input }) => input.threadId === chatId)
  const nudges = () => lead().filter(({ input }) =>
    input.catchUp.some((event) => event.type === 'system_note' && event.text === GOAL_CONTINUE_NUDGE)).length
  /** The lead's `goal_reached`, the broker call and its row, as a CLI makes them. */
  const reach = async (result: string) => {
    expect(await orchestrator.recordGoalClaims(live, [{ claim: 'Fixed.', level: 'stated' }], { result })).toHaveProperty('note')
    lead().at(-1)!.say(
      { type: 'tool_use', toolCallId: `goal ${result}`, tool: 'mcp__manor__goal_reached' },
      { type: 'tool_result', toolCallId: `goal ${result}`, outcome: 'success' },
    )
  }
  /** Starts a subagent in the background from the lead's running turn. */
  const delegate = async () => {
    const before = attempts.length
    await orchestrator.subagents.delegate(live, { task: 'Review it.', model: 'claude-sonnet-5-6', effort: 'high', wait: false })
    await until(() => attempts.length > before, 'the subagent')
  }
  const add = async (text: string) => {
    const reachedProvider = () => attempts.reduce((count, attempt) => count + 1 + attempt.added.length, 0)
    const before = reachedProvider()
    void orchestrator.submitUserMessage(chatId, text)
    await until(() => reachedProvider() > before, 'the addition to reach the provider')
  }
  return {
    store, orchestrator, provider, attempts, lead, nudges, reach, delegate, add, chatId,
    /** Starts the Session; the returned function waits for the chain to end. */
    begin: async () => {
      const running = orchestrator.submitUserMessage(chatId, 'Fix the bug.')
      await until(() => lead().length === 1, 'the first turn')
      return () => running
    },
    report: async () => (await store.workHandoffForTarget(chatId))?.goalReport?.result,
  }
}

describe('an addition and goal_reached in one turn', () => {
  it.each(['live', 'restart'] as const)('publishes a goal_reached made after the addition was read (%s steering)', async (steering) => {
    const h = await session(steering)
    const ended = await h.begin()
    await h.add('Also fix the second one.')
    h.lead()[0]!.added[0]?.read()
    await h.reach('Both fixed.')
    h.lead().at(-1)!.end('Both fixed.')
    await ended()

    expect(await h.report()).toBe('Both fixed.')
    expect(h.lead()).toHaveLength(steering === 'live' ? 1 : 2)
    expect(h.nudges()).toBe(0)
  })

  it.each(['before the addition', 'while the addition waits to be read'] as const)('voids a goal_reached made %s and asks for the result again', async (when) => {
    const h = await session('live')
    const ended = await h.begin()
    if (when === 'before the addition') await h.reach('First only.')
    await h.add('Also fix the second one.')
    if (when !== 'before the addition') await h.reach('First only.')
    h.lead()[0]!.added[0]!.read()
    h.lead()[0]!.end('Looking at the second one.')
    await until(() => h.lead().length === 2, 'the request for a result')
    expect(await h.report()).toBeUndefined()

    await h.reach('Both fixed.')
    h.lead()[1]!.end('Both fixed.')
    await ended()
    expect(await h.report()).toBe('Both fixed.')
    expect(h.nudges()).toBe(1)
  })

  it('voids a result again when only the first of two additions was read', async () => {
    const h = await session('live')
    const ended = await h.begin()
    await h.add('Also fix the second one.')
    h.lead()[0]!.added[0]!.read()
    await h.add('And the third.')
    await h.reach('Two fixed.')
    h.lead()[0]!.end('Two fixed.')
    await until(() => h.lead().length === 2, 'the request for a result')
    expect(await h.report()).toBeUndefined()
    await h.reach('Three fixed.')
    h.lead()[1]!.end('Three fixed.')
    await ended()
    expect(await h.report()).toBe('Three fixed.')
  })

  it.each([true, false])('asks once for a voided result after the background work it left wakes the Session (then reported: %s)', async (reports) => {
    const h = await session('live')
    const ended = await h.begin()
    await h.delegate()
    const child = h.attempts[1]!
    await h.reach('First only.')
    await h.add('Also fix the second one.')
    h.lead()[0]!.added[0]!.read()
    h.lead()[0]!.end('Both fixed, waiting for the review.')
    await ended()
    // The wake comes first: nobody is asked for a result while the review still runs.
    expect(h.lead()).toHaveLength(1)

    child.end('No findings.')
    await until(() => h.lead().length === 2, 'the wake')
    expect(h.nudges()).toBe(0)
    h.lead()[1]!.end('The review is clean, click Confirm.')
    await until(() => h.lead().length === 3, 'the request for a result')
    expect(h.nudges()).toBe(1)
    if (reports) await h.reach('Both fixed.')
    h.lead()[2]!.end('Done.')
    await h.orchestrator.runExclusive(h.chatId, async () => undefined)

    expect(await h.report()).toBe(reports ? 'Both fixed.' : undefined)
    expect(h.lead()).toHaveLength(3)
    expect((await h.store.loadEvents(h.chatId)).some((event) => event.type === 'system_note' && event.text.includes('stopped before finishing'))).toBe(!reports)
  })

  it('keeps an unread addition unread when a later one restarts a resumed session without it', async () => {
    const h = await session('live')
    const first = await h.begin()
    h.lead()[0]!.end('Which bug?')
    await first()
    const second = h.orchestrator.submitUserMessage(h.chatId, 'The first.')
    await until(() => h.lead().length === 2, 'the second turn')
    await h.add('Also fix the second one.')
    h.provider.refuses = true
    await h.add('And the third.')
    expect(h.lead()[2]!.input.catchUp.some((event) => event.type === 'user_message' && event.text === 'Also fix the second one.')).toBe(false)
    await h.reach('First and third fixed.')
    h.lead()[2]!.end('First and third fixed.')
    await until(() => h.nudges() === 1, 'the request for a result')
    expect(await h.report()).toBeUndefined()
    h.lead()[3]!.end('Not done.')
    await second
  })

  it.each([true, false])('carries an addition into the next restart unless the model answered it (answered: %s)', async (answered) => {
    const h = await session('live')
    const first = await h.begin()
    h.lead()[0]!.end('Which bug?')
    await first()
    const second = h.orchestrator.submitUserMessage(h.chatId, 'The first.')
    await until(() => h.lead().length === 2, 'the second turn')
    h.provider.refuses = true
    await h.add('Also fix the second one.')
    // Neither is an answer: the provider reports them before the model reads the prompt.
    h.lead()[2]!.say({ type: 'compaction', phase: 'start' }, { type: 'tool_use', tool: 'codex', detail: 'Reconnecting' })
    await vi.waitFor(async () => expect(await h.store.loadEvents(h.chatId)).toContainEqual(expect.objectContaining({ type: 'tool_use', tool: 'codex' })))
    if (answered) {
      h.lead()[2]!.say({ type: 'message', messageId: 'm', text: 'On the second one.' })
      await vi.waitFor(async () => expect(await h.store.loadEvents(h.chatId)).toContainEqual(expect.objectContaining({ type: 'bot_message', text: 'On the second one.' })))
    }
    await h.add('And the third.')
    const prompt = h.lead()[3]!.input.catchUp.flatMap((event) => event.type === 'user_message' ? [event.text] : [])
    expect(prompt).toEqual([...(answered ? [] : ['Also fix the second one.']), 'And the third.'])
    await h.reach('All fixed.')
    h.lead()[3]!.end('All fixed.')
    await second
    expect(await h.report()).toBe('All fixed.')
    expect(h.nudges()).toBe(0)
  })

  /** A Session whose voided result waits for the review it left running, woken by that review. */
  const woken = async () => {
    const h = await session('live')
    const ended = await h.begin()
    await h.delegate()
    await h.reach('First only.')
    await h.add('Also fix the second one.')
    h.lead()[0]!.end('Waiting for the review.')
    await ended()
    h.attempts[1]!.end('No findings.')
    await until(() => h.lead().length === 2, 'the wake')
    return h
  }

  it('still owes the result when the turn it asked for only starts more background work', async () => {
    const h = await woken()
    h.lead()[1]!.end('Clean.')
    await until(() => h.lead().length === 3, 'the request for a result')
    await h.delegate()
    h.lead()[2]!.end('One more review.')
    await until(() => h.orchestrator.activeTurn(h.chatId) === undefined, 'the turn to end')
    h.attempts.at(-1)!.end('Still none.')
    await until(() => h.lead().length === 4, 'the second wake')
    h.lead()[3]!.end('Clean, click Confirm.')
    await until(() => h.lead().length === 5, 'the second request')
    h.lead()[4]!.end('Done.')
    await h.orchestrator.runExclusive(h.chatId, async () => undefined)
    expect(h.lead()).toHaveLength(5)
    expect(h.nudges()).toBe(2)
  })

  it('no longer asks for a voided result after a failed turn', async () => {
    const h = await woken()
    h.lead()[1]!.fail()
    await h.orchestrator.runExclusive(h.chatId, async () => undefined)
    const asked = h.orchestrator.submitUserMessage(h.chatId, 'What happened?')
    await until(() => h.lead().length === 3, 'the answer')
    h.lead()[2]!.end('The provider failed.')
    await asked
    expect(h.lead()).toHaveLength(3)
  })

  it.each(['during', 'after'] as const)('no longer asks for a voided result once the user stopped the background work %s its turn', async (when) => {
    const h = await session('live')
    const ended = await h.begin()
    await h.delegate()
    await h.reach('First only.')
    await h.add('Also fix the second one.')
    if (when === 'during') await h.orchestrator.stopBackgroundWork(h.chatId)
    h.lead()[0]!.end('Waiting for the review.')
    await ended()
    if (when === 'after') await h.orchestrator.stopBackgroundWork(h.chatId)

    const asked = h.orchestrator.submitUserMessage(h.chatId, 'What did it say?')
    await until(() => h.lead().length === 2, 'the answer')
    h.lead()[1]!.end('Nothing yet.')
    await asked
    expect(h.lead()).toHaveLength(2)
  })
})
