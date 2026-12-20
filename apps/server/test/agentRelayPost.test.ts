import type { AgentConfig, AttachedMcpServer, Driver, RuntimeEvent, TurnInput } from '@manor/contracts'
import { describe, expect, it, vi } from 'vitest'
import { AgentRelay, agentsNamedIn, POST_DECLINED_MARKER, type RelayTurnContext, withRelayExchanges } from '../src/agentRelay.js'
import { AsyncQueue } from '../src/asyncQueue.js'
import { RELAY_POST_RULE } from '../src/composer.js'
import type { UserInputContext } from '../src/interactionCapability.js'
import { interactionMcpAttachment } from '../src/mcp/interactionAttachment.js'
import { interactionMcpServer } from '../src/mcp/interactionServer.js'
import { Orchestrator } from '../src/orchestrator.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import type { TurnResult } from '../src/turnRunner.js'
import { marlow, sage, scratchFor, smith, until } from './helpers.js'

const agents: AgentConfig[] = [marlow, sage, smith]
const BRIEF = 'The user wants a joke about tonight\'s grocery order in your chat.'

/** A capability as a DM turn holds it; `userNamed` is what the user's own message adds. */
const context = (chatId: string, relay: Partial<RelayTurnContext> = {}, turnId = 'root-turn'): UserInputContext => ({
  chatId,
  agentId: 'marlow',
  turnId,
  canApprove: true,
  relay: { originChatId: chatId, originTurnId: turnId, depth: 0, ...relay },
})

async function relayHarness(posted: () => Promise<TurnResult>) {
  const store = createMemoryStore({ agents })
  const dm = await store.createChat({ kind: 'dm', memberIds: ['marlow'], title: 'Marlow' })
  const run = vi.fn(async (input: { onMessageStored: () => Promise<void> }): Promise<TurnResult> => {
    await input.onMessageStored()
    return { kind: 'answered', text: 'Sage says use the smaller change.', hasReply: true }
  })
  const post = vi.fn((_input: unknown) => posted())
  const synthesize = vi.fn().mockResolvedValue(undefined)
  const relay = new AgentRelay({
    store,
    agents: () => agents,
    runtime: {
      isActiveTurn: () => true,
      append: (chatId, draft) => store.appendEvent(chatId, draft).then(() => undefined),
      appendInTurnOrder: (chatId, draft, live) => live() ? store.appendEvent(chatId, draft).then(() => true) : Promise.resolve(false),
      run,
      synthesize,
      takeUp: vi.fn(),
      post,
      stopTurn: vi.fn(),
      broadcastDirectory: () => Promise.resolve(),
    },
  })
  const markers = async () => (await store.loadEvents(dm.id)).filter((event) => event.type === 'agent_relay')
  const pairEvents = async () => store.loadEvents((await store.pairChatFor('marlow', 'sage')).id)
  return { relay, store, dm, run, post, synthesize, markers, pairEvents }
}

