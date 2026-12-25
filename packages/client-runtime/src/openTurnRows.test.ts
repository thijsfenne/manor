import type { ThreadEvent } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { chatSubagents } from './turnTrace'
import { emptyThread, rowsOf, sameStructure, type LiveTurn, type Row } from './state'

/**
 * A step of an open turn continues from the rows already built; every other event replays the
 * thread. Both must say the same, so a random thread is read the way it grew and once more from
 * copies of its events, which no earlier projection knows.
 */

type Kind = 'dm' | 'project'
type Turn = { turnId: string; agentId: string; calls: string[]; message?: string }

function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

/** Frozen all the way down, so a later projection that writes to what an earlier one handed out throws. */
function freeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const inner of Object.values(value)) freeze(inner)
  return value
}

class RandomThread {
  events: ThreadEvent[] = []
  open: Turn[] = []
  private ended: Turn[] = []
  private older: ThreadEvent[]
  private count = 0
  private next: () => number

  constructor(seed: number) {
    this.next = random(seed)
    this.older = Array.from({ length: 4 }, (_, index) => this.event(index % 2 === 0
      ? { type: 'user_message', text: 'Earlier', mentions: [] }
      : { type: 'tool_use', turnId: 'turn-0', agentId: 'sage', toolCallId: `old-${index}`, tool: 'Read' }))
  }

  chance = (share: number): boolean => this.next() < share
  pick = <T>(list: readonly T[]): T => list[Math.floor(this.next() * list.length)]!

  private event(body: Record<string, unknown>): ThreadEvent {
    this.count += 1
    return freeze({ id: `evt_${this.count}`, ts: this.count * 1000, ...body }) as unknown as ThreadEvent
  }

  private add(body: Record<string, unknown>): void {
    this.events = [...this.events, this.event(body)]
  }

  private rewrite(index: number, change: Record<string, unknown>): void {
    this.events = this.events.map((event, at) => at === index ? freeze({ ...event, ...change }) as ThreadEvent : event)
  }

  liveTurns(): LiveTurn[] {
    return this.open.filter((turn) => turn.turnId.length % 2 === 0).map((turn) => ({
      turnId: turn.turnId, agentId: turn.agentId, messages: [], state: 'running', startedAt: 1,
    }))
  }

  grow(): void {
    if (this.open.length === 0 || this.chance(0.04)) return this.start()
    const turn = this.pick(this.open)
    if (this.chance(0.72)) this.step(turn)
    else this.other(turn)
  }

  private start(): void {
    this.add({ type: 'user_message', text: 'Go on', mentions: [], ...this.chance(0.2) ? { source: 'background_wake' } : {} })
    // Older threads used a turn id again after a restart of the server.
    const turnId = this.ended.length > 0 && this.chance(0.2) ? this.pick(this.ended).turnId : `turn-${this.count}`
    this.open.push({ turnId, agentId: this.pick(['sage', 'finch']), calls: [] })
  }

