import { describe, expect, it } from 'vitest'
import type { ThreadEvent, TurnInput } from '@manor/contracts'
import { ownerRequest, conversationForPrediction, ReplyPredictions } from '../src/replyPredictions.js'
import type { DraftEvent } from '../src/store.js'
import { scripted } from './helpers.js'
import { guestMessage, scopeOutbound, scopeRefusal, SCOPE_REFUSAL } from '../src/deviceScope.js'

type UserDraft = Extract<DraftEvent, { type: 'user_message' }>
const say = (text: string, rest: Partial<UserDraft> = {}): UserDraft => ({ type: 'user_message', text, mentions: [], ...rest })
const read = (text: string, rest: Partial<UserDraft> = {}) => ownerRequest({ id: 'evt_1', ts: 1, ...say(text, rest) } as ThreadEvent)

describe('ownerRequest', () => {
  it('reads what the owner typed, without the space around it', () => {
    expect(read('  plan the week\n')).toBe('plan the week')
    expect(read('waiting its turn', { dispatchState: 'pending' })).toBeNull()
    expect(read('an addition', { steersTurnId: 't1' })).toBe('an addition')
    // The owner's own message in a shared DM, and one that carried a reaction along.
    expect(read('shared', { sender: { name: 'Owner' } })).toBe('shared')
    expect(read('thanks', { instruction: '[Manor] Owner reacted 👍 to your message.\n\n' })).toBe('thanks')
    expect(read('mail sam@example.com about the $50 [sic]')).toBe('mail sam@example.com about the $50 [sic]')
  })

  it('leaves out every event nobody typed here', () => {
    expect(ownerRequest({ id: 'evt_1', ts: 1, type: 'agent_message', agentId: 'sage', turnId: 't1', text: 'a reply' })).toBeNull()
    expect(ownerRequest({ id: 'evt_1', ts: 1, type: 'system_note', kind: 'info', text: 'a note' })).toBeNull()
    for (const source of ['routine', 'work_handoff', 'agent_relay', 'subagent_task', 'background_wake', 'project_thread'] as const)
      expect(read('do it', { source }), source).toBeNull()
    expect(read('do it', { authorAgentId: 'sage' })).toBeNull()
    expect(read('do it', { forwardedFrom: { threadChatId: 'c1', eventId: 'evt_1' } })).toBeNull()
    expect(read('do it', { confirmRequest: { variant: 'checkout', worktrees: [] } })).toBeNull()
    expect(read('do it', { mergeTrouble: { handoffId: 'h1', kind: 'hook' } })).toBeNull()
    expect(read('do it', guestMessage({ personName: 'Guest Person' }))).toBeNull()
  })

  it("leaves out Manor's own wording, also from before it had its own field", () => {
    expect(read('', { instruction: '[Manor] Interview the user.' })).toBeNull()
    expect(read('[Manor] The user confirmed the goal, and that is their approval to commit. Commit it.')).toBeNull()
    expect(read('[Manor] The merge stopped on a conflict.')).toBeNull()
  })

  it('leaves out a mention, a chip and anything sent beside the words', () => {
    for (const text of ['@Sage plan it', 'ask (@sage)', 'read @Manor/apps/web/main.ts', 'open it in @browser', 'run $review now',
      'like [Image #1]', 'as in [Quote #2]', 'see [Session #3]', 'the key is [redacted]']) expect(read(text), text).toBeNull()
    expect(read('do it', { mentions: ['sage'] })).toBeNull()
    expect(read('do it', { skillIds: ['review'] })).toBeNull()
    expect(read('do it', { files: [{ name: 'a.txt', text: 'a' }] as never })).toBeNull()
    expect(read('do it', { quotes: [{ kind: 'note', path: 'a.md', text: 'a' }] })).toBeNull()
    expect(read('do it', { replyTo: { turnId: 't1', agentId: 'sage', text: 'Shall I?' } })).toBeNull()
  })

  it('keeps multi-line requests for the bounded transcript', () => {
    expect(read('two\nlines')).toBe('two\nlines')
    expect(read('  ')).toBeNull()
  })
})

const exchange = (turnId: string, text = 'Where should we start?', answer = 'I suggest measuring first.'): ThreadEvent[] => [
  { type: 'user_message', id: 'u' + turnId, ts: 1, text, mentions: [] },
  { type: 'agent_message', id: 'a' + turnId, ts: 2, turnId, agentId: 'sage', text: answer },
  { type: 'turn_result', id: 'r' + turnId, ts: 3, turnId, agentId: 'sage', driver: 'claude' },
]

