import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { McpServerConfig, TurnInput } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { canvasMcpAttachment } from '../src/mcp/canvasAttachment.js'
import { Orchestrator, type RoutineOrigin } from '../src/orchestrator.js'
import { ensureProjectThreadFiles, projectThreadPaths } from '../src/projectFiles.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { recording, roster, scratchFor, seededChat } from './helpers.js'

async function harness(options: { canvas: boolean; registry?: McpServerConfig[] }) {
  const registry = options.registry ?? []
  // Sage carries every saved connector, the way a persona attaches them.
  const agents = roster.map((agent) => agent.id === 'sage' ? { ...agent, mcpServers: registry.map((server) => ({ serverId: server.id, disabledTools: [] })) } : agent)
  const store = createMemoryStore({ agents })
  const { projectId, chatId } = await seededChat(store)
  const seen: TurnInput[] = []
  const issued: { chatId: string; agentId: string; turnId: string }[] = []
  const root = await mkdtemp(path.join(tmpdir(), 'manor-canvas-turns-'))
  const orchestrator = new Orchestrator({
    agents: () => agents,
    store,
    mcpServers: () => registry,
    skills: () => [],
    structuredMemoryRoot: root,
    ...(options.canvas ? {
      canvasMcp: (issuedChatId, agent, turnId) => {
        issued.push({ chatId: issuedChatId, agentId: agent.id, turnId })
        return canvasMcpAttachment('http://127.0.0.1:1/internal/canvas-tool', 'capability')
      },
    } : {}),
    resolveDriver: () => recording(createMockDriver({ deltaDelayMs: 0 }), seen),
    ensureScratchDir: scratchFor,
    emit: () => undefined,
  })
  const hasCanvas = (index: number) => (seen[index]?.mcpServers ?? []).some((attached) => attached.server.id === 'builtin_canvas')
  return { store, orchestrator, projectId, chatId, root, seen, issued, hasCanvas }
}

const routine: RoutineOrigin = { source: 'routine', routineId: 'routine_1', routineName: 'Morning brief', targetAgentId: 'sage', previousRunAt: null }

describe('the canvas tools on a turn', () => {
  it('are offered in a direct message and to each persona in a Session, one capability per turn', async () => {
    const h = await harness({ canvas: true })
    const dm = await h.store.createChat({ kind: 'dm', memberIds: ['sage'] })
    await h.orchestrator.submitUserMessage(dm.id, 'Draw a card.')
    await h.orchestrator.submitUserMessage(h.chatId, '@Sage @Smith draw a card.')

    expect(h.seen.map((input) => input.agent.id)).toEqual(['sage', 'sage', 'smith'])
    expect(h.seen.map((_, index) => h.hasCanvas(index))).toEqual([true, true, true])
    expect(h.issued.map((entry) => [entry.chatId, entry.agentId])).toEqual([[dm.id, 'sage'], [h.chatId, 'sage'], [h.chatId, 'smith']])
    expect(new Set(h.issued.map((entry) => entry.turnId)).size).toBe(3)
  })

  it('are not offered without the option', async () => {
    const h = await harness({ canvas: false })
    const dm = await h.store.createChat({ kind: 'dm', memberIds: ['sage'] })
    await h.orchestrator.submitUserMessage(dm.id, 'Draw a card.')
    expect(h.seen).toHaveLength(1)
    expect(h.hasCanvas(0)).toBe(false)
  })

  it('keep their name: a saved connector called canvas sits out of the turn, another connector stays', async () => {
    const saved = (id: string, name: string): McpServerConfig => ({
      id, name, command: `${name}-mcp`, args: [], envKeys: [], description: name, writes: false,
      effectPolicy: 'confirm_writes', tools: [], readOnlyTools: [], schemaChars: 0,
    })
    const h = await harness({ canvas: true, registry: [saved('mcp_old_canvas', 'canvas'), saved('mcp_mail', 'mail')] })
    const dm = await h.store.createChat({ kind: 'dm', memberIds: ['sage'] })
    await h.orchestrator.submitUserMessage(dm.id, 'Draw a card.')
    const attached = (h.seen[0]?.mcpServers ?? []).map((entry) => entry.server.id)
    expect(attached).toContain('builtin_canvas')
    expect(attached).toContain('mcp_mail')
    expect(attached).not.toContain('mcp_old_canvas')
  })

  it('are offered to a project thread turn, and stay out of a side chat and an unattended run', async () => {
    const h = await harness({ canvas: true })
    const side = await h.store.sideChatFor(h.chatId)
    await h.orchestrator.submitUserMessage(side.id, 'What does this mean?')

    const project = await h.store.getProject(h.projectId)
    if (project === undefined) throw new Error('the seeded project should exist')
    await ensureProjectThreadFiles(projectThreadPaths(h.root, project.name), project.name)
    const thread = await h.store.createChat({ kind: 'project', projectId: h.projectId, mode: 'single', title: project.name })
    await h.store.setChatOverride(thread.id, '__single__', { driver: 'claude', model: 'claude-opus-5-5', effort: 'high' })
    await h.store.setProjectThread(h.projectId, thread.id)
    await h.orchestrator.submitUserMessage(thread.id, 'What is next?')

    const dm = await h.store.createChat({ kind: 'dm', memberIds: ['sage'] })
    await h.orchestrator.submitUserMessage(dm.id, 'Check the news.', [], routine)

    // The routine fire declares no outcome under the mock, so it gets its one nudge turn as well.
    expect(h.seen.map((input) => input.threadId)).toEqual([side.id, thread.id, dm.id, dm.id])
    expect(h.seen.map((_, index) => h.hasCanvas(index))).toEqual([false, true, false, false])
    expect(h.issued.map((entry) => entry.chatId)).toEqual([thread.id])
  })
})
