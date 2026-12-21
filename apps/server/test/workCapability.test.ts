import { describe, expect, it } from 'vitest'
import { InvalidWorkCapabilityError, WorkCapabilities } from '../src/workCapability.js'

const context = { chatId: 'dm_1', agentId: 'sage', turnId: 'turn_1' }

describe('WorkCapabilities', () => {
  it('stays usable until its turn closes', () => {
    const capabilities = new WorkCapabilities()
    const token = capabilities.issue(context, 'long-turn')
    expect(capabilities.take(token)).toEqual(context)
    capabilities.closeTurn(context.turnId)
    expect(() => capabilities.take(token)).toThrow(InvalidWorkCapabilityError)
  })

  it('allows bounded provider retries but not another unbounded write surface', () => {
    const capabilities = new WorkCapabilities()
    const token = capabilities.issue(context, 'turn-token')

    // Three distinct assignments plus a retry of a failed sibling must fit.
    for (let call = 0; call < 4; call += 1) expect(capabilities.take(token)).toEqual(context)
    // Retain a hard cap even if a provider keeps attempting new keys.
    for (let call = 4; call < 24; call += 1) expect(capabilities.take(token)).toEqual(context)
    expect(() => capabilities.take(token)).toThrow('Session handoff retry budget exhausted.')
  })

  it('caps a Session turn at three assignments, counted before the call, and lets each be revised', () => {
    const capabilities = new WorkCapabilities()
    const session = { chatId: 'session_1', agentId: '__single__', turnId: 'turn_s', fromSession: true as const }
    const token = capabilities.issue(session, 'session-turn')
    for (const key of ['a', 'b', 'c']) expect(capabilities.take(token, key)).toEqual(session)
    // A revision or retry of a proposed assignment is free.
    expect(capabilities.take(token, 'b')).toEqual(session)
    expect(() => capabilities.take(token, 'd')).toThrow('A Session proposes at most 3 Sessions per turn.')
    expect(capabilities.take(token, 'a')).toEqual(session)
    // The next turn starts with its own three.
    const next = capabilities.issue({ ...session, turnId: 'turn_s2' }, 'next-turn')
    expect(capabilities.take(next, 'd')).toEqual({ ...session, turnId: 'turn_s2' })
  })

  it('never caps assignments outside a Session', () => {
    const capabilities = new WorkCapabilities()
    const token = capabilities.issue(context, 'dm-turn')
    for (const key of ['a', 'b', 'c', 'd', 'e']) expect(capabilities.take(token, key)).toEqual(context)
  })

  it('refuses empty and unknown capabilities', () => {
    const capabilities = new WorkCapabilities()

    expect(() => capabilities.take('somebody-else')).toThrow(InvalidWorkCapabilityError)
    expect(() => capabilities.take(undefined)).toThrow(InvalidWorkCapabilityError)
  })
})