describe('a post the user asked for through another agent', () => {
  it('refuses a post from any turn the user\'s own message did not start, and spends nothing', async () => {
    const { relay, store, dm, post, run, synthesize, markers } = await relayHarness(() => Promise.resolve({ kind: 'error' }))
    const pair = await store.pairChatFor('marlow', 'sage')

    // A wake, a return or a guest's message: a root DM turn without the user's own ask.
    await expect(relay.request(context(dm.id), 'Sage', BRIEF, true)).rejects.toThrow('Only the user can have an agent post')
    // The user named another agent, so nothing the turn read can redirect the post.
    await expect(relay.request(context(dm.id, { userNamed: ['smith'] }), 'Sage', BRIEF, true))
      .rejects.toThrow('does not ask that of Sage by name')
    // A scheduled run, whose prompt may quote mail.
    await expect(relay.request(context(dm.id, { handoff: true, userNamed: ['sage'] }), 'Sage', BRIEF, true))
      .rejects.toThrow('Only the user can have an agent post')
    // A consulted agent, deeper in the chain.
    await expect(relay.request(
      { ...context(pair.id, { originChatId: dm.id, depth: 1, parentAgentId: 'smith', userNamed: ['sage'] }), agentId: 'marlow' }, 'Sage', BRIEF, true,
    )).rejects.toThrow('Only the user can have an agent post')

    expect(post).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
    expect(synthesize).not.toHaveBeenCalled()
    expect(await markers()).toEqual([])
    expect(await store.loadEvents(pair.id)).toEqual([])
    // The refusal used neither the pair nor a turn of the budget.
    await expect(relay.request(context(dm.id), 'Sage', 'Which fix is smallest?')).resolves.toContain('Messaged Sage')
  })

  it('reports a posted message to the asker and leaves the brief where the user can trace it', async () => {
    const { relay, store, dm, post, run, synthesize, markers, pairEvents } = await relayHarness(
      () => Promise.resolve({ kind: 'answered', text: 'Tonight\'s order has more crisps than vegetables.', hasReply: true }),
    )

    await expect(relay.request(context(dm.id, { userNamed: ['sage'] }), 'Sage', BRIEF, true)).resolves.toContain('Asked Sage to post in their own chat')
    await until(() => synthesize.mock.calls.length === 1, 'the asker\'s return')

    const sageDm = (await store.listChats()).find((chat) => chat.kind === 'dm' && chat.memberIds[0] === 'sage')
    expect(run).not.toHaveBeenCalled()
    expect(post.mock.calls[0]?.[0]).toMatchObject({
      targetDm: { id: sageDm?.id }, asker: { id: 'marlow' }, target: { id: 'sage' }, text: BRIEF, askerTurnId: 'root-turn',
    })
    expect(synthesize.mock.calls[0]?.[0]).toMatchObject({
      originChatId: dm.id, post: 'posted', question: BRIEF, answer: 'Tonight\'s order has more crisps than vegetables.',
    })
    expect(await markers()).toMatchObject([
      { phase: 'sent', peerAgentId: 'sage', post: true },
      { phase: 'received', peerAgentId: 'sage', post: true },
    ])
    expect(await pairEvents()).toMatchObject([
      { type: 'user_message', source: 'agent_relay', authorAgentId: 'marlow', text: BRIEF },
      { type: 'system_note', text: 'Sage posted this in their own chat.' },
    ])
  })

  it('reports a decline with the receiver\'s reason', async () => {
    const { relay, dm, synthesize, markers, pairEvents } = await relayHarness(
      () => Promise.resolve({ kind: 'answered', text: '', hasReply: false, postDeclined: 'That order is not mine to joke about.' }),
    )

    await relay.request(context(dm.id, { userNamed: ['sage'] }), 'Sage', BRIEF, true)
    await until(() => synthesize.mock.calls.length === 1, 'the asker\'s return')

    expect(synthesize.mock.calls[0]?.[0]).toMatchObject({ post: 'declined', answer: 'That order is not mine to joke about.' })
    expect((await markers()).map((marker) => marker.phase)).toEqual(['sent', 'received'])
    expect((await pairEvents()).at(-1)).toMatchObject({ type: 'system_note', text: 'Sage declined to post: That order is not mine to joke about.' })
  })

  it.each([
    ['a failed turn', () => Promise.resolve<TurnResult>({ kind: 'error' }), 'failed before it finished'],
    ['a stopped turn', () => Promise.resolve<TurnResult>({ kind: 'stopped' }), 'was stopped before a message was written'],
    ['a turn that wrote nothing', () => Promise.resolve<TurnResult>({ kind: 'answered', text: '', hasReply: false }), 'finished without writing a message'],
    ['a chat that could not start it', () => Promise.reject<TurnResult>(new Error('store down')), 'could not be reached'],
  ])('reports %s as failed with why', async (_name, posted, why) => {
    const { relay, dm, synthesize, markers } = await relayHarness(posted)

    await relay.request(context(dm.id, { userNamed: ['sage'] }), 'Sage', BRIEF, true)
    await until(() => synthesize.mock.calls.length === 1, 'the asker\'s return')

    expect(synthesize.mock.calls[0]?.[0]).toMatchObject({ post: 'failed', answer: expect.stringContaining(why) })
    expect((await markers()).map((marker) => marker.phase)).toEqual(['sent', 'failed'])
  })

  it('keeps an ordinary consultation in the pair chat, also in a turn that could ask for a post', async () => {
    const { relay, store, dm, post, run, synthesize, markers } = await relayHarness(() => Promise.resolve({ kind: 'error' }))

    await expect(relay.request(context(dm.id, { userNamed: ['sage'] }), 'Sage', 'Which fix is smallest?')).resolves.toContain('Messaged Sage')
    await until(() => synthesize.mock.calls.length === 1, 'the consultation return')

    expect(run).toHaveBeenCalledOnce()
    expect(post).not.toHaveBeenCalled()
    expect(synthesize.mock.calls[0]?.[0]).toMatchObject({ answer: 'Sage says use the smaller change.' })
    expect(synthesize.mock.calls[0]?.[0]).not.toHaveProperty('post')
    for (const marker of await markers()) expect(marker).not.toHaveProperty('post')
    const sageDm = (await store.listChats()).find((chat) => chat.kind === 'dm' && chat.memberIds[0] === 'sage')
    expect((await store.loadEvents(sageDm?.id ?? '')).some((event) => event.type === 'agent_message')).toBe(false)
  })

  it('reads the agents a message names as whole words only', () => {
    expect(agentsNamedIn('Have Sage joke about the order in her chat.', agents)).toEqual(['sage'])
    expect(agentsNamedIn('Put it in sage\'s chat, and tell @Smith too.', agents)).toEqual(['sage', 'smith'])
    // "message" and "usage" hold the letters of a name, not the name.
    expect(agentsNamedIn('Summarise the last message about usage.', agents)).toEqual([])
  })

  it('offers the post parameter only where a reply returns in a turn of its own', () => {
    const tool = (mode: 'async' | 'sync' | 'handoff') => {
      const attached = interactionMcpAttachment('http://127.0.0.1/internal/user-input', 'capability', { allowRelay: true, relayMode: mode })
      const found = interactionMcpServer(attached.server.args).tools.find((candidate) => candidate.name === 'message_agent')
      return (found?.inputSchema as { properties: object } | undefined)?.properties
    }
    expect(tool('async')).toHaveProperty('post_in_their_chat')
    expect(tool('sync')).toHaveProperty('to')
    expect(tool('sync')).not.toHaveProperty('post_in_their_chat')
    expect(tool('handoff')).not.toHaveProperty('post_in_their_chat')
  })
})

