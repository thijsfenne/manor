import type { ChatKind, ServerMessage, ThreadEvent, TurnRuntime } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { providerSwitches } from './providerSwitches'
import { emptyThread, reduceThread, type ThreadState } from './threadState'
import { projectThreadFeed, rowsOf } from './transcriptState'
import { emptyWorkspace, reduce } from './workspaceState'

const opus: TurnRuntime = { driver: 'claude', model: 'claude-opus-5-5' }
const sonnet: TurnRuntime = { driver: 'claude', model: 'claude-sonnet-5-5' }
const sol: TurnRuntime = { driver: 'codex', model: 'gpt-6.2-sol' }

let clock = 0
const said = (text: string): ThreadEvent => ({ id: `u${++clock}`, ts: clock, type: 'user_message', text, mentions: [] })
const answered = (turnId: string, runtime?: TurnRuntime): ThreadEvent[] => [
  { id: `m${++clock}`, ts: clock, type: 'agent_message', agentId: 'single', turnId, messageId: 'm', text: 'Done.' },
  {
    id: `r${++clock}`, ts: clock, type: 'turn_result', agentId: 'single', turnId,
    ...(runtime === undefined ? {} : { driver: runtime.driver, ...(runtime.model === undefined ? {} : { promptFingerprint: { system: 's', tools: 't', model: runtime.model } }) }),
  },
]
const thread = (...events: (ThreadEvent | ThreadEvent[])[]): ThreadState => ({ ...emptyThread, events: events.flat(), hasSnapshot: true })
/** The lines a chat shows, as `row key: from → to`. */
const lines = (state: ThreadState, kind: ChatKind = 'project') =>
  [...providerSwitches(rowsOf(state, kind), kind)].map(([key, { from, to }]) => `${key}: ${from.label} → ${to.label}`)
const running = (state: ThreadState, turnId: string) =>
  reduceThread(state, { type: 'turn_state', chatId: 'c', turnId, agentId: 'single', state: 'running', startedAt: ++clock }, clock)
const started = (state: ThreadState, turnId: string, runtime: TurnRuntime) =>
  reduceThread(state, { type: 'turn_runtime', chatId: 'c', turnId, agentId: 'single', runtime }, ++clock)