  private step(turn: Turn): void {
    const { turnId, agentId, calls } = turn
    const own = { turnId, agentId, ...calls.length > 0 && this.chance(0.2) ? { parentToolCallId: this.pick(calls) } : {} }
    const kind = this.next()
    if (kind < 0.42) {
      const again = calls.length > 0 && this.chance(0.08)
      const toolCallId = again ? this.pick(calls) : `call-${this.count}`
      calls.push(toolCallId)
      this.add({
        type: 'tool_use', ...own, tool: this.pick(['Read', 'Bash', 'Edit', 'Task', 'mcp__manor__react', 'mcp__work__goal_reached']), detail: 'notes',
        ...this.chance(0.96) ? { toolCallId } : {},
        ...again || this.chance(0.1) ? { background: true } : {},
        ...this.chance(0.2) ? { edits: [{ path: this.pick(['plan.md', 'memory/daily/1.md']), before: 'a', after: 'b' }] } : {},
        ...this.chance(0.1) ? { images: [{ target: 'shot.png', src: '/shot.png' }] } : {},
      })
    } else if (kind < 0.75 && calls.length > 0) {
      this.add({
        type: 'tool_result', turnId, agentId, toolCallId: this.chance(0.03) ? 'unknown' : this.pick(calls), outcome: this.pick(['success', 'success', 'error', 'stopped']),
        ...this.chance(0.2) ? { output: 'All good', reportedModel: 'model-a', edits: [{ path: 'other.md', after: 'c' }] } : {},
      })
    } else if (kind < 0.84) this.add({ type: 'reasoning', ...own, text: 'Thinking' })
    else if (kind < 0.92) this.add({ type: 'todo_update', turnId, agentId, todos: [{ text: 'Draft it', status: this.pick(['pending', 'in_progress', 'completed']) }] })
    else {
      turn.message = `message-${this.count}`
      this.add({
        type: 'agent_message', turnId, agentId, messageId: turn.message, text: this.chance(0.9) ? 'Here is what I found' : '',
        ...this.chance(0.2) ? { images: [{ name: 'shot.png', src: '/shot.png' }] } : {},
      })
    }
  }

  private other(turn: Turn): void {
    const own = { turnId: turn.turnId, agentId: turn.agentId }
    const late = this.ended.length > 0 ? this.pick(this.ended) : turn
    const held = this.pick(this.events)
    this.pick<() => void>([
      () => this.add({ type: 'user_message', text: 'Rather this', mentions: [], steersTurnId: turn.turnId, ...turn.message === undefined ? {} : { steerAfter: { messageId: turn.message, textOffset: 6 } } }),
      () => this.add({ type: 'user_message', text: 'Later', mentions: [], dispatchState: 'pending' }),
      // Behind an event that landed already, or behind one of the next ones, which may be a step.
      () => this.add({ type: 'user_message', text: 'After that', mentions: [], queuedAfter: this.chance(0.3) ? held.id : `evt_${this.count + 3}` }),
      () => { if (late.calls.length > 0) this.add({ type: 'tool_result', turnId: late.turnId, agentId: late.agentId, toolCallId: this.pick(late.calls), outcome: 'success', output: 'Done after all' }) },
      () => this.add({ type: 'file_delivery', ...own, file: this.pick([{ id: 'f1', name: 'plan.html', mime: 'text/html', size: 4, src: '/plan.html' }, { id: 'f2', name: 'plan.pdf', mime: 'application/pdf', size: 4, src: '/plan.pdf' }]) }),
      () => this.add({ type: 'connect_request', ...own, connectId: 'connect-1', kind: 'composio', app: 'gmail' }),
      () => this.add({ type: 'connect_status', connectId: 'connect-1', status: 'connected' }),
      () => this.add({ type: 'outbound_draft', ...own, draftId: `draft-${this.count % 3}`, channel: 'gmail', to: ['a@example.invalid'], body: 'Hello' }),
      () => this.add(this.pick([{ type: 'outbound_draft_closed', draftId: 'draft-1', outcome: 'submitted' }, { type: 'outbound_draft_reopened', draftId: 'draft-1' }])),
      () => this.add({ type: 'user_input_request', ...own, requestId: `ask-${this.count % 4}`, questions: [] }),
      () => this.add({ type: 'user_input_response', ...own, requestId: `ask-${this.count % 4}`, answers: [] }),
      () => this.add({ type: 'agent_relay', phase: 'sent', ...own, relayId: 'relay-1', fromAgentId: turn.agentId, toAgentId: 'finch', text: 'Look?' }),
      () => this.add({ type: 'system_note', kind: 'info', text: 'Wrote it', projectFileWrite: { action: 'write', path: 'notes.md', turnId: this.pick([turn.turnId, `turn-${this.count + 2}`]) } }),
      () => this.add({ type: 'system_note', kind: 'info', text: 'Reached', workGoalHandoffId: 'work-1', agentId: turn.agentId }),
      () => this.add({ type: 'system_note', kind: 'info', text: 'Carried on', ...own, ...this.chance(0.5) ? { trace: true } : {} }),
      // An event changes in place: a reaction, a sent message that starts.
      () => this.rewrite(this.events.indexOf(held), held.type === 'user_message' ? { dispatchState: 'started' } : held.type === 'agent_message' ? { reaction: { emoji: '👍', ts: 1 } } : {}),
      // A reconnect brings the thread again, as other objects.
      () => { this.events = this.events.map((event) => freeze({ ...event })) },
      // Progressive open puts an older stretch in front.
      () => { this.events = [...this.older.splice(-2), ...this.events] },
      () => {
        this.add(this.chance(0.7) ? { type: 'turn_result', ...own, usage: {} } : { type: 'system_note', kind: this.pick(['aborted', 'error']), text: 'Stopped', ...own })
        this.open.splice(this.open.indexOf(turn), 1)
        this.ended.push(turn)
      },
    ])()
  }
}