it('uses only the latest exchange and bounds its length', () => {
  const events = [1, 2, 3, 4, 5].flatMap(n => exchange(String(n), 'Question ' + n))
  const messages = conversationForPrediction(events, '5')
  expect(messages).toHaveLength(2)
  expect(messages[0]?.text).toBe('Question 5')
  const long = exchange('6', 'A'.repeat(5000) + 'B', 'C'.repeat(15000) + 'D')
  const pair = conversationForPrediction([...events, ...long], '6')
  expect(pair).toHaveLength(2)
  expect(pair[0]?.text).toMatch(/^A+…A+B$/)
  expect(pair[1]?.text).toMatch(/^C+D$/)
  expect(pair.map(m => m.text).join('')).toHaveLength(12000)
})

it('excludes an unrelated topic even when both answers end with the same offer', () => {
  const events = [
    ...exchange('a', 'Ja is goed. Vraag me alleen af wat we dan met dark en light mode doen. Dus eerst dat bespreken.', 'We bespreken eerst de twee thema’s. Zal ik één Session klaarzetten voor punt 1 tot en met 3?'),
    ...exchange('b', 'Welke verbeteringen aan de snelheid zou je als eerste oppakken?', 'Zal ik één Session klaarzetten voor punt 1 tot en met 3?'),
  ]
  const messages = conversationForPrediction(events, 'b')
  expect(messages).toHaveLength(2)
  expect(JSON.stringify(messages)).not.toContain('dark')
})

it('ignores progress and tools and stops at a clear, a provider change or generated work', () => {
  const current = exchange('b')
  current.splice(1, 0,
    { type: 'agent_message', id: 'progress', ts: 1, turnId: 'b', agentId: 'sage', text: 'Stand by' },
    { type: 'system_note', kind: 'info', id: 'trace', ts: 1, text: 'Not a chat message' })
  const before = exchange('a')
  for (const boundary of [
    { type: 'system_note', kind: 'info', text: '', contextBoundary: { keepEventIds: [] } },
    { type: 'turn_result', agentId: 'sage', turnId: 'other', driver: 'codex' },
    { type: 'user_message', source: 'routine', text: 'generated', mentions: [] },
  ] as const) {
    const marker = { ...boundary, id: 'boundary', ts: 2 } as ThreadEvent
    expect(conversationForPrediction([...before, marker, ...current], 'b').map(m => m.text))
      .toEqual(['Where should we start?', 'I suggest measuring first.'])
  }
})

it('refuses stale, interrupted, pending and unanswered turns', () => {
  const events = exchange('b')
  expect(conversationForPrediction(events, 'a')).toEqual([])
  expect(conversationForPrediction(events.slice(0, 2), 'b')).toEqual([])
  expect(conversationForPrediction([...events, ...exchange('c').slice(0, 1)], 'b')).toEqual([])
  const interrupted = events.map(e => e.type === 'agent_message' ? { ...e, interrupted: true } : e)
  expect(conversationForPrediction(interrupted, 'b')).toEqual([])
})

it('shares a single call and its abstention across windows without trying another provider', async () => {
  const seen: TurnInput[] = []
  const driver = scripted(() => [{ type: 'result', text: 'NONE' }], seen)
  const store = { loadNewestThread: async () => ({ events: exchange('1'), more: false, sync: { epoch: 'test', rev: 1 } }) }
  const predictions = new ReplyPredictions(store, [
    { runtime: 'codex', model: 'gpt-6-luna', driver },
    { runtime: 'claude', model: 'claude-haiku-5-5', driver },
  ], async () => '/tmp/test')
  await Promise.all([predictions.get('a', '1'), predictions.get('a', '1')])
  expect(await predictions.get('a', '1')).toBeNull()
  expect(await predictions.get('a', 'stale')).toBeNull()
  expect(seen).toHaveLength(1)
  expect(seen[0]?.agent.driver).toBe('claude')
  expect(predictions.active.size).toBe(0)
})

it('keeps prediction requests and replies off limited sockets even in their own DM', () => {
  const scope = { agentId: 'sage', chatId: 'a', turns: new Set<string>() }
  expect(scopeRefusal(scope, { type: 'predict_reply', chatId: 'a', turnId: '1', requestId: 'r' })).toBe(SCOPE_REFUSAL)
  expect(scopeOutbound(scope, { type: 'reply_prediction', requestId: 'r', suggestion: 'Private' }, true)).toBeUndefined()
})