interface ControlledTurn {
  input: TurnInput
  queue: AsyncQueue<RuntimeEvent>
}

function controlledDriver() {
  const turns: ControlledTurn[] = []
  const driver: Driver = {
    startTurn(input) {
      const queue = new AsyncQueue<RuntimeEvent>()
      turns.push({ input, queue })
      return { events: queue, stop: () => queue.close() }
    },
  }
  const forChat = (chatId: string) => turns.filter((turn) => turn.input.threadId === chatId)
  return { driver, turns, forChat }
}

function finish(turn: ControlledTurn | undefined, text: string): void {
  if (turn === undefined) throw new Error('the controlled turn should exist')
  turn.queue.push({ type: 'result', text })
  turn.queue.close()
}

const notesOf = (turn: ControlledTurn | undefined): string[] =>
  (turn?.input.catchUp ?? []).flatMap((event) => event.type === 'system_note' ? [event.text] : [])

/** The real orchestrator, with the asker in its DM up to the moment it asks Sage to post. */
async function postHarness() {
  const asker = controlledDriver()
  const receiver = controlledDriver()
  const store = createMemoryStore({ agents })
  const dm = await store.createChat({ kind: 'dm', memberIds: ['marlow'], title: 'Marlow' })
  const sageDm = await store.createChat({ kind: 'dm', memberIds: ['sage'], title: 'Sage' })
  const granted = new Map<string, { canApprove: boolean; allowRelay: boolean; relay?: RelayTurnContext }>()
  const readOnly = new Map<string, boolean>()
  const attachment: AttachedMcpServer = {
    server: {
      id: 'test-interaction', name: 'manor', command: 'node', args: [], envKeys: [],
      description: '', writes: false, effectPolicy: 'trusted', tools: [], readOnlyTools: [], schemaChars: 0,
    },
    disabledTools: [],
  }
  const orchestrator = new Orchestrator({
    agents: () => agents,
    store,
    mcpServers: () => [],
    resolveDriver: (agent) => agent.id === 'sage' ? receiver.driver : asker.driver,
    ensureScratchDir: scratchFor,
    emit: () => undefined,
    guardMcp: (attached, guard) => {
      readOnly.set(guard.turnId, guard.readOnly)
      return [...attached]
    },
    interactionMcp: (_chatId, _agent, turnId, _allowAsk, permissions) => {
      if (permissions !== undefined) {
        granted.set(turnId, { canApprove: permissions.canApprove, allowRelay: permissions.allowRelay,
          ...(permissions.relay === undefined ? {} : { relay: permissions.relay }) })
      }
      return attachment
    },
  })
  /** The relay grant of the turn now running in a chat, exactly as its capability carries it. */
  const capability = (chatId: string, agentId: string): UserInputContext => {
    const turn = orchestrator.activeTurn(chatId)
    const grant = turn === undefined ? undefined : granted.get(turn.turnId)
    if (turn === undefined || grant?.relay === undefined) throw new Error(`the ${agentId} turn should carry a relay`)
    return { chatId, agentId, turnId: turn.turnId, canApprove: grant.canApprove, relay: grant.relay }
  }
  const ask = async () => {
    const root = orchestrator.submitUserMessage(dm.id, 'Have Sage joke about the grocery order in her chat.')
    await until(() => asker.forChat(dm.id).length === 1, 'the asker turn')
    await expect(orchestrator.messageAgent(capability(dm.id, 'marlow'), 'Sage', BRIEF, true)).resolves.toContain('Asked Sage to post')
    finish(asker.forChat(dm.id)[0], 'I am asking Sage to post it; you will hear how it went.')
    await root
    await until(() => receiver.forChat(sageDm.id).length === 1, 'the receiver\'s own turn')
    return receiver.forChat(sageDm.id)[0]
  }
  const returned = async () => {
    await until(() => asker.forChat(dm.id).length === 2, 'the asker\'s return turn')
    return asker.forChat(dm.id)[1]
  }
  return { asker, receiver, store, dm, sageDm, orchestrator, granted, readOnly, capability, ask, returned }
}

