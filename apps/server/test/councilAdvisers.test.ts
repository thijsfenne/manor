import { DEFAULT_SUBAGENT_POLICY, setAntigravityModels, subagentChoices, type TurnInput } from '@manor/contracts'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { interactionMcpAttachment } from '../src/mcp/interactionAttachment.js'
import { Orchestrator } from '../src/orchestrator.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { SubagentRefusal } from '../src/subagents.js'
import { recording, roster, scratchFor, seededChat } from './helpers.js'

const READING = ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch']

describe('a council of advisers, on the mock driver', () => {
  it('starts one adviser on each of three providers from a Claude lead, inside the limit, and each only reads', async () => {
    setAntigravityModels([{ value: 'antigravity:pro', label: 'Gemini Pro', efforts: ['high'] }])
    onTestFinished(() => setAntigravityModels([]))
    const policy = { ...DEFAULT_SUBAGENT_POLICY, models: [...DEFAULT_SUBAGENT_POLICY.models, 'antigravity:pro'] }
    expect(policy.maxConcurrent).toBe(3)
    const agents = roster.map((agent) => agent.id === 'sage'
      ? { ...agent, driver: 'claude' as const, model: 'claude-opus-5-5', allowedTools: ['Read', 'Edit', 'Bash', 'WebSearch'] }
      : agent)
    const store = createMemoryStore({ agents })
    const { chatId } = await seededChat(store)
    const seen: TurnInput[] = []
    let lead = { chatId: '', agentId: '', turnId: '' }

    // The broker route without its socket: the same call on the same broker, with the same refusal.
    const request: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { task: string; model: string; effort: string; wait?: boolean; review?: boolean; advice?: boolean }
      try {
        const report = await orchestrator.subagents.delegate(lead, {
          task: body.task, model: body.model, effort: body.effort,
          ...(body.wait === undefined ? {} : { wait: body.wait }),
          ...(body.review === true ? { review: true } : {}),
          ...(body.advice === true ? { advice: true } : {}),
        })
        return new Response(JSON.stringify({ report }))
      } catch (error: unknown) {
        if (!(error instanceof SubagentRefusal)) throw error
        return new Response(JSON.stringify({ error: error.message }), { status: 400 })
      }
    }
    const mock = recording(createMockDriver({ agents: () => agents, deltaDelayMs: 0, request }), seen)
    const orchestrator: Orchestrator = new Orchestrator({
      agents: () => agents, store, mcpServers: () => [], skills: () => [],
      resolveDriver: () => mock, ensureScratchDir: scratchFor, emit: () => undefined,
      subagentPolicy: () => policy,
      interactionMcp: (chat, agent, turnId, allowAsk, permissions) => {
        lead = { chatId: chat, agentId: agent.id, turnId }
        const models = subagentChoices(policy, agent.id).map(({ driver, model, label, efforts }) => ({ model, label, provider: driver, efforts }))
        return interactionMcpAttachment('http://127.0.0.1:8787/internal/user-input', 'capability', {
          allowAsk, ...(permissions?.allowSubagents === true ? { subagents: { models, maxConcurrent: policy.maxConcurrent, lead: agent.driver } } : {}),
        })
      },
    })

    const question = 'Should the wake queue be one per chat? Think for 1 seconds.'
    await orchestrator.submitUserMessage(chatId, [
      '@Sage hold a council on this.',
      `background advice subagent claude-opus-5-5 high: ${question}`,
      `background advice subagent gpt-6.2-sol high: ${question}`,
      `background advice subagent antigravity:pro high: ${question}`,
      // A fourth seat is over the limit of three while the others still think.
      `background advice subagent grok-4.7 high: ${question}`,
    ].join('\n'))

    expect(seen[0]?.agent).toMatchObject({ id: 'sage', driver: 'claude' })
    const said = (await store.loadEvents(chatId)).flatMap((event) => event.type === 'agent_message' ? [event.text] : []).join('\n')
    expect(said.match(/Started “/g)).toHaveLength(3)
    expect(said).toContain('The subagent was refused: 3 subagents are already running in this chat and the limit is 3.')

    const advisers = (await store.listChats()).filter((chat) => chat.kind === 'subagent')
    expect(advisers.map((chat) => chat.subagent?.driver).sort()).toEqual(['antigravity', 'claude', 'codex'])
    for (const adviser of advisers) {
      expect(adviser.subagent).toMatchObject({ advice: true, agentId: 'sage', depth: 1 })
      expect(adviser.subagent).not.toHaveProperty('review')
    }
    const adviserTurns = seen.filter((input) => advisers.some((chat) => chat.id === input.threadId))
    expect(adviserTurns).toHaveLength(3)
    for (const input of adviserTurns) {
      expect(input.readOnly).toBe(true)
      expect(input.agent.allowedTools).toEqual(['Read', 'WebSearch'])
      expect(input.agent.allowedTools.every((tool) => READING.includes(tool))).toBe(true)
      // No Manor tools: an adviser cannot delegate, ask or start work.
      expect(input.mcpServers).toBeUndefined()
    }
    // Every seat answers, and the lead is woken with the answers to weigh.
    await vi.waitFor(async () => {
      const ended = (await store.listChats()).filter((chat) => chat.kind === 'subagent').map((chat) => chat.subagent?.state)
      expect(ended).toEqual(['done', 'done', 'done'])
    }, { timeout: 15_000, interval: 50 })
    await vi.waitFor(() => {
      expect(seen.filter((input) => input.threadId === chatId && input.agent.id === 'sage').length).toBeGreaterThan(1)
      expect(orchestrator.activeTurn(chatId)).toBeUndefined()
    }, { timeout: 15_000, interval: 50 })
  }, 40_000)
})
