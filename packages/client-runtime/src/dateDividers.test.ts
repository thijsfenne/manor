import { describe, expect, it } from 'vitest'
import { dateDividers, joinsBubbleAbove, revealTimeOf } from './dateDividers'
import type { ThreadEvent } from '@manor/contracts'
import { emptyThread } from './threadState'
import { rowsOf, type Row, type TurnRow } from './transcriptState'

const at = (day: number, hour: number, minute: number) => new Date(2026, 10, day, hour, minute).getTime()
const now = at(17, 12, 0)

const user = (key: string, ts: number): Row => ({
  kind: 'event', key, event: { id: key, ts, type: 'user_message', text: 'Hi', mentions: [] },
})
const reply = (key: string, startedAt: number, patch: Partial<TurnRow> = {}): TurnRow => ({
  kind: 'turn', key, turnId: key, botId: 'smith', asks: [], drafts: [], activities: [], timeline: [], segments: [],
  answer: [], tail: [{ kind: 'reply', key: `${key}:r`, text: 'Hello', images: [], quoteSources: [] }], startedAt, ...patch,
})
const relay = (key: string, ts: number, phase: 'sent' | 'received' = 'sent'): Row => ({
  kind: 'event', key, event: {
    id: key, ts, type: 'bot_relay', botId: 'smith', peerBotId: 'post',
    pairChatId: 'pair_post', turnId: 't', relayId: key, phase,
  },
})
const note = (key: string, ts: number): Row => ({
  kind: 'event', key, event: { id: key, ts, type: 'system_note', kind: 'info', text: 'Stopped.' },
})

describe('date dividers', () => {
  it('keeps one line, directly above the next bubble, when gaps stack between two messages', () => {
    const rows = [
      user('u1', at(16, 21, 0)),
      reply('t1', at(16, 21, 1)),
      relay('relay', at(16, 21, 29)),
      note('stopped', at(16, 23, 46)),
      reply('quiet', at(16, 23, 50), { tail: [{ kind: 'reply', key: 'cut', text: 'Half', images: [], quoteSources: [], interrupted: true }] }),
      reply('t2', at(17, 7, 40)),
    ]
    expect(dateDividers(rows, 'gaps', now)).toEqual(['Yesterday 21:00', undefined, undefined, undefined, undefined, 'Today 07:40'])
  })

  it('gives a bot-to-bot line no time and measures the pause from the message before it', () => {
    const rows = [user('u1', at(17, 10, 0)), relay('relay', at(17, 10, 30)), reply('t1', at(17, 11, 10))]
    expect(dateDividers(rows, 'gaps', now)).toEqual(['Today 10:00', undefined, 'Today 11:10'])
    const close = [user('u1', at(17, 10, 0)), relay('relay', at(17, 11, 30)), reply('t1', at(17, 10, 40))]
    expect(dateDividers(close, 'gaps', now)).toEqual(['Today 10:00', undefined, undefined])
  })

  it('puts the time above an incoming relay line that introduces the reply under it', () => {
    expect(dateDividers([user('u1', at(17, 8, 0)), relay('from', at(17, 11, 0), 'received'), reply('t1', at(17, 11, 1))], 'gaps', now))
      .toEqual(['Today 08:00', 'Today 11:01', undefined])
  })

  it('marks a day change above the first bubble of the new day, never above a line before it', () => {
    const rows = [user('u1', at(16, 23, 50)), relay('relay', at(17, 0, 5)), reply('t1', at(17, 0, 10))]
    expect(dateDividers(rows, 'gaps', now)).toEqual(['Yesterday 23:50', undefined, 'Today 00:10'])
    expect(dateDividers(rows, 'days', now)).toEqual(['Mon, 16 Nov 2026', undefined, 'Tue, 17 Nov 2026'])
  })

  it('times a running DM card and every pair chat turn, but not an empty task list', () => {
    const emptyPlan = reply('plan', at(17, 9, 0), { tail: [{ kind: 'todo', key: 'todo', todos: [] }] })
    const planning = reply('running', at(17, 11, 0), {
      tail: [], live: { turnId: 'running', botId: 'smith', messages: [], state: 'running', startedAt: at(17, 11, 0) },
      segments: [{ kind: 'todo', key: 'todo', todos: [{ text: 'Read the notes', status: 'in_progress' }] }],
    })
    expect(dateDividers([user('u1', at(17, 8, 0)), emptyPlan, planning], 'gaps', now)).toEqual(['Today 08:00', undefined, 'Today 11:00'])
    const cut = reply('cut', at(17, 0, 5), { tail: [{ kind: 'reply', key: 'cut', text: 'Half', images: [], quoteSources: [], interrupted: true }] })
    expect(dateDividers([user('u1', at(16, 23, 50)), cut], 'days', now)).toEqual(['Mon, 16 Nov 2026', 'Tue, 17 Nov 2026'])
  })
})

