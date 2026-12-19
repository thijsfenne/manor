import type { AttachedMcpServer, RuntimeEvent, TurnInput } from '@manor/contracts'
import { describe, expect, it, vi } from 'vitest'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { marlow } from './helpers.js'

const interaction: AttachedMcpServer = {
  server: {
    id: 'builtin_manor',
    name: 'manor',
    command: '',
    args: ['--subagent-url', 'http://127.0.0.1:8787/internal/subagent'],
    envKeys: [],
    description: '',
    writes: false,
    effectPolicy: 'trusted',
    tools: ['delegate_task'],
    readOnlyTools: [],
    schemaChars: 0,
  },
  disabledTools: [],
  runtimeEnv: { MANOR_USER_INPUT_CAPABILITY: 'turn-secret' },
}

/** The body the mock sends to the delegate broker for one user line. */
async function brokerBody(text: string) {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ report: { status: 'done', result: 'ok' } })))
  const driver = createMockDriver({ agents: () => [marlow], deltaDelayMs: 0, request })
  const input: TurnInput = {
    agent: marlow,
    threadId: 'dm_1',
    cwd: '/tmp/manor-test/dm_1',
    repoPaths: [],
    catchUp: [{ id: 'message_1', ts: 1, type: 'user_message', text, mentions: [] }],
    isFullCatchUp: true,
    mcpServers: [interaction],
  }
  const events: RuntimeEvent[] = []
  for await (const event of driver.startTurn(input).events) events.push(event)
  return JSON.parse(String(request.mock.calls[0]?.[1]?.body)) as Record<string, unknown>
}

describe('mock driver delegation form', () => {
  it('sends the model, the effort and the task after the colon, and never a role', async () => {
    const body = await brokerBody('subagent gpt-6.1-sol high: read the notes')
    expect(body).toEqual({ action: 'delegate_task', model: 'gpt-6.1-sol', effort: 'high', task: 'read the notes', wait: true })
  })

  it('marks a reviewer and an adviser, each with its own flag', async () => {
    const review = await brokerBody('review subagent gpt-6.1-sol low: check the diff')
    expect(review).toMatchObject({ task: 'check the diff', review: true })
    expect(review).not.toHaveProperty('advice')
    const advice = await brokerBody('background advice subagent gpt-6.1-sol high: which store fits?')
    expect(advice).toMatchObject({ task: 'which store fits?', advice: true, wait: false })
    expect(advice).not.toHaveProperty('review')
  })
})
