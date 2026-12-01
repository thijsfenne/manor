import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { RuntimeEvent, TurnInput } from '@manor/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { marlow } from './helpers.js'

async function replyTo(text: string, instruction?: string): Promise<string | undefined> {
  const input: TurnInput = {
    agent: marlow, threadId: 'dm_1', cwd: '/tmp/manor-test/dm_1', repoPaths: [], isFullCatchUp: true,
    catchUp: [{ id: 'message_1', ts: 1, type: 'user_message', text, mentions: [], ...(instruction === undefined ? {} : { instruction }) }],
  }
  const events: RuntimeEvent[] = []
  for await (const event of createMockDriver({ agents: () => [marlow], deltaDelayMs: 0 }).startTurn(input).events) events.push(event)
  const result = events.find((event) => event.type === 'result')
  return result?.type === 'result' ? result.text : undefined
}

describe('mock driver scripted replies', () => {
  beforeEach(() => {
    const home = mkdtempSync(path.join(tmpdir(), 'manor-mock-replies-'))
    writeFileSync(path.join(home, 'mock-replies.json'), JSON.stringify({ 'Plan my week.': 'Here is your week.', 'Odd': 7 }))
    vi.stubEnv('HOME', home)
    vi.stubEnv('MANOR_DRIVER', 'mock')
  })
  afterEach(() => { vi.unstubAllEnvs() })

  it('answers a scripted message, plain or after an instruction, with its reply verbatim', async () => {
    expect(await replyTo('Plan my week.')).toBe('Here is your week.')
    expect(await replyTo('my week.', 'Plan ')).toBe('Here is your week.')
  })

  it('keeps the normal script for other messages, inherited keys and non-string values', async () => {
    expect(await replyTo('constructor')).toContain('Marlow here.')
    expect(await replyTo('Odd')).toContain('Marlow here.')
    vi.stubEnv('MANOR_DRIVER', '')
    expect(await replyTo('Plan my week.')).toContain('Marlow here.')
  })
})