const thread = (events: ThreadEvent[], liveTurns: LiveTurn[] = []) => ({ ...emptyThread, events, liveTurns })

/** How often `type` was read on the agent's own events: a replay reads it on every one of them. */
function counted(events: readonly ThreadEvent[]): { events: ThreadEvent[]; reads: () => number } {
  let reads = 0
  return {
    events: events.map((event) => event.type === 'user_message' ? event
      : Object.defineProperty({ ...event }, 'type', { enumerable: true, get: () => { reads += 1; return event.type } })),
    reads: () => reads,
  }
}

const toolUse = (id: string, turnId: string) => ({ id, ts: 5, type: 'tool_use', turnId, agentId: 'sage', toolCallId: `call-${id}`, tool: 'Read' }) as ThreadEvent
const toolResult = (id: string, call: string, turnId: string, outcome = 'success') => ({ id, ts: 6, type: 'tool_result', turnId, agentId: 'sage', toolCallId: `call-${call}`, outcome }) as ThreadEvent
const question = (id: string) => ({ id, ts: 4, type: 'user_message', text: 'Go on', mentions: [] }) as unknown as ThreadEvent

describe('rows of a thread whose open turn grows', () => {
  it('say the same as a full replay, and keep every row that did not change', () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const chat = new RandomThread(seed)
      const last = new Map<Kind, Row[]>()
      const drawn = new Map<Kind, { shape: ReturnType<typeof thread>; rows: Row[] }>()
      for (let size = 0; size < 60; size += 1) {
        chat.grow()
        // Sometimes several events land before the next draw.
        if (chat.chance(0.25)) continue
        const copies = chat.events.map((event) => ({ ...event }))
        for (const kind of ['project', 'dm'] as const) {
          // One of the two views is sometimes not on screen.
          if (chat.chance(0.1)) continue
          for (const liveTurns of [[], chat.liveTurns()]) {
            const grown = freeze(rowsOf(thread(chat.events, liveTurns), kind))
            const replayed = rowsOf(thread(copies, liveTurns), kind)
            if (!sameStructure(grown, replayed)) expect({ seed, size, kind, rows: grown }).toEqual({ seed, size, kind, rows: replayed })
            // A view that still draws the array from before gets what it got then.
            const earlier = drawn.get(kind)
            if (earlier !== undefined && !sameStructure(rowsOf(earlier.shape, kind), earlier.rows)) expect(rowsOf(earlier.shape, kind)).toEqual(earlier.rows)
            if (liveTurns.length > 0) drawn.set(kind, { shape: thread(chat.events, liveTurns), rows: grown })
            if (!sameStructure(chatSubagents(grown), chatSubagents(replayed))) expect(chatSubagents(grown)).toEqual(chatSubagents(replayed))
          }
          const idle = rowsOf(thread(chat.events), kind)
          const before = new Map(last.get(kind)?.map((row) => [row.key, row]))
          const redrawn = idle.filter((row) => before.has(row.key) && before.get(row.key) !== row && sameStructure(before.get(row.key), row))
          // A reconnect or an older stretch starts from another first event, so nothing is known there.
          if (last.has(kind) && idle[0] === last.get(kind)![0]) expect(redrawn).toEqual([])
          last.set(kind, idle)
        }
      }
    }
  }, 30_000)

  // What a next step needs and the turn's own row does not hold, each once by name.
  it.each<[string, ThreadEvent[]]>([
    ['pictures after a delivered page stay hidden', [
      { id: 'page', ts: 5, type: 'file_delivery', turnId: 'live', agentId: 'sage', file: { id: 'f1', name: 'plan.html', mime: 'text/html', size: 4, src: '/plan.html' } } as ThreadEvent,
      { ...toolUse('shot', 'live'), images: [{ target: 'shot.png', src: '/shot.png' }] } as ThreadEvent,
      { id: 'say', ts: 6, type: 'agent_message', turnId: 'live', agentId: 'sage', text: '', images: [{ name: 'shot.png', src: '/shot.png' }] } as unknown as ThreadEvent,
    ]],
    ['a call id from before a steer still finds its first step', [
      toolUse('one', 'live'), toolResult('one-done', 'one', 'live'),
      { id: 'say', ts: 6, type: 'agent_message', turnId: 'live', agentId: 'sage', messageId: 'm1', text: 'Halfway' } as ThreadEvent,
      { ...question('steer'), steersTurnId: 'live' } as ThreadEvent,
      toolUse('two', 'live'), { ...toolUse('one', 'live'), id: 'one-again' }, toolResult('one-late', 'one', 'live', 'error'),
    ]],
    ['a call id used twice keeps answering for its first step', [
      toolUse('one', 'live'), { ...toolUse('one', 'live'), id: 'one-again' }, toolResult('one-late', 'one', 'live', 'error'),
    ]],
    ['messages queued behind steps stand in the order those steps land', [
      { ...question('second'), queuedAfter: 'step-2' } as ThreadEvent, { ...question('first'), queuedAfter: 'step-1' } as ThreadEvent,
      toolUse('step-1', 'live'), toolUse('step-2', 'live'),
    ]],
  ])('%s', (_name, following) => {
    let events = [question('now'), toolUse('first', 'live')]
    for (const event of following) {
      events = [...events, event]
      for (const kind of ['project', 'dm'] as const) {
        expect(rowsOf(thread(events), kind)).toEqual(rowsOf(thread(events.map((copy) => ({ ...copy }))), kind))
      }
    }
  })

  it('reads none of a 2,000-row thread again for a tool event', () => {
    const past = Array.from({ length: 1000 }, (_, index) => [
      question(`q${index}`), toolUse(`u${index}`, `t${index}`), toolResult(`r${index}`, `u${index}`, `t${index}`),
      { id: `d${index}`, ts: 7, type: 'turn_result', turnId: `t${index}`, agentId: 'sage', usage: {} } as unknown as ThreadEvent,
    ]).flat()
    const { events, reads } = counted([...past, question('now'), toolUse('first', 'live')])
    let grown = events
    for (const kind of ['project', 'dm'] as const) expect(rowsOf(thread(grown), kind).length).toBeGreaterThan(1000)
    const replay = reads()
    expect(replay).toBeGreaterThan(3000)

    for (const event of [toolResult('r-first', 'first', 'live'), toolUse('second', 'live'), toolResult('r-second', 'second', 'live')]) {
      grown = [...grown, event]
      for (const kind of ['project', 'dm'] as const) rowsOf(thread(grown), kind)
    }
    expect(reads()).toBe(replay)
    const turn = rowsOf(thread(grown), 'project').at(-1)
    expect(turn?.kind === 'turn' && turn.activities.map((step) => step.kind === 'tool' && step.status)).toEqual(['done', 'done'])
  })
})
