import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import type { BotConfig, AttachedMcpServer, AntigravityModel, RuntimeEvent, TurnHandle, TurnInput } from '@manor/contracts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_ATTENDED_ONLY, ANTIGRAVITY_NO_REVIEW, ANTIGRAVITY_PROGRESS_RULE, buildAntigravityArgs, createAntigravityDriver, antigravityMcpServers, type AntigravityDriverOptions } from '../src/drivers/antigravityDriver.js'
import { failedReply, failureOf, limitResetsAt, mayBeFailedReply, modelsFromSession, thinkingChoice, turnUsage, usageFromOutput } from '../src/drivers/antigravityProtocol.js'
import { isResumeFailure } from '../src/drivers/resumeFailure.js'
import { awaitSessionCompact } from '../src/drivers/sessionCompact.js'
import { dataPaths } from '../src/paths.js'
import { isManorTool } from '../src/goalReview.js'

const fakeAgy = fileURLToPath(new URL('./fixtures/fakeAgy.mjs', import.meta.url))
let testHome = ''
let priorHome: string | undefined
const stateFile = () => path.join(testHome, '.fake-agy.json')
const logFile = () => path.join(testHome, '.fake-agy.log')
const account = (state: Record<string, unknown>) => writeFileSync(stateFile(), JSON.stringify(state))
const said = (): Record<string, any>[] => {
  if (!existsSync(logFile())) return []
  const text = readFileSync(logFile(), 'utf8')
  const cut = text.lastIndexOf('\n')
  if (cut <= 0) return []
  return text.slice(0, cut).split('\n').filter(Boolean).map((line) => JSON.parse(line))
}
const sentTo = (method: string) => said().filter((entry) => entry['method'] === method).map((entry) => entry['params'])

const sage: BotConfig = {
  id: 'sage', name: 'Sage', color: '#6FA8A0', driver: 'antigravity', model: 'antigravity:gemini-pro', effort: 'high',
  allowedTools: ['Bash'], mcpServers: [], memoryScope: false, role: 'Generalist', description: '', isCos: false,
  character: 'You are Sage.',
}
const server = (name: string, fields: Partial<AttachedMcpServer['server']> = {}): AttachedMcpServer => ({
  server: { id: name, name, command: '/bin/false', args: [], envKeys: [], tools: [], writes: false, ...fields } as AttachedMcpServer['server'],
  disabledTools: [],
})

const manor = server('manor', { tools: ['goal_reached'] })

let models: readonly AntigravityModel[]
const driver = (options: Partial<AntigravityDriverOptions> = {}) => createAntigravityDriver({
  bots: () => [sage],
  command: fakeAgy,
  models: { read: () => models, write: (next) => { models = next } },
  ...options,
})

const turn = (text: string, fields: Partial<TurnInput> = {}): TurnInput => ({
  bot: sage,
  threadId: 'chat_1',
  cwd: mkdtempSync(path.join(os.tmpdir(), 'manor-antigravity-test-')),
  catchUp: [{ id: 'evt_1', ts: 1, type: 'user_message', text, mentions: ['sage'] }],
  isFullCatchUp: true,
  repoPaths: [],
  ...fields,
})

async function drain(events: AsyncIterable<RuntimeEvent>): Promise<RuntimeEvent[]> {
  const collected: RuntimeEvent[] = []
  for await (const event of events) collected.push(event)
  return collected
}
const play = (input: TurnInput, options?: Partial<AntigravityDriverOptions>) => drain(driver(options).startTurn(input).events)
const result = (events: RuntimeEvent[]) => events.find((event) => event.type === 'result')
const errors = (events: RuntimeEvent[]) => events.flatMap((event) => event.type === 'error' ? [event.message] : [])

beforeAll(() => {
  priorHome = process.env.HOME
  testHome = mkdtempSync(path.join(os.tmpdir(), 'manor-antigravity-home-'))
  process.env.HOME = testHome
})

afterAll(() => {
  if (priorHome === undefined) delete process.env.HOME
  else process.env.HOME = priorHome
  if (testHome !== '') rmSync(testHome, { recursive: true, force: true })
})

beforeEach(() => {
  models = []
  rmSync(stateFile(), { force: true })
  rmSync(logFile(), { force: true })
})