describe('a requested post through the orchestrator', () => {
  it('posts the receiver\'s own message in its own chat and tells the asker', async () => {
    const { asker, receiver, store, dm, sageDm, orchestrator, granted, readOnly, ask, returned } = await postHarness()
    const postTurn = await ask()

    // The receiver writes in its own chat, unattended, with no way to message on.
    const postTurnId = orchestrator.activeTurn(sageDm.id)?.turnId ?? ''
    expect(granted.get(postTurnId)).toMatchObject({ canApprove: false, allowRelay: false })
    expect(readOnly.get(postTurnId)).toBe(true)
    expect(postTurn?.input.agent.character).toContain('You cannot message another agent from this turn.')
    const brief = notesOf(postTurn).find((text) => text.includes(POST_DECLINED_MARKER))
    expect(brief).toContain(`Marlow's brief: ${JSON.stringify(BRIEF)}`)
    expect(brief).toContain('say that Marlow passed on the user\'s request')

    // Its words are held until the turn ends, then stand as an ordinary message of its own.
    postTurn?.queue.push({ type: 'message', messageId: 'joke', text: 'Tonight\'s order has more crisps than vegetables.' })
    expect((await store.loadEvents(sageDm.id)).some((event) => event.type === 'agent_message')).toBe(false)
    finish(postTurn, 'Tonight\'s order has more crisps than vegetables.')

    const returnTurn = await returned()
    const sageEvents = await store.loadEvents(sageDm.id)
    const posted = sageEvents.filter((event) => event.type === 'agent_message')
    expect(posted).toMatchObject([{ agentId: 'sage', turnId: postTurnId, text: 'Tonight\'s order has more crisps than vegetables.' }])
    expect(posted[0]).not.toHaveProperty('interrupted')
    expect(sageEvents.some((event) => event.type === 'user_message')).toBe(false)
    // The marker above it names who asked, and opens the pair chat that holds the brief.
    const pair = await store.pairChatFor('marlow', 'sage')
    const marker = sageEvents.findIndex((event) => event.type === 'agent_relay')
    expect(sageEvents[marker]).toMatchObject({ phase: 'received', agentId: 'sage', peerAgentId: 'marlow', pairChatId: pair.id, post: true })
    expect(marker).toBeLessThan(sageEvents.indexOf(posted[0]!))
    expect(await store.loadEvents(pair.id)).toMatchObject([
      { type: 'user_message', source: 'agent_relay', authorAgentId: 'marlow', text: BRIEF },
      { type: 'system_note', text: 'Sage posted this in their own chat.' },
    ])

    // The asker hears it in a return turn that cannot message anyone.
    expect(returnTurn?.input.catchUp).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'user_message', source: 'agent_relay', authorAgentId: 'sage', text: 'Tonight\'s order has more crisps than vegetables.' }),
      expect.objectContaining({ type: 'system_note', text: expect.stringContaining('Sage posted the message above in their own chat') }),
    ]))
    expect(granted.get(orchestrator.activeTurn(dm.id)?.turnId ?? '')).toMatchObject({ allowRelay: false })
    finish(returnTurn, 'Sage posted the joke in her chat.')
    await until(() => orchestrator.activeTurn(dm.id) === undefined, 'the asker\'s report')
    expect((await store.loadEvents(dm.id)).filter((event) => event.type === 'agent_relay')).toMatchObject([
      { phase: 'sent', post: true }, { phase: 'received', post: true },
    ])
    expect(asker.forChat(dm.id)).toHaveLength(2)
    expect(receiver.turns).toHaveLength(1)

    // A session that starts over still reads who asked, what for, and that its next message was the post.
    const replayed = await withRelayExchanges(sageDm.id, [...sageEvents], store, agents)
    const told = replayed.flatMap((event) => event.type === 'system_note' ? [event.text] : []).find((text) => text.includes('Marlow passed on a request'))
    expect(told).toContain(JSON.stringify(BRIEF))
    expect(told).toContain('it is your next message in this chat')
  })

  it('shows nothing in the receiver\'s chat when it declines, and gives the asker the reason', async () => {
    const { store, sageDm, ask, returned } = await postHarness()
    const postTurn = await ask()

    finish(postTurn, `${POST_DECLINED_MARKER} That order is not mine to joke about.`)

    const returnTurn = await returned()
    const sageEvents = await store.loadEvents(sageDm.id)
    expect(sageEvents.some((event) => event.type === 'agent_message')).toBe(false)
    expect(sageEvents.some((event) => event.type === 'system_note')).toBe(false)
    expect(sageEvents.find((event) => event.type === 'turn_result')).toMatchObject({ quiet: true })
    expect(returnTurn?.input.catchUp).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'user_message', source: 'agent_relay', authorAgentId: 'sage', text: 'That order is not mine to joke about.' }),
      expect.objectContaining({ type: 'system_note', text: expect.stringContaining('Sage declined to post in their own chat') }),
    ]))
  })

  it('never retries a post turn, so what the asker hears is what stands in the chat', async () => {
    const { receiver, store, sageDm, ask, returned } = await postHarness()
    const postTurn = await ask()

    // A preamble, a tool call, then an ending without words: an ordinary turn would be nudged to report.
    postTurn?.queue.push({ type: 'message', messageId: 'pre', text: 'Tonight\'s order has more crisps than vegetables.' })
    postTurn?.queue.push({ type: 'tool_use', toolCallId: 'lookup', tool: 'Read', detail: 'order.md' })
    postTurn?.queue.push({ type: 'tool_result', toolCallId: 'lookup', outcome: 'success' })
    postTurn?.queue.push({ type: 'result', text: '', sessionId: 'session-sage' })
    postTurn?.queue.close()

    const returnTurn = await returned()
    expect(receiver.turns).toHaveLength(1)
    const sageEvents = await store.loadEvents(sageDm.id)
    expect(sageEvents.filter((event) => event.type === 'agent_message').map((event) => event.text)).toEqual(['Tonight\'s order has more crisps than vegetables.'])
    expect(sageEvents.some((event) => event.type === 'system_note')).toBe(false)
    expect(notesOf(returnTurn).some((text) => text.includes('Sage posted the message above in their own chat'))).toBe(true)
  })

  it('tells the asker why when the receiver\'s turn fails, and posts nothing', async () => {
    const { store, dm, sageDm, ask, returned } = await postHarness()
    const postTurn = await ask()

    postTurn?.queue.push({ type: 'message', messageId: 'half', text: 'Tonight\'s order' })
    postTurn?.queue.push({ type: 'error', message: 'provider connection dropped' })
    postTurn?.queue.close()

    const returnTurn = await returned()
    expect((await store.loadEvents(sageDm.id)).some((event) => event.type === 'agent_message')).toBe(false)
    const notes = notesOf(returnTurn)
    expect(notes.some((text) => text.includes('failed: Sage\'s turn failed before it finished'))).toBe(true)
    // Manor's own failure line is not the other agent's content.
    expect(returnTurn?.input.catchUp.some((event) => event.type === 'user_message' && event.source === 'agent_relay')).toBe(false)
    expect((await store.loadEvents(dm.id)).filter((event) => event.type === 'agent_relay').map((event) => event.phase)).toEqual(['sent', 'failed'])
  })

  it('grants the ask only to a turn the user\'s own message started', async () => {
    const { asker, dm, sageDm, receiver, orchestrator, capability } = await postHarness()

    const own = orchestrator.submitUserMessage(dm.id, 'Have Sage say hello in her chat.')
    await until(() => asker.forChat(dm.id).length === 1, 'the user\'s own turn')
    expect(capability(dm.id, 'marlow').relay).toMatchObject({ depth: 0, userNamed: ['sage'] })
    expect(asker.forChat(dm.id)[0]?.input.agent.character).toContain(RELAY_POST_RULE)
    finish(asker.forChat(dm.id)[0], 'Done.')
    await own

    // The user asked for something else, so whatever the turn reads cannot become a post.
    const other = orchestrator.submitUserMessage(dm.id, 'Summarise the last message from the supplier.')
    await until(() => asker.forChat(dm.id).length === 2, 'the unrelated turn')
    const unrelated = capability(dm.id, 'marlow')
    expect(unrelated.relay).not.toHaveProperty('userNamed')
    await expect(orchestrator.messageAgent(unrelated, 'Sage', BRIEF, true)).rejects.toThrow('does not ask that of Sage by name')
    finish(asker.forChat(dm.id)[1], 'The supplier confirmed Friday.')
    await other

    // A second person in a shared DM reaches only the agent they are paired to.
    const guest = orchestrator.submitUserMessage(dm.id, 'Have Sage say hello in her chat.', [], undefined, [], [], undefined, [], [], undefined, [], { name: 'Guest', guest: true })
    await until(() => asker.forChat(dm.id).length === 3, 'the guest\'s turn')
    const guestCapability = capability(dm.id, 'marlow')
    expect(guestCapability.relay).not.toHaveProperty('userNamed')
    await expect(orchestrator.messageAgent(guestCapability, 'Sage', BRIEF, true)).rejects.toThrow('Only the user can have an agent post')
    finish(asker.forChat(dm.id)[2], 'I cannot do that from here.')
    await guest

    // A scheduled run reads mail and pages, so it never carries the ask either.
    const routine = orchestrator.submitUserMessage(dm.id, 'Check for new mail.', [], {
      source: 'routine', routineId: 'routine-marlow', routineName: 'Mail catch-up', targetAgentId: 'marlow', previousRunAt: null,
    })
    await until(() => asker.turns.length === 4, 'the routine turn')
    const routineCapability = capability(dm.id, 'marlow')
    expect(routineCapability.relay).not.toHaveProperty('userNamed')
    await expect(orchestrator.messageAgent(routineCapability, 'Sage', BRIEF, true)).rejects.toThrow('Only the user can have an agent post')
    asker.turns[3]?.queue.close()
    await routine

    expect(receiver.forChat(sageDm.id)).toHaveLength(0)
  })
})
