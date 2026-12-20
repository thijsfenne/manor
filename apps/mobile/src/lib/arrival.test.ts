import { emptyThread, rowsOf, type Row } from '@manor/client-runtime/state'
import { describe, expect, it } from 'vitest'

import { carryPendingKeys } from './listKeys'
import { nextDots, replyArrivals, tailArrivals } from './arrival'

const pending = (key: string, text: string): Row => ({ kind: 'pending', key, text, images: [], files: [], pageContexts: [] })
const stored = (id: string, text: string): Row => ({ kind: 'event', key: id, event: { id, ts: 1, type: 'user_message', text, mentions: [] } })
const card = (key: string): Row => ({ kind: 'work_handoff', key } as Row)
const turn = (key: string): Row => ({ kind: 'turn', key, tail: [] } as unknown as Row)
const replies = (...keys: string[]) => rowsOf({
  ...emptyThread, hasSnapshot: true,
  events: keys.map((id, ts) => ({
    type: 'agent_message' as const, id, ts, turnId: 't', agentId: 'agent', messageId: id, text: id,
    ...(id === 'cut' ? { interrupted: true as const } : {}),
  })),
}, 'dm')
const keyOf = (row: Row) => row.key

describe('tailArrivals', () => {
  it('flies the newest message he sent and fades the rest that came in at the end', () => {
    const before = [stored('u0', 'eerder'), turn('t0')]
    expect([...tailArrivals(before, [...before, pending('p1', 'hoi')], keyOf, true)]).toEqual([['p1', 'send']])
    expect([...tailArrivals(before, [...before, turn('t1')], keyOf, true)]).toEqual([['t1', 'fade']])
    expect([...tailArrivals(before, [...before, pending('p1', 'a'), pending('p2', 'b')], keyOf, true)]).toEqual([['p2', 'send'], ['p1', 'fade']])
  })

  it('fades a message sent from another device, and lets other rows just appear', () => {
    const before = [stored('u0', 'eerder')]
    expect([...tailArrivals(before, [...before, stored('u1', 'elders')], keyOf, false)]).toEqual([['u1', 'fade']])
    expect(tailArrivals(before, [...before, card('w1')], keyOf, true).size).toBe(0)
  })

  it('brings nothing when history loads or pages in above, but flies a first send', () => {
    const rows = [stored('u0', 'eerder'), turn('t0')]
    expect(tailArrivals([], rows, keyOf, false).size).toBe(0)
    expect([...tailArrivals([], [pending('p1', 'hoi')], keyOf, true)]).toEqual([['p1', 'send']])
    expect(tailArrivals(rows, [stored('old', 'oud'), ...rows], keyOf, true).size).toBe(0)
  })
})

describe('DM reply arrivals', () => {
  it('counts each complete bubble once, including several in one update', () => {
    const user = stored('u', 'Question')
    expect(replyArrivals([user], [user, ...replies('one')])).toEqual(['one'])
    expect(tailArrivals([user], [user, ...replies('one')], keyOf, false).size).toBe(0)
    expect(replyArrivals(replies('one'), replies('one', 'two', 'three'))).toEqual(['two', 'three'])
    expect(replyArrivals(replies('one'), replies('one'))).toEqual([])
    expect(replyArrivals([user], [user, ...replies('cut')])).toEqual([])
    expect(replyArrivals([], replies('one'))).toEqual([])
    expect(replyArrivals([user], [...replies('past'), user])).toEqual([])
  })

  it('keeps the first send as the anchor when its acknowledgement includes the reply', () => {
    const before = [pending('p', 'Question')]
    const after = [stored('u', 'Question'), ...replies('one')]
    const carried = carryPendingKeys(before, after, new Map())
    expect(replyArrivals(before, after, (row) => carried.get(row.key) ?? row.key)).toEqual(['one'])
  })

  it('shows dots until a reply, and waits a full beat after the newest reply', () => {
    expect(nextDots('off', true)).toBe('shown')
    const first = nextDots('shown', true, 'one')
    expect(first).toEqual({ after: 'one' })
    expect(nextDots(first, true)).toBe(first)
    const second = nextDots(first, true, 'two')
    expect(nextDots(second, true, undefined, 'one')).toBe(second)
    expect(nextDots(second, true, undefined, 'two')).toBe('shown')
  })

  it('cancels the return on completion, stop or pause, with or without a message', () => {
    expect(nextDots('shown', false)).toBe('off')
    expect(nextDots('shown', false, 'last')).toBe('off')
    expect(nextDots({ after: 'last' }, false, undefined, 'last')).toBe('off')
    expect(nextDots('off', true)).toBe('shown')
  })
})
