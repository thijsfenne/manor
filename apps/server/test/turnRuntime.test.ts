import type { Driver, RuntimeEvent, ServerMessage, TurnInput } from '@manor/contracts'
import { expect, it, vi } from 'vitest'
import { Orchestrator } from '../src/orchestrator.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { sage, scratchFor, scripted, seededChat } from './helpers.js'

const runtime = { driver: 'claude', model: 'claude-opus-5-5' } as const

async function setup(driver: Driver) {
  const agents = [{ ...sage, ...runtime }]
  const store = createMemoryStore({ agents })
  const { chatId } = await seededChat(store)
  const emitted: ServerMessage[] = []
  const orchestrator = new Orchestrator({
    agents: () => agents, store, resolveDriver: () => driver, ensureScratchDir: scratchFor,
    emit: (message) => { emitted.push(message) }, mcpServers: () => [],
  })
  return { store, chatId, orchestrator, announced: () => emitted.filter((message) => message.type === 'turn_runtime') }
}

it('announces what a turn runs on as its CLI starts, and once when the turn takes a second attempt', async () => {
  let beforeStart: ServerMessage[] = []
  const attempts: TurnInput[] = []
  const { chatId, orchestrator, announced } = await setup(scripted((_input, attempt): RuntimeEvent[] => {
    if (attempt === 1) beforeStart = announced()
    return attempt === 1
      ? [{ type: 'error', message: 'connection reset', retryable: true, sessionId: 's1' }]
      : [{ type: 'result', text: 'Hi.', sessionId: 's1' }]
  }, attempts))
  await orchestrator.submitUserMessage(chatId, '@Sage hi')
  expect(attempts).toHaveLength(2)
  expect(beforeStart).toEqual([])
  expect(announced()).toEqual([{ type: 'turn_runtime', chatId, turnId: expect.any(String), agentId: 'sage', runtime }])
})

it('keeps what a stopped turn ran on, live in the snapshot and then on its note', async () => {
  let stop = () => {}
  const { store, chatId, orchestrator, announced } = await setup({
    startTurn: () => {
      const ended = new Promise<void>((resolve) => { stop = resolve })
      return { events: (async function* () { await ended })(), stop: () => stop() }
    },
  })
  const turn = orchestrator.submitUserMessage(chatId, '@Sage hi')
  await vi.waitFor(() => expect(announced()).toHaveLength(1))
  expect(orchestrator.activeTurn(chatId)?.runtime).toEqual(runtime)
  orchestrator.stop(orchestrator.activeTurn(chatId)!.turnId)
  await turn
  expect((await store.loadEvents(chatId)).at(-1)).toMatchObject({ type: 'system_note', kind: 'aborted', runtime })
})
