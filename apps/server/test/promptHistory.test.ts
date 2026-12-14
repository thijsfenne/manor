import { describe, expect, it } from 'vitest'
import { historyPrompt, type ThreadEvent } from '@manor/contracts'
import type { DraftEvent } from '../src/store.js'
import { guestMessage } from '../src/deviceScope.js'

type UserDraft = Extract<DraftEvent, { type: 'user_message' }>
const say = (text: string, rest: Partial<UserDraft> = {}): UserDraft => ({ type: 'user_message', text, mentions: [], ...rest })
const read = (text: string, rest: Partial<UserDraft> = {}) => historyPrompt({ id: 'evt_1', ts: 1, ...say(text, rest) } as ThreadEvent)

describe('historyPrompt', () => {
  it('reads what the owner typed, without the space around it', () => {
    expect(read('  plan the week\n')).toBe('plan the week')
    expect(read('waiting its turn', { dispatchState: 'pending' })).toBe('waiting its turn')
    expect(read('an addition', { steersTurnId: 't1' })).toBe('an addition')
    // The owner's own message in a shared DM, and one that carried a reaction along.
    expect(read('shared', { sender: { name: 'Owner' } })).toBe('shared')
    expect(read('thanks', { instruction: '[Manor] Owner reacted 👍 to your message.\n\n' })).toBe('thanks')
    expect(read('mail sam@example.com about the $50 [sic]')).toBe('mail sam@example.com about the $50 [sic]')
  })

  it('leaves out every event nobody typed here', () => {
    expect(historyPrompt({ id: 'evt_1', ts: 1, type: 'agent_message', agentId: 'sage', turnId: 't1', text: 'a reply' })).toBeNull()
    expect(historyPrompt({ id: 'evt_1', ts: 1, type: 'system_note', kind: 'info', text: 'a note' })).toBeNull()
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

  it('keeps one line of at most 500 UTF-16 units', () => {
    expect(read('x'.repeat(500))).toHaveLength(500)
    expect(read('x'.repeat(501))).toBeNull()
    expect(read('😀'.repeat(250))).toHaveLength(500)
    expect(read('😀'.repeat(251))).toBeNull()
    for (const text of ['', '  \n', 'two\nlines', 'two\rlines', 'two\u2028lines']) expect(read(text)).toBeNull()
  })
})