describe('providerSwitches', () => {
  it('draws a line above the turn after a switch, and another on the switch back', () => {
    expect(lines(thread(said('a'), answered('t1', opus), said('b'), answered('t2', sol), said('c'), answered('t3', sol), said('d'), answered('t4', opus)))).toEqual([
      'turn:t2:single: Opus 5.5 → GPT-6.2 Sol',
      'turn:t4:single: GPT-6.2 Sol → Opus 5.5',
    ])
  })

  it('draws none for another model of the same provider, and the next line names the model that ran last', () => {
    expect(lines(thread(answered('t1', opus), answered('t2', sonnet)))).toEqual([])
    expect(lines(thread(answered('t1', opus), answered('t2', sonnet), answered('t3', sol)))).toEqual(['turn:t3:single: Sonnet 5.5 → GPT-6.2 Sol'])
  })

  it('shows in Sessions and project threads only', () => {
    const switched = thread(answered('t1', opus), answered('t2', sol))
    expect((['project', 'browser', 'dm', 'group', 'run', 'side', 'pair', 'subagent'] as const).filter((kind) => lines(switched, kind).length > 0)).toEqual(['project', 'browser'])
    expect(providerSwitches(rowsOf(switched), undefined).size).toBe(0)
  })

  it('waits for the new model to start: not on the sent message, not on the turn being prepared', () => {
    let state = thread(said('a'), answered('t1', opus), said('b'))
    expect(lines(state)).toEqual([])
    state = running(state, 't2')
    expect(lines(state)).toEqual([])
    state = started(state, 't2', sol)
    expect(lines(state)).toEqual(['turn:t2:single: Opus 5.5 → GPT-6.2 Sol'])
    // Its first words and its result keep the line where it stands.
    for (const event of answered('t2', sol)) state = reduceThread(state, { type: 'event', chatId: 'c', event }, ++clock)
    expect(lines(state)).toEqual(['turn:t2:single: Opus 5.5 → GPT-6.2 Sol'])
  })

  it('stands between the message and the reply', () => {
    const state = started(running(thread(said('a'), answered('t1', opus), said('b')), 't2'), 't2', sol)
    const rows = rowsOf(state, 'project')
    const at = rows.findIndex((row) => providerSwitches(rows, 'project').has(row.key))
    expect(rows[at - 1]).toMatchObject({ kind: 'event', event: { text: 'b' } })
    expect(at).toBe(rows.length - 1)
  })

  it('ignores what the picker says until a turn runs on it', () => {
    let state = thread(answered('t1', opus))
    for (const driver of ['codex', 'claude'] as const) state = reduceThread(state, { type: 'chat_overrides', chatId: 'c', perAgent: { single: { driver } } }, ++clock)
    state = started(running(state, 't2'), 't2', opus)
    expect(lines(state)).toEqual([])
  })

  it('counts a stopped or failed turn that had started, and passes over one that ran on nothing known', () => {
    const stopped = (runtime?: TurnRuntime): ThreadEvent =>
      ({ id: `n${++clock}`, ts: clock, type: 'system_note', kind: 'aborted', text: 'Stopped.', agentId: 'single', turnId: 't2', ...(runtime === undefined ? {} : { runtime }) })
    expect(lines(thread(answered('t1', opus), stopped(sol), answered('t3', opus)))).toEqual([
      'turn:t2:single: Opus 5.5 → GPT-6.2 Sol',
      'turn:t3:single: GPT-6.2 Sol → Opus 5.5',
    ])
    expect(lines(thread(answered('t1', opus), stopped(), answered('t3', opus)))).toEqual([])
    expect(lines(thread(answered('t1', opus), answered('t2'), answered('t3', sol)))).toEqual(['turn:t3:single: Opus 5.5 → GPT-6.2 Sol'])
  })

  it('names the provider where an older turn did not keep its model', () => {
    expect(lines(thread(answered('t1', { driver: 'grok' }), answered('t2', opus)))).toEqual(['turn:t2:single: Grok Build → Opus 5.5'])
  })

  it('keeps a running turn’s line through a reload', () => {
    const events = [said('a'), ...answered('t1', opus), said('b')]
    const snapshot: ServerMessage = {
      type: 'snapshot', chatId: 'c', events, usage: {}, activeTurn: { turnId: 't2', agentId: 'single', startedAt: ++clock, runtime: sol },
    }
    const state = reduce(emptyWorkspace, snapshot)
    expect(lines(state.threads['c']!)).toEqual(['turn:t2:single: Opus 5.5 → GPT-6.2 Sol'])
  })

  it('never draws a line for a wake, running or done, and leaves it to the user’s next turn', () => {
    const wakes: Partial<Extract<ThreadEvent, { type: 'user_message' }>>[] = [{ source: 'background_wake' }, { source: 'project_thread', threadReason: 'report' }]
    for (const wake of wakes) {
      const woke = (): ThreadEvent => ({ ...said(''), ...wake }) as ThreadEvent
      let state = started(running(thread(said('a'), answered('t1', opus), woke()), 't2'), 't2', sol)
      expect(lines(state)).toEqual([])
      for (const event of answered('t2', sol)) state = reduceThread(state, { type: 'event', chatId: 'c', event }, ++clock)
      expect(lines(state)).toEqual([])
      expect(lines(thread(state.events, said('b'), answered('t3', sol)))).toEqual(['turn:t3:single: Opus 5.5 → GPT-6.2 Sol'])
      // A wake folded into the turn of the user's own message does not hide the line.
      expect(lines(thread(said('a'), answered('t1', opus), said('b'), woke(), answered('t2', sol)))).toEqual(['turn:t2:single: Opus 5.5 → GPT-6.2 Sol'])
    }
  })

  it('draws the line in a project thread too', () => {
    const rows = projectThreadFeed(rowsOf(thread(said('a'), answered('t1', opus), said('b'), answered('t2', sol)), 'project'))
    expect([...providerSwitches(rows, 'project').keys()]).toEqual(['turn:t2:single'])
  })
})