describe('bubbles that join the one above', () => {
  const t = at(17, 11, 0)

  it('joins the same speaker again: the user anywhere, a bot in a DM', () => {
    expect(joinsBubbleAbove(user('u2', t), user('u1', t), undefined, false)).toBe(true)
    expect(joinsBubbleAbove(reply('t2', t), reply('t1', t), undefined, true)).toBe(true)
    expect(joinsBubbleAbove(reply('t2', t), reply('t1', t), undefined, false)).toBe(false)
  })

  it('keeps the gap for a time line, another speaker, or a reaction badge hanging into it', () => {
    expect(joinsBubbleAbove(reply('t2', t), reply('t1', t), 'Today 11:00', true)).toBe(false)
    expect(joinsBubbleAbove(reply('t1', t), user('u1', t), undefined, true)).toBe(false)
    expect(joinsBubbleAbove(user('u1', t), reply('t1', t), undefined, true)).toBe(false)
    expect(joinsBubbleAbove(reply('t2', t, { botId: 'sage' }), reply('t1', t), undefined, true)).toBe(false)
    const reacted = reply('t1', t, { tail: [{ kind: 'reply', key: 't1:r', text: 'Hi', images: [], quoteSources: [], reaction: { emoji: '👍', at: t } }] })
    expect(joinsBubbleAbove(reply('t2', t), reacted, undefined, true)).toBe(false)
  })

  it('keeps the gap under a forwarded message, whose note stands below it', () => {
    const forwarded: Row = {
      kind: 'event', key: 'f', event: { id: 'f', ts: t, type: 'user_message', text: 'Hi', mentions: [], forwardedFrom: { threadChatId: 'thread', eventId: 'e' } },
    }
    expect(joinsBubbleAbove(user('u1', t), forwarded, undefined, false)).toBe(false)
    expect(joinsBubbleAbove(forwarded, user('u1', t), undefined, false)).toBe(true)
  })

  it('keeps two people in one DM apart, and a message on its way with whoever holds the device', () => {
    const from = (key: string, sender: { name: string; guest?: true }): Row => ({
      kind: 'event', key, event: { id: key, ts: t, type: 'user_message', text: 'Hi', mentions: [], sender },
    })
    const owner = from('o', { name: 'Owner' })
    const guest = from('g', { name: 'Guest', guest: true })
    const pending: Row = { kind: 'pending', key: 'p', text: 'Hi', images: [], files: [], pageContexts: [] }
    expect(joinsBubbleAbove(guest, owner, undefined, true)).toBe(false)
    expect(joinsBubbleAbove(owner, guest, undefined, true)).toBe(false)
    expect(joinsBubbleAbove(from('g2', { name: 'Guest', guest: true }), guest, undefined, true)).toBe(true)
    // The owner's messages from before the DM was shared carry no name.
    expect(joinsBubbleAbove(owner, user('u1', t), undefined, true)).toBe(true)
    expect([joinsBubbleAbove(pending, owner, undefined, true), joinsBubbleAbove(pending, guest, undefined, true)]).toEqual([true, false])
    expect([joinsBubbleAbove(pending, owner, undefined, true, true), joinsBubbleAbove(pending, guest, undefined, true, true)]).toEqual([false, true])
  })

  it('does not join a turn that shows nothing whole yet', () => {
    expect(joinsBubbleAbove(reply('t2', t, { tail: [] }), reply('t1', t), undefined, true)).toBe(false)
  })
})


describe('the time a swipe reveals beside a row', () => {
  it('shows a message or status line in the time lines\' format, and nothing for a turn or a pending send', () => {
    expect(revealTimeOf(user('u1', at(17, 9, 4)))).toBe('09:04')
    expect(revealTimeOf(note('stopped', at(17, 18, 2)))).toBe('18:02')
    expect(revealTimeOf(reply('t1', at(17, 11, 3)))).toBeUndefined()
    expect(revealTimeOf({ kind: 'pending', key: 'p', text: 'Hi', images: [], files: [], pageContexts: [] })).toBeUndefined()
  })
})

describe('the time each reply bubble keeps', () => {
  it('stamps every beat of one DM turn with its own message, not the turn start', () => {
    const events = [
      { id: 'u', ts: at(17, 11, 0), type: 'user_message', text: 'Call the plumber?', mentions: [] },
      { id: 'a1', ts: at(17, 11, 3), type: 'bot_message', botId: 'smith', turnId: 't1', messageId: 'm1', text: 'Let me see how.' },
      { id: 'c1', ts: at(17, 11, 4), type: 'tool_use', botId: 'smith', turnId: 't1', toolCallId: 'c1', tool: 'Read' },
      { id: 'a2', ts: at(17, 11, 9), type: 'bot_message', botId: 'smith', turnId: 't1', messageId: 'm2', text: 'Calling does not work here.' },
      { id: 'r', ts: at(17, 11, 10), type: 'turn_result', botId: 'smith', turnId: 't1' },
    ] as ThreadEvent[]
    const turn = rowsOf({ ...emptyThread, events, hasSnapshot: true }, 'dm').find((row): row is TurnRow => row.kind === 'turn')!
    const replies = turn.tail.flatMap((segment) => segment.kind === 'reply' ? [segment.startedAt] : [])
    expect(replies).toEqual([at(17, 11, 3), at(17, 11, 9)])
  })
})