describe('an Antigravity turn', () => {
  it('streams its answer on the model and effort of the turn', async () => {
    const events = await play(turn('hi'))
    expect(events.filter((event) => event.type === 'delta').map((event) => event.text).join('')).toBe('Hello there.')
    expect(result(events)).toMatchObject({ text: 'Hello there.', reportedModel: 'antigravity:gemini-pro', sessionId: expect.stringMatching(/^session-/) })
    expect(sentTo('session/set_config_option').map(({ configId, value }) => [configId, value])).toEqual([['model', 'gemini-pro'], ['thinking', 'high']])
  })

  it('presents itself honestly and passes the persona through the supported system prompt', async () => {
    await play(turn('hi'))
    expect(sentTo('initialize')[0]).toMatchObject({ clientInfo: { name: 'manor' }, clientCapabilities: { terminal: false } })
    expect(sentTo('session/new')[0]._meta).toEqual({ antigravity: { systemPrompt: { append: `You are Sage.\n\n${ANTIGRAVITY_PROGRESS_RULE}` } } })
    expect(sentTo('session/prompt')[0].prompt[0].text).not.toContain('You are Sage.')
    expect(sentTo('authenticate')).toEqual([])
    expect(said()[0]!['env']).not.toContain('SSH_CONNECTION')
  })

  it('puts the persona in the first message when there is no system prompt to add to', async () => {
    account({ append: false })
    const antigravity = driver()
    const input = turn('hi')
    const first = await drain(antigravity.startTurn(input).events)
    expect(sentTo('session/new')[0]._meta).toBeUndefined()
    expect(sentTo('session/prompt')[0].prompt[0].text).toMatch(/^You are Sage\./)
    expect(sentTo('session/prompt')[0].prompt[0].text).toContain(ANTIGRAVITY_PROGRESS_RULE)
    const sessionId = (result(first) as { sessionId: string }).sessionId
    const next = { ...input, sessionId, isFullCatchUp: false }
    await drain(antigravity.startTurn(next).events)
    expect(sentTo('session/prompt')[1].prompt[0].text).not.toContain('You are Sage.')
    // A restarted Manor cannot know what the conversation holds, so it says it again.
    await play(next)
    expect(sentTo('session/prompt')[2].prompt[0].text).toContain('You are Sage.')
  })

  it('shows what it does, uses Manor\'s tools and answers permission itself', async () => {
    const events = await play(turn('FAKE tools', { mcpServers: [manor] }))
    expect(said().find((entry) => entry['answers'] !== undefined)!['answers'])
      .toEqual({ edit: 'yes', manor: 'yes', twin: 'no', unknown: 'no', stranger: 'no', own: 'no', question: 'no', schedule: 'no' })
    const rows = events.filter((event) => event.type === 'tool_use')
    expect(rows.map((event) => event.toolCallId)).toEqual(['read', 'edit', 'manor', 'twin', 'own', 'later'])
    expect(rows[0]).toMatchObject({ tool: 'Read', targets: ['/tmp/notes.md'] })
    expect(isManorTool(rows[2]!.tool, 'goal_reached')).toBe(true)
    expect(events.filter((event) => event.type === 'todo_update')).toEqual([
      { type: 'todo_update', todos: [{ text: 'Read', status: 'completed' }, { text: 'Write', status: 'in_progress' }] },
    ])
    expect(events.find((event) => event.type === 'tool_result' && event.toolCallId === 'edit')).toMatchObject({ outcome: 'success', edits: [{ path: '/tmp/notes.md', before: 'a', after: 'b' }] })
    expect(events.find((event) => event.type === 'tool_result' && event.toolCallId === 'own')).toMatchObject({ outcome: 'error' })
    const order = events.map((event) => event.type)
    expect(order.indexOf('message')).toBeLessThan(order.indexOf('tool_use'))
    expect(result(events)).toMatchObject({ text: 'All done.', usage: { inputTokens: 900, outputTokens: 30 }, contextTokens: 1234, contextWindow: 200000 })
  })

  it('sandboxes a read-only turn even in linked folders, which stay readable', () => {
    const fields = { bot: { ...sage, allowedTools: ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'] }, repoPaths: ['/a'] }
    expect(buildAntigravityArgs(turn('advise', fields))).not.toContain('--sandbox')
    expect(buildAntigravityArgs(turn('advise', { ...fields, readOnly: true }))).toEqual([
      'acp', '--process-per-session', '--gemini-dir', dataPaths().antigravityHome, '--sandbox', '--add-dir', '/a',
    ])
  })

  it('changes nothing for a persona without tools', async () => {
    const input = turn('FAKE tools', { bot: { ...sage, allowedTools: [] }, mcpServers: [{ ...manor, server: { ...manor.server, writes: true } }] })
    expect(buildAntigravityArgs(input)).toContain('--sandbox')
    expect(buildAntigravityArgs(turn('hi', { repoPaths: ['/a', '/b'] }))).toEqual(['acp', '--process-per-session', '--gemini-dir', dataPaths().antigravityHome, '--add-dir', '/a', '--add-dir', '/b'])
    await play(input)
    expect(said().find((entry) => entry['answers'] !== undefined)!['answers']).toMatchObject({ edit: 'no', manor: 'yes', own: 'no' })
  })

  it('still answers after a refused call, where the program itself would stop without a word', async () => {
    const events = await play(turn('FAKE refused', { bot: { ...sage, allowedTools: [] } }))
    expect(sentTo('session/prompt')).toHaveLength(2)
    expect(result(events)).toMatchObject({ text: 'Hello there.', usage: { inputTokens: 10, outputTokens: 1 } })
  })

  it('shows its thinking in order with its calls, and each reply as a message of its own', async () => {
    const events = await play(turn('FAKE thoughts'))
    const shown = events.flatMap((event) => event.type === 'reasoning' || event.type === 'message' ? [`${event.type}: ${event.text}`]
      : event.type === 'tool_use' ? [`call: ${event.toolCallId}`] : [])
    expect(shown).toEqual(['reasoning: First.', 'reasoning: Second.', 'call: read', 'reasoning: In pieces.', 'message: One.', 'message: Two.'])
    expect(result(events)).toMatchObject({
      text: 'Two.',
      usage: { inputTokens: 100, outputTokens: 10, breakdown: { freshInputTokens: 40, cacheReadTokens: 60 } },
    })
  })

  it('names the size it compacts at when its window is larger', async () => {
    const large = await play(turn('FAKE thoughts'))
    const scale = { contextTokens: 20, contextWindow: 1_048_576, autoCompactTokens: 300_000 }
    expect(large.find((event) => event.type === 'context')).toEqual({ type: 'context', ...scale })
    expect(result(large)).toMatchObject(scale)
    expect(result(await play(turn('FAKE tools', { mcpServers: [manor] })))).not.toHaveProperty('autoCompactTokens')
  })

  it('sees a picture', async () => {
    const input = turn('FAKE picture')
    const file = path.join(input.cwd, 'photo.png')
    writeFileSync(file, 'abc')
    expect(result(await play({ ...input, imagePaths: [file] }))).toMatchObject({ text: 'A image/png of 3 bytes' })
  })

  it.each([['resume', {}], ['load, without repeating the old reply', { resume: false }]])('goes on in the same conversation after a restart, by %s', async (_name, state) => {
    account(state)
    const input = turn('hi')
    const sessionId = (result(await play(input)) as { sessionId: string }).sessionId
    const events = await play({ ...input, sessionId })
    expect(result(events)).toMatchObject({ text: 'Hello there.', sessionId })
    expect(events.filter((event) => event.type === 'message')).toHaveLength(1)
    expect(sentTo('session/new')).toHaveLength(1)
  })

  it('keeps the picked model when a resumed conversation does not repeat what it offers', async () => {
    const input = turn('hi')
    const sessionId = (result(await play(input)) as { sessionId: string }).sessionId
    account({ silentResume: true, sessions: [sessionId] })
    expect(result(await play({ ...input, sessionId }))).toMatchObject({ text: 'Hello there.', reportedModel: 'antigravity:gemini-pro' })
    expect(sentTo('session/set_config_option').at(-2)).toEqual({ sessionId, configId: 'model', value: 'gemini-pro' })
  })

  it('keeps the turn\'s keys out of the environment its shell shares', async () => {
    await play(turn('hi', { mcpServers: [{ ...manor, server: { ...manor.server, envKeys: ['MANOR_TEST_CAPABILITY'] }, runtimeEnv: { MANOR_TEST_CAPABILITY: 'one' } }] }))
    expect(sentTo('session/new')[0].mcpServers[0].env).toEqual([{ name: 'MANOR_TEST_CAPABILITY', value: 'one' }])
    expect(said()[0]!['env']).not.toContain('MANOR_TEST_CAPABILITY')
  })

  it('reports a conversation that is gone, so Manor starts a new one', async () => {
    const events = await play(turn('hi', { sessionId: 'session-gone' }))
    expect(errors(events).map(isResumeFailure)).toEqual([true])
  })

  it('never answers on another model than the one picked', async () => {
    const events = await play(turn('hi', { bot: { ...sage, model: 'antigravity:gemini-old' } }))
    expect(errors(events)).toEqual(['This Google account does not offer gemini-old. Pick another model.'])
    expect(sentTo('session/prompt')).toEqual([])
  })

  it('stops work it left running and says so', async () => {
    const events = await play(turn('FAKE background'))
    expect(events.slice(-3)).toMatchObject([
      { type: 'tool_result', toolCallId: 'server', outcome: 'stopped' },
      { type: 'background_stopped', titles: ['Start the dev server'] },
      { type: 'result', text: 'It runs.' },
    ])
    const pid = said().find((entry) => entry['background'] !== undefined)!['background']
    expect(() => process.kill(pid, 0)).toThrow()
  })
})

describe('a message during an Antigravity turn', () => {
  const pixel = 'data:image/png;base64,iVBORw0KGgo='
  const addition = { id: 'evt_2', ts: 2, type: 'user_message', text: 'and the docs', mentions: ['sage'], images: [{ name: 'a.png', dataUrl: pixel }] } as unknown as Parameters<NonNullable<TurnHandle['steer']>>[0]
  /** Adds the message once the slow command runs. */
  const steered = async (options?: Partial<AntigravityDriverOptions>) => {
    const handle = driver(options).startTurn(turn('FAKE slow'))
    const events: RuntimeEvent[] = []
    let outcome: Promise<string> | undefined
    for await (const event of handle.events) {
      events.push(event)
      if (event.type !== 'tool_use') continue
      outcome = handle.steer!(addition)
      void outcome.then((taken) => { if (taken === 'uncertain') handle.stop() })
    }
    return { handle, events, outcome: await outcome }
  }

  it('reaches it with its picture, and the running command finishes', async () => {
    const { handle, events, outcome } = await steered()
    expect(outcome).toBe('accepted')
    const [, second] = sentTo('session/prompt')
    expect(second.prompt[0].text).toContain('and the docs')
    expect(second.prompt[0].text).not.toContain('.png')
    expect(second.prompt[1]).toMatchObject({ type: 'image', mimeType: 'image/png' })
    expect(sentTo('session/cancel')).toEqual([])
    expect(events.find((event) => event.type === 'tool_result')).toMatchObject({ toolCallId: 'slow', outcome: 'success' })
    expect(result(events)).toMatchObject({ text: 'Both done.', usage: { inputTokens: 12, outputTokens: 3 } })
    expect(await handle.steer!(addition)).toBe('refused')
  })

  it('leaves the turn alone when it is refused', async () => {
    account({ steering: 'refused' })
    const { events, outcome } = await steered()
    expect(outcome).toBe('refused')
    expect(result(events)).toMatchObject({ text: 'Alone.' })
  })

  it('is taken after an earlier one was refused', async () => {
    account({ steering: 'refused first', steeredMs: 500 })
    const handle = driver({ steeringTimeoutMs: 300 }).startTurn(turn('FAKE slow'))
    let outcomes: Promise<string>[] = []
    for await (const event of handle.events) {
      if (event.type === 'tool_use') outcomes = [handle.steer!(addition), handle.steer!(addition)]
    }
    expect((await Promise.all(outcomes)).sort()).toEqual(['accepted', 'refused'])
  })

  it('is uncertain when nothing says it arrived', async () => {
    account({ steering: 'silent' })
    const { events, outcome } = await steered({ steeringTimeoutMs: 100, stopGraceMs: 100 })
    expect(outcome).toBe('uncertain')
    expect(result(events)).toBeUndefined()
  })

  it('ends the turn on its error once it was taken', async () => {
    account({ steering: 'fails' })
    const { events, outcome } = await steered()
    expect(outcome).toBe('accepted')
    expect(errors(events)).toEqual(['lost it'])
  })

  it('is refused before the turn has begun', async () => {
    const handle = driver().startTurn(turn('hi'))
    expect(await handle.steer!(addition)).toBe('refused')
    await drain(handle.events)
    expect(sentTo('session/prompt')).toHaveLength(1)
  })
})

describe('compacting an Antigravity conversation', () => {
  const asked = () => sentTo('session/prompt').map(({ prompt }): string => prompt[0].text)
  const isContinuation = (text: string) => text.includes('Continue exactly where you stopped')
  const phases = (events: RuntimeEvent[]) => events.flatMap((event) => event.type === 'compaction' ? [`${event.phase} ${event.contextTokens ?? ''}`.trim()] : [])

  it('compacts a history that fills up during a turn, and has the bot go on where that cut it off', async () => {
    let spends = 0
    const antigravity = driver({ onSpend: () => { spends += 1 } })
    const input = turn('FAKE full', { volatileBlocks: [{ key: 'notes', text: 'Free today.' }] })
    const events = await drain(antigravity.startTurn(input).events)
    const shown = events.flatMap((event) => event.type === 'context' ? [`context ${event.contextTokens}`]
      : event.type === 'compaction' ? [`compaction ${event.phase} ${event.contextTokens ?? ''}`.trim()]
        : event.type === 'tool_use' ? [`call ${event.toolCallId}`]
          : event.type === 'message' ? [`message ${event.text}`] : [])
    expect(shown).toEqual([
      'call long', 'context 310000', 'compaction start', 'context 312000',
      'context 120000', 'compaction end 120000', 'call next', 'message Carried on.', 'context 121000',
    ])
    expect(asked().slice(1)).toEqual(['/compact', expect.stringContaining('Continue exactly where you stopped')])
    expect(result(events)).toMatchObject({ text: 'Carried on.', compacted: true, contextTokens: 121000 })
    expect(spends).toBe(4)

    // The compacted history may have lost Manor's context, so the next turn sends it again.
    const sessionId = (result(events) as { sessionId: string }).sessionId
    await drain(antigravity.startTurn({ ...input, catchUp: turn('hi').catchUp, sessionId, isFullCatchUp: false }).events)
    expect(asked().at(-1)).toContain('Free today.')
  })

  it.each([
    // Only a command that was still running wakes the bot by itself.
    { name: 'went on by itself', fullCompact: 'woken', compactions: ['start', 'end 120000'], continuations: 0, text: 'Woke up.' },
    { name: 'refused to compact', fullCompact: 'refused', compactions: ['start', 'failed'], continuations: 0, text: 'Uncompacted.' },
    // The second one ends after the answer, with no step left to judge it or to go on with.
    { name: 'kept its full history', fullCompact: 'unshrunk', compactions: ['start', 'failed', 'start'], continuations: 1, text: 'Carried on.' },
    // Nothing after its last call, so the turn's own report retry takes over.
    { name: 'stays silent when asked to go on', fullCompact: 'silent', compactions: ['start', 'end 120000'], continuations: 1, text: '' },
    { name: 'fills up again and again', fullCompact: 'refills', compactions: ['start', 'end 120000', 'start', 'end 120000'], continuations: 2, text: 'Carried on.' },
  ])('asks a bot that $name to go on $continuations times', async ({ fullCompact, compactions, continuations, text }) => {
    account({ fullCompact })
    const events = await play(turn('FAKE full'))
    expect(phases(events)).toEqual(compactions)
    expect(asked().filter(isContinuation)).toHaveLength(continuations)
    expect(result(events)).toMatchObject({ text })
    expect('compacted' in result(events)!).toBe(compactions.includes('end 120000'))
  })

  it('delivers a message sent during a compaction, and asks nothing on top', async () => {
    account({ fullCompact: 'joined' })
    const handle = driver().startTurn(turn('FAKE full'))
    const events: RuntimeEvent[] = []
    let outcome: Promise<string> | undefined
    for await (const event of handle.events) {
      events.push(event)
      if (event.type === 'compaction' && event.phase === 'start') {
        outcome = handle.steer!({ id: 'evt_2', ts: 2, type: 'user_message', text: 'and the docs', mentions: ['sage'] })
      }
    }
    expect(await outcome).toBe('accepted')
    expect(asked().slice(1)).toEqual(['/compact', expect.stringContaining('and the docs')])
    expect(phases(events)).toEqual(['start', 'end 120000'])
    expect(result(events)).toMatchObject({ text: 'With the docs.' })
  })

  it('sends Manor\'s context again after a compacted turn that was stopped', async () => {
    account({ fullCompact: 'hangs' })
    const antigravity = driver()
    const input = turn('FAKE full', { volatileBlocks: [{ key: 'notes', text: 'Free today.' }] })
    const sessionId = (result(await play(turn('hi'), {})) as { sessionId: string }).sessionId
    const resumed = { ...input, sessionId, isFullCatchUp: false }
    // A first turn on the session delivers the context, so a plain next one would leave it out.
    await drain(antigravity.startTurn({ ...resumed, catchUp: turn('hi').catchUp }).events)
    const handle = antigravity.startTurn(resumed)
    const seen: RuntimeEvent[] = []
    for await (const event of handle.events) {
      seen.push(event)
      if (event.type === 'compaction') handle.stop()
    }
    expect(phases(seen)).toEqual(['start'])
    expect(asked().at(-1)).toBe('/compact')
    await drain(antigravity.startTurn({ ...resumed, catchUp: turn('hi').catchUp }).events)
    expect(sentTo('session/prompt').at(-1).prompt[0].text).toContain('Free today.')
  })

  it('asks the program, in the same conversation, and sends Manor\'s context again after it', async () => {
    const antigravity = driver()
    const input = turn('hi', { volatileBlocks: [{ key: 'notes', text: 'Free today.' }] })
    const sessionId = (result(await drain(antigravity.startTurn(input).events)) as { sessionId: string }).sessionId
    const next = { ...input, sessionId, isFullCatchUp: false }
    await drain(antigravity.startTurn(next).events)
    expect(sentTo('session/prompt')[1].prompt[0].text).not.toContain('Free today.')

    const handle = antigravity.compactSession!({ bot: sage, threadId: 'chat_1', cwd: input.cwd, repoPaths: [], sessionId })
    expect(await awaitSessionCompact(handle)).toEqual({ ok: true })
    expect(sentTo('session/prompt')[2]).toEqual({ sessionId, prompt: [{ type: 'text', text: '/compact' }] })
    expect(await handle.steer!({ id: 'evt_2', ts: 2, type: 'user_message', text: 'x', mentions: [] } as never)).toBe('refused')

    await drain(antigravity.startTurn(next).events)
    expect(sentTo('session/prompt')[3].prompt[0].text).toContain('Free today.')
  })

  it('reports a compact that failed', async () => {
    const handle = driver().compactSession!({ bot: sage, threadId: 'chat_1', cwd: turn('').cwd, repoPaths: [], sessionId: 'session-gone' })
    expect(await awaitSessionCompact(handle)).toMatchObject({ ok: false, reason: expect.stringContaining('not found') })
  })
})

describe('an Antigravity turn that does not finish', () => {
  it.each(['FAKE wait', 'FAKE wait stubborn'])('stops when asked (%s)', async (text) => {
    const handle = driver({ stopGraceMs: 80 }).startTurn(turn(text))
    const events: RuntimeEvent[] = []
    for await (const event of handle.events) {
      events.push(event)
      if (event.type === 'delta') handle.stop()
    }
    expect(events.map((event) => event.type)).toEqual(['delta'])
    expect(said().some((entry) => entry['method'] === 'session/cancel')).toBe(true)
  })

  it('reports a crash with what the program said', async () => {
    const [message] = errors(await play(turn('FAKE crash')))
    expect(message).toContain('exited with code 3')
    expect(message).toContain('out of memory')
  })

  it('gives up on silence', async () => {
    const [message] = errors(await play(turn('FAKE wait stubborn'), { idleTimeoutMs: 450 }))
    expect(message).toContain('went quiet')
  })

  it('keeps a conversation it could not reopen in time, or whose connectors do not fit', async () => {
    account({ stallResume: true })
    const slow = errors(await play(turn('hi', { sessionId: 'session-1' }), { idleTimeoutMs: 450 }))
    const unfit = errors(await play(turn('hi', { sessionId: 'session-1', mcpServers: [{ ...manor, disabledTools: ['x'] }] })))
    expect(slow[0]).toContain('went quiet')
    expect(unfit[0]).toContain('cannot enforce')
    expect([...slow, ...unfit].some(isResumeFailure)).toBe(false)
  })

  it.each([
    ['FAKE limit', 'limit', 'usage limit'],
    ['FAKE refusal', 'limit', 'usage limit'],
    ['FAKE restricted', 'restricted', 'does not let this account'],
  ])('%s shows as %s and not as an answer', async (text, kind, words) => {
    let changes = 0
    const antigravity = driver({ onAccountChange: () => { changes += 1 } })
    const events = await drain(antigravity.startTurn(turn(text)).events)
    expect(events.map((event) => event.type)).toEqual(['error'])
    expect(errors(events)[0]).toContain(words)
    expect(await antigravity.describeAccount!()).toMatchObject({ signedIn: true, problem: { kind } })
    await drain(antigravity.startTurn(turn('hi')).events)
    expect((await antigravity.describeAccount!()).problem).toBeUndefined()
    expect(changes).toBe(2)
  })

  it('says when a spent quota is back', async () => {
    const antigravity = driver()
    const events = await drain(antigravity.startTurn(turn('FAKE quota')).events)
    expect(events.map((event) => event.type)).toEqual(['error'])
    const [message] = errors(events)
    expect(message).toMatch(/usage limit of this Google account\. It resets (?:at|on .+ at) \d\d:\d\d\.$/)
    expect(await antigravity.describeAccount!()).toMatchObject({ problem: { kind: 'limit', message } })
    // The reset moment rides on the error, so the turn can wait for it rather than fail.
    expect(events[0]).toMatchObject({ usageLimit: { resetsAt: expect.any(Number) } })
  })

  it('asks to sign in', async () => {
    account({ signedIn: false })
    expect(errors(await play(turn('hi')))[0]).toContain('not signed in')
    expect(errors(await play(turn('hi', { sessionId: 'session-1' })))[0]).toContain('not signed in')
  })

  it('says so when the program is missing', async () => {
    expect(errors(await play(turn('hi'), { command: 'agy' }))[0]).toContain('not installed')
  })

  it.each([{ infrastructure: true }, { unattended: true as const }])('refuses work nobody is there for: %o', async (fields) => {
    expect(errors(await play(turn('hi', fields)))).toEqual([ANTIGRAVITY_ATTENDED_ONLY])
    expect(said()).toEqual([])
  })
})

describe('a sealed Antigravity turn', () => {
  const sealed = { images: [{ mimeType: 'image/png' as const, data: 'aGk=' }] }

  it('runs an agent without tools from a home inside its own folder', async () => {
    const input = turn('hi', { sealed })
    expect(errors(await play(input))).toEqual([])
    const { start } = said().find((entry) => 'start' in entry)!
    const home = path.join(input.cwd, 'antigravity-home')
    expect(start).toEqual(expect.arrayContaining(['--sandbox', '--agent', 'manor-sealed']))
    expect(start[start.indexOf('--gemini-dir') + 1]).toBe(home)
    expect(readFileSync(path.join(home, 'config', 'agents', 'manor-sealed.md'), 'utf8')).toContain('tools: []')
    expect(sentTo('session/prompt')[0].prompt).toContainEqual({ type: 'image', mimeType: 'image/png', data: 'aGk=' })
  })
})

describe('what Antigravity is kept out of', () => {
  it('the review bot\'s own turn', async () => {
    expect(errors(await play(turn('hi', { review: true })))).toEqual([ANTIGRAVITY_NO_REVIEW])
  })

  it('a program too old for it', async () => {
    account({ version: '1.4.9' })
    expect(errors(await play(turn('hi')))[0]).toContain('too old')
    expect(said()).toEqual([])
  })
})

describe('a delegated task', () => {
  it('runs, unless nobody is there for it', async () => {
    expect(result(await play(turn('hi', { infrastructure: true, delegated: true })))).toMatchObject({ text: 'Hello there.' })
    expect(errors(await play(turn('hi', { infrastructure: true, delegated: true, unattended: true })))).toEqual([ANTIGRAVITY_ATTENDED_ONLY])
  })
})

describe('the Google account', () => {
  it('is asked of the program, with the models it offers', async () => {
    const antigravity = driver()
    expect(await antigravity.describeRuntime!()).toEqual({ command: 'fakeAgy.mjs', version: '1.5.22' })
    expect(await antigravity.describeAccount!()).toEqual({ signedIn: true, canSignOut: true })
    expect(models).toEqual([
      { value: 'antigravity:gemini-flash', label: 'Gemini Flash', efforts: ['low', 'high'] },
      { value: 'antigravity:gemini-pro', label: 'Gemini Pro', efforts: ['low', 'medium', 'high'] },
    ])
    await antigravity.describeAccount!()
    expect(sentTo('session/new')).toHaveLength(1)
    expect(sentTo('session/prompt')).toEqual([])
    await drain(antigravity.startTurn(turn('hi')).events)
    expect(models[1]).toMatchObject({ efforts: ['low', 'medium', 'high', 'xhigh', 'max'] })
    expect(models[0]!.value).toBe('antigravity:gemini-flash')
  })

  it('signs in and out through the program', async () => {
    account({ signedIn: false })
    const antigravity = driver()
    expect(await antigravity.describeAccount!()).toEqual({ signedIn: false })
    const run = antigravity.startSignIn!()
    await new Promise<void>((resolve) => run.onExit(resolve))
    expect(sentTo('authenticate')).toEqual([{ methodId: 'oauth-personal' }])
    expect(await antigravity.describeAccount!()).toMatchObject({ signedIn: true })
    expect(models).toHaveLength(2)
    expect(await antigravity.signOut!()).toEqual({ ok: true })
    expect(await antigravity.describeAccount!()).toEqual({ signedIn: false })
    expect(models).toEqual([])
  })

  it('opens no sign-in that was cancelled at once', async () => {
    account({ signedIn: false })
    const run = driver().startSignIn!()
    run.stop()
    await new Promise<void>((resolve) => run.onExit(resolve))
    expect(sentTo('authenticate')).toEqual([])
  })

  it('drops a slow answer about an account that signed out meanwhile', async () => {
    account({ delayMs: 200 })
    const antigravity = driver()
    const slow = antigravity.describeAccount!()
    while (sentTo('session/new').length === 0) await new Promise((resolve) => setTimeout(resolve, 10))
    await antigravity.signOut!()
    expect(await antigravity.describeAccount!()).toEqual({ signedIn: false })
    await slow
    expect(models).toEqual([])
  })

  it('says when the program cannot sign out', async () => {
    account({ logout: false })
    const antigravity = driver()
    expect(await antigravity.describeAccount!()).toEqual({ signedIn: true })
    expect(await antigravity.signOut!()).toMatchObject({ ok: false })
  })

  it('tells an old program, a restricted account and a missing program apart', async () => {
    account({ version: '1.4.9' })
    expect(await driver().describeAccount!()).toMatchObject({ signedIn: null, problem: { kind: 'attention', message: expect.stringContaining('too old') } })
    account({ restricted: true })
    expect(await driver().describeAccount!()).toMatchObject({ signedIn: true, problem: { kind: 'restricted' } })
    rmSync(logFile(), { force: true })
    const missing = driver({ command: 'agy' })
    expect(await missing.describeRuntime!()).toEqual({ command: 'agy', version: null })
    expect(await missing.describeAccount!()).toEqual({ signedIn: null })
    expect(await missing.readProviderUsage!()).toBeNull()
    expect(said()).toEqual([])
  })

  it('reads limits from the account and never makes one up', async () => {
    account({ usage: [
      { name: 'Gemini', buckets: [{ id: 'a', window: '5h', remaining_fraction: 0.75, reset_time: '2030-01-01T00:00:00Z' }, { id: 'b', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] },
      { name: 'Other', buckets: [{ id: 'c', window: 'weekly' }] },
    ] })
    expect(await driver().readProviderUsage!()).toMatchObject({ provider: 'antigravity', status: 'ok', windows: [
      { label: 'Gemini 5 hours', usedPercent: 25, resetsAt: Date.parse('2030-01-01T00:00:00Z'), minutes: 300 },
      { label: 'Gemini Weekly', usedPercent: 0 },
    ] })
    account({})
    expect(await driver().readProviderUsage!()).toMatchObject({ status: 'unavailable', windows: [] })
    account({ version: '1.5.2', usage: [{ buckets: [{ id: 'a', remaining_fraction: 1 }] }] })
    expect(await driver().readProviderUsage!()).toMatchObject({ status: 'unavailable' })
    account({ signedIn: false })
    expect(await driver().readProviderUsage!()).toBeNull()
    expect(usageFromOutput('not json', 1)).toMatchObject({ status: 'unavailable' })
  })

  it('names the plan the account\'s session reports, and none when it reports none', async () => {
    const usage = [{ buckets: [{ id: 'a', window: '5h', remaining_fraction: 0.5 }] }]
    account({ tier: 'Google AI Pro', usage })
    expect(await driver().readProviderUsage!()).toMatchObject({ status: 'ok', plan: 'Google AI Pro' })
    account({ usage })
    expect(await driver().readProviderUsage!()).not.toHaveProperty('plan')
  })

  it('keeps showing limits when the account check does not answer', async () => {
    account({ broken: true, usage: [{ buckets: [{ id: 'a', window: '5h', remaining_fraction: 0.5 }] }] })
    const antigravity = driver()
    expect(await antigravity.describeAccount!()).toEqual({ signedIn: null })
    expect(await antigravity.readProviderUsage!()).toMatchObject({ status: 'ok', windows: [{ usedPercent: 50 }] })
  })

  it('asks nothing more of it right after a turn proved it', async () => {
    account({ usage: [{ buckets: [{ id: 'a', remaining_fraction: 0.5 }] }] })
    const antigravity = driver()
    await drain(antigravity.startTurn(turn('hi')).events)
    expect(await antigravity.readProviderUsage!()).toMatchObject({ status: 'ok' })
    expect(await antigravity.describeAccount!()).toEqual({ signedIn: true, canSignOut: true })
    expect(sentTo('session/new')).toHaveLength(1)
  })

  it('installs only with room for it', async () => {
    await expect(driver({ freeBytes: async () => 10 }).installCommand!()).rejects.toThrow('1.25 GB')
    expect((await driver({ freeBytes: async () => 1e12 }).installCommand!()).args.join(' ')).toContain('https://antigravity.google/cli/install.sh')
  })
})

describe('what the bot says', () => {
  it('knows Google\'s errors from an answer about them', () => {
    expect(failureOf(failedReply('RESOURCE_EXHAUSTED (code 429): spent')!)).toBe('limit')
    expect(failureOf(failedReply('Error 403, Message: no, Status: PERMISSION_DENIED')!)).toBe('restricted')
    expect(failedReply('You saw RESOURCE_EXHAUSTED (code 429): that means the limit is spent.')).toBeUndefined()
    expect(mayBeFailedReply('Error 4')).toBe(true)
    expect(mayBeFailedReply('RESOURCE_EX')).toBe(true)
    for (const reply of ['I think', 'OK, done', 'Errors are fine', 'Hello']) expect(mayBeFailedReply(reply)).toBe(false)
  })

  it('knows a spent quota from an answer about one', () => {
    const real = '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h6m15s.'
    expect(failureOf(failedReply(real)!)).toBe('limit')
    expect(limitResetsAt(real, 1_000)).toBe(1_000 + ((2 * 60 + 6) * 60 + 15) * 1_000)
    expect(limitResetsAt('Resets in 6d23h.', 0)).toBe((6 * 24 + 23) * 3_600_000)
    expect(limitResetsAt('Resets in a while', 0)).toBeUndefined()
    for (let length = 1; length <= real.length; length += 1) expect(mayBeFailedReply(real.slice(0, length))).toBe(true)
    for (const reply of [
      `You saw "${real}" because the five hour limit is spent.`,
      `${real}\n\nThat line means the five hour limit is spent.`,
      'Individual quota reached. That is what the log says, so wait until tonight.',
      'Individual quota reached. The guide says "upgrade your subscription" is generic advice.',
      'Individual quota reached. Resets in 2h means you can go on tonight.',
      'Individual quota reached.',
      'Your individual quota is fine. It resets in 2h.',
    ]) expect(failedReply(reply)).toBeUndefined()
    expect(mayBeFailedReply('⚠ Individual plans')).toBe(false)
    expect(mayBeFailedReply('In short')).toBe(false)
  })

  it('counts cached tokens as input once, over every prompt of the turn', () => {
    const first = { inputTokens: 4894, outputTokens: 1397, cachedReadTokens: 19137, cachedWriteTokens: 0, thoughtTokens: 1285, totalTokens: 25428 }
    expect(turnUsage([first])).toMatchObject({ inputTokens: 24031, outputTokens: 1397, breakdown: { freshInputTokens: 4894, cacheReadTokens: 19137, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 } })
    expect(turnUsage([first, undefined, { inputTokens: 6, outputTokens: 3, cachedReadTokens: 100 }])).toMatchObject({ inputTokens: 24137, outputTokens: 1400, breakdown: { freshInputTokens: 4900, cacheReadTokens: 19237 } })
    expect(turnUsage([{ inputTokens: 9, outputTokens: 1 }])).toEqual({ inputTokens: 9, outputTokens: 1 })
    expect(turnUsage([undefined])).toBeUndefined()
  })

  it('reads models in groups and from an older program, and tells twins apart', () => {
    const grouped = { configOptions: [{ id: 'model', type: 'select', currentValue: 'b', options: [{ group: 'x', name: 'X', options: [{ value: 'a', name: 'Pro' }, { value: 'b', name: 'Pro' }] }] }] }
    expect(modelsFromSession(grouped, [], true)).toEqual([
      { value: 'antigravity:b', label: 'Pro (b)', efforts: ['high'] },
      { value: 'antigravity:a', label: 'Pro (a)', efforts: ['low', 'medium', 'high'] },
    ])
    expect(modelsFromSession({ models: { currentModelId: 'a', availableModels: [{ modelId: 'a', name: 'A' }] } }, [], true)).toMatchObject([{ value: 'antigravity:a' }])
    expect(modelsFromSession({}, [], true)).toBeUndefined()
  })

  it('runs at the nearest effort the model has', () => {
    const levels = (current: string, ...values: string[]) => [{ id: 't', category: 'thought_level', type: 'select', currentValue: current, options: values.map((value) => ({ value, name: value })) }]
    expect(thinkingChoice(levels('low', 'low', 'high'), 'max')).toEqual({ id: 't', value: 'high' })
    expect(thinkingChoice(levels('high', 'medium', 'high'), 'low')).toEqual({ id: 't', value: 'medium' })
    expect(thinkingChoice(levels('extra', 'high', 'extra'), 'xhigh')).toBeUndefined()
    expect(thinkingChoice([], 'high')).toBeUndefined()
  })

  it('hands over connectors with only the values the program itself gets', () => {
    const env = { MANOR_CAPABILITY: 'one' }
    expect(antigravityMcpServers([
      server('web', { command: undefined, url: 'http://127.0.0.1:1/mcp', httpHeaders: [{ name: 'X-Manor', envKey: 'MANOR_CAPABILITY' }, { name: 'X-Secret', envKey: 'SECRET' }] } as Partial<AttachedMcpServer['server']>),
      server('local', { envKeys: ['MANOR_CAPABILITY', 'SECRET'] }),
    ], env)).toEqual([
      { type: 'http', name: 'web', url: 'http://127.0.0.1:1/mcp', headers: [{ name: 'X-Manor', value: 'one' }] },
      { name: 'local', command: '/bin/false', args: [], env: [{ name: 'MANOR_CAPABILITY', value: 'one' }] },
    ])
    expect(() => antigravityMcpServers([{ ...server('web'), disabledTools: ['x'] }], {})).toThrow('cannot enforce')
  })
})
