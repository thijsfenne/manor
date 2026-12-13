import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AgentConfigSchema, ChatOverrideSchema, ChatSchema, HouseSettingsSchema, MODELS, RoutineSchema, SubagentPolicySchema, ThreadEventSchema,
  WorkHandoffSchema, checkSubagentChoice, type AgentConfig, type TurnInput,
} from '@manor/contracts'
import { Orchestrator } from '../src/orchestrator.js'
import { createSqliteStore } from '../src/stores/sqliteStore.js'
import { SQLITE_SCHEMA_VERSION } from '../src/stores/sqliteDatabase.js'
import { sage, scratchFor, scripted, seededChat, smith } from './helpers.js'

type Stored = ReturnType<typeof createSqliteStore>
const directories: string[] = []
const opened: Stored[] = []
afterEach(() => {
  for (const store of opened.splice(0)) try { store.close() } catch { /* closed by the test */ }
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const open = (filename: string, agents?: AgentConfig[]): Stored => {
  const store = createSqliteStore({ filename, ...(agents === undefined ? {} : { agents, seed: true }) })
  opened.push(store)
  return store
}
const fresh = (agents: AgentConfig[] = [sage, smith]) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'manor-grok-build-'))
  directories.push(directory)
  const filename = path.join(directory, 'manor.sqlite')
  return { filename, store: open(filename, agents) }
}
/** Closes the store as a Manor from before Grok Build left it, and opens it again through the migration. */
const migrate = (store: Stored, filename: string): Stored => {
  store.db.exec('PRAGMA user_version = 25')
  store.close()
  // The copy made first is named to the second, and one test migrates more than once in it.
  rmSync(path.join(path.dirname(filename), 'pre-migration'), { recursive: true, force: true })
  return open(filename)
}

const put = (store: Stored, collection: string, key: string, value: unknown) =>
  store.db.prepare(`INSERT INTO records(collection, key, value) VALUES(?, ?, ?)
    ON CONFLICT(collection, key) DO UPDATE SET value = excluded.value`).run(collection, key, JSON.stringify(value))
const raw = (store: Stored, collection: string, key: string): string | undefined => {
  const row = store.db.prepare('SELECT value FROM records WHERE collection = ? AND key = ?').get(collection, key)
  return row === undefined ? undefined : String(row.value)
}
const read = (store: Stored, collection: string, key: string) => JSON.parse(raw(store, collection, key) ?? 'null')
const keys = (store: Stored, collection: string): string[] =>
  store.db.prepare('SELECT key FROM records WHERE collection = ? ORDER BY key').all(collection).map((row) => String(row.key))
const dump = (store: Stored) => JSON.stringify([
  store.db.prepare('SELECT collection, key, value FROM records ORDER BY collection, key').all(),
  store.db.prepare('SELECT seq, chat_id, event_id, payload FROM events ORDER BY seq').all(),
])
const putEvent = (store: Stored, chatId: string, number: number, event: object): string => {
  const payload = JSON.stringify({ id: `evt_${number}`, ts: number, ...event })
  store.db.prepare('INSERT INTO events(chat_id, event_id, payload) VALUES(?, ?, ?)').run(chatId, `evt_${number}`, payload)
  return payload
}
const payloads = (store: Stored, chatId: string): string[] =>
  store.db.prepare('SELECT payload FROM events WHERE chat_id = ? ORDER BY seq').all(chatId).map((row) => String(row.payload))

const opus = { driver: 'cursor', model: 'cursor-claude-opus-5-5', effort: 'max', speed: 'fast' }
const usage = { inputTokens: 1, outputTokens: 1 }

describe('migration 026, Cursor becomes Grok Build', () => {
  it('moves what can still run and leaves every other pin alone', async () => {
    const { store, filename } = fresh()
    const { chatId, projectId } = await seededChat(store)
    put(store, 'agents', 'sage', { ...sage, ...opus })
    put(store, 'agents', 'smith', { ...smith, character: 'You review cursor-grok-4.7 and Cursor.' })
    const pins: Record<string, object> = {
      one: { ...opus, auto: false, autoResolved: true },
      two: { driver: 'cursor', model: 'cursor-grok-4.6', effort: 'medium', auto: true },
      three: { driver: 'cursor' },
      four: { model: 'cursor-grok-4.7', effort: 'max' },
      five: { driver: 'claude', model: 'claude-opus-5-5', lastOn: { cursor: { model: 'cursor-composer-2.5', effort: 'high' } } },
      six: { driver: 'codex', model: 'gpt-6.2-sol', effort: 'max', speed: 'fast' },
    }
    for (const [agent, pin] of Object.entries(pins)) put(store, 'pins', `${chatId}::${agent}`, pin)
    const routine = await store.saveRoutine({
      projectId, chatId: null, agentId: 'sage', name: 'Morning', description: '', prompt: 'Ask Cursor for news with cursor-grok-4.7.',
      cron: '0 7 * * *', timezone: 'Europe/Amsterdam', enabled: true, notify: false, model: null, effort: null,
    })
    put(store, 'routines', routine.id, { ...read(store, 'routines', routine.id), model: 'cursor-muse-wonder-1.0', effort: 'max' })
    const agentBefore = raw(store, 'agents', 'smith')

    const after = migrate(store, filename)
    const pin = (agent: string) => read(after, 'pins', `${chatId}::${agent}`)
    expect(read(after, 'agents', 'sage')).toEqual({ ...sage, driver: 'grok', model: 'grok-4.7', effort: 'xhigh' })
    expect(AgentConfigSchema.safeParse(read(after, 'agents', 'sage')).success).toBe(true)
    expect(raw(after, 'agents', 'smith')).toBe(agentBefore)
    expect(pin('one')).toEqual({ driver: 'grok', model: 'grok-4.7', effort: 'xhigh', auto: false, autoResolved: true })
    expect(pin('two')).toEqual({ driver: 'grok', model: 'grok-4.6', effort: 'medium', auto: true })
    expect(pin('three')).toEqual({ driver: 'grok' })
    expect(pin('four')).toEqual({ model: 'grok-4.7', effort: 'xhigh', driver: 'grok' })
    expect(pin('five')).toEqual({ driver: 'claude', model: 'claude-opus-5-5', lastOn: { grok: { model: 'grok-4.7', effort: 'high' } } })
    expect(raw(after, 'pins', `${chatId}::six`)).toBe(JSON.stringify(pins.six))
    for (const agent of Object.keys(pins)) expect(ChatOverrideSchema.safeParse(pin(agent)).success).toBe(true)
    expect(RoutineSchema.parse(read(after, 'routines', routine.id))).toMatchObject({
      model: 'grok-4.7', effort: 'xhigh', prompt: 'Ask Cursor for news with cursor-grok-4.7.',
    })
  })

  it('drops the sessions Cursor minted, never renames one, and keeps the others', async () => {
    const { store, filename } = fresh()
    const { chatId, projectId } = await seededChat(store)
    const parent = await store.createChat({ kind: 'project', projectId })
    put(store, 'sessions', `${chatId}::sage::cursor`, { sessionId: 'cursor-1', driver: 'cursor' })
    put(store, 'sessions', `${chatId}::sage::claude`, { sessionId: 'claude-1', driver: 'claude' })
    put(store, 'sessions', `${chatId}::smith::grok`, { sessionId: 'grok-1', driver: 'grok' })
    const side = await store.createChat({ kind: 'side', parentChatId: chatId })
    const other = await store.createChat({ kind: 'side', parentChatId: parent.id })
    put(store, 'chats', side.id, { ...read(store, 'chats', side.id), sideModel: 'cursor-composer-2.5', sideEffort: 'max' })
    put(store, 'chats', other.id, { ...read(store, 'chats', other.id), sideModel: 'grok-4.7', sideEffort: 'high' })
    for (const id of [side.id, other.id]) put(store, 'sideSessions', id, { sessionId: `side-${id}` })
    put(store, 'providerUsageHistory', 'cursor', { provider: 'cursor', status: 'ok', fetchedAt: 1, windows: [] })
    put(store, 'providerUsageHistory', 'grok', { provider: 'grok', status: 'ok', fetchedAt: 1, windows: [] })

    const after = migrate(store, filename)
    expect(keys(after, 'sessions')).toEqual([`${chatId}::sage::claude`, `${chatId}::smith::grok`])
    expect(keys(after, 'sideSessions')).toEqual([other.id])
    expect(read(after, 'chats', side.id)).toMatchObject({ sideModel: 'grok-4.7', sideEffort: 'xhigh' })
    expect(read(after, 'chats', other.id)).toMatchObject({ sideModel: 'grok-4.7', sideEffort: 'high' })
    expect(keys(after, 'providerUsageHistory')).toEqual(['grok'])
  })

  it('keeps the model of work that already ran, and moves only what can still start', async () => {
    const { store, filename } = fresh()
    const { chatId, projectId } = await seededChat(store)
    const child = { agentId: 'sage', depth: 1, toolCallId: 'call', turnId: 'turn', driver: 'cursor', model: 'cursor-claude-opus-5-5', effort: 'max', state: 'done', startedAt: 1, endedAt: 2 }
    put(store, 'chats', chatId, { ...read(store, 'chats', chatId), subagent: child })
    const handoff = (extra: object) => ({
      id: 'x', sourceChatId: chatId, sourceTurnId: 'turn', assignmentKey: 'cursor-gemini-4-neon', task: 'Compare Cursor with cursor-grok-4.7.',
      workChatId: null, projectId, projectName: 'P', title: 'Cursor', leadAgentId: 'sage', leadAgentName: 'Sage', supportingAgentIds: [],
      supportingAgentNames: [], state: 'active', result: null, resultAt: null, version: 0, createdAt: 1, acceptedAt: null, ...extra,
    })
    const proposed = { proposedRuntime: { runtime: opus, reason: 'Cursor is cheap' } }
    put(store, 'workHandoffs', 'open', handoff(proposed))
    put(store, 'workHandoffs', 'started', handoff({ ...proposed, acceptedAt: 5, workChatId: chatId }))
    put(store, 'workHandoffs', 'rejected', handoff({ ...proposed, state: 'settled' }))
    put(store, 'workHandoffs', 'forwarded', handoff({ acceptedAt: 5, forwardedAt: 6, forwardAccept: { mode: 'single', runtime: opus } }))
    put(store, 'workHandoffs', 'plain', handoff({}))
    const plain = raw(store, 'workHandoffs', 'plain')

    const after = migrate(store, filename)
    const moved = { driver: 'grok', model: 'grok-4.7', effort: 'xhigh' }
    expect(read(after, 'chats', chatId).subagent).toEqual({ ...child, driver: 'grok' })
    expect(read(after, 'workHandoffs', 'open').proposedRuntime).toEqual({ runtime: moved, reason: 'Cursor is cheap' })
    for (const id of ['started', 'rejected'])
      expect(read(after, 'workHandoffs', id).proposedRuntime.runtime).toEqual({ ...opus, driver: 'grok' })
    expect(read(after, 'workHandoffs', 'forwarded').forwardAccept).toEqual({ mode: 'single', runtime: moved })
    expect(raw(after, 'workHandoffs', 'plain')).toBe(plain)
    for (const id of ['open', 'started', 'rejected', 'forwarded']) {
      const row = WorkHandoffSchema.parse(read(after, 'workHandoffs', id))
      expect(row).toMatchObject({ assignmentKey: 'cursor-gemini-4-neon', task: 'Compare Cursor with cursor-grok-4.7.', title: 'Cursor' })
    }
    expect(ChatSchema.shape.subagent.safeParse(read(after, 'chats', chatId).subagent).error).toBeUndefined()
  })

  it('moves the provider of past turns and nothing else in the transcript', async () => {
    const { store, filename } = fresh()
    const { chatId } = await seededChat(store)
    const runtime = { driver: 'cursor', model: 'cursor-grok-4.7' }
    const before = [
      { type: 'user_message', text: 'Is "driver":"cursor" the same as {"driver":"cursor"}? See cursor-grok-4.7.', mentions: [] },
      { type: 'user_message', text: 'Cursor is done', mentions: [], wakeItems: [
        { toolCallId: 'a', title: 'Cursor', state: 'done', driver: 'cursor', model: 'cursor-grok-4.7' }, { toolCallId: 'b', title: 'other', state: 'done', driver: 'codex' },
      ] },
      { type: 'tool_use', agentId: 'sage', turnId: 't1', toolCallId: 'c', tool: 'spawn_subagent', detail: 'cursor-notes.png',
        subagent: { title: 'Look at Cursor', driver: 'cursor', model: 'cursor-claude-opus-5-5', effort: 'max' } },
      { type: 'system_note', kind: 'info', text: 'Cursor stopped', runtime },
      { type: 'agent_message', agentId: 'sage', turnId: 't1', text: 'cursor-claude-opus-5-5 answered from Cursor.' },
      { type: 'turn_result', agentId: 'sage', turnId: 't1', usage, sessionId: 's', driver: 'cursor', reportedModel: 'cursor-claude-opus-5-5' },
      { type: 'turn_result', agentId: 'sage', turnId: 't2', usage, sessionId: 's', reportedModel: 'Composer 2.5' },
      { type: 'turn_result', agentId: 'sage', turnId: 't3', usage, sessionId: 's', driver: 'claude', reportedModel: 'claude-opus-5-5' },
    ].map((event, index) => putEvent(store, chatId, index + 1, event))
    const run = { chatId, turnId: 't1', agentId: 'sage', ts: 6, inputTokens: 1, outputTokens: 1, costUsd: null, driver: 'cursor', reportedModel: 'cursor-claude-opus-5-5' }
    put(store, 'usageRuns', 'one', run)
    put(store, 'usageRuns', 'two', { ...run, driver: undefined })
    const unstamped = raw(store, 'usageRuns', 'two')

    const after = migrate(store, filename)
    const stored = payloads(after, chatId)
    // Only the provider fields moved: putting them back gives the very same bytes.
    expect(stored.map((payload) => payload.replace('"driver":"grok"', '"driver":"cursor"'))).toEqual(before)
    expect(stored.map((payload, index) => payload !== before[index])).toEqual([false, true, true, true, false, true, false, false])
    for (const payload of stored) expect(ThreadEventSchema.safeParse(JSON.parse(payload)).error).toBeUndefined()
    expect(read(after, 'usageRuns', 'one')).toEqual({ ...run, driver: 'grok' })
    expect(raw(after, 'usageRuns', 'two')).toBe(unstamped)
  })

  it('never lets a subagent run a model the user had not allowed', async () => {
    const { store, filename } = fresh()
    put(store, 'settings', 'house', {
      disabledModels: ['cursor-grok-4.6', 'gpt-6-luna', 'cursor-claude-opus-5-5'], keepAwake: 'off',
      noteAiModel: 'cursor-grok-4.6', noteAiEffort: 'max', mailDraftModel: 'cursor-composer-2.5', mailDraftEffort: null,
    })
    put(store, 'subagentPolicy', 'current', {
      models: ['claude-opus-5-5', 'cursor-grok-4.7', 'grok-4.7', 'cursor-grok-4.6', 'cursor-claude-fable-5-2'],
      efforts: ['low', 'high'], maxConcurrent: 2, allowNested: false,
      personas: {
        sage: { models: ['cursor-claude-opus-5-5'], efforts: ['high'] }, smith: { models: ['cursor-grok-4.7', 'claude-opus-5-5'] },
        wren: { models: [] }, argus: { efforts: ['low'] },
      },
      reviewers: [{ family: 'muse', effort: 'high' }, { model: 'cursor-grok-4.7', effort: 'max' }, { model: 'grok-4.7', effort: 'low' }, { family: 'sol', effort: 'medium' }],
    })

    const after = migrate(store, filename)
    const settings = read(after, 'settings', 'house')
    expect(settings).toEqual({
      disabledModels: ['gpt-6-luna'], keepAwake: 'off', noteAiModel: 'grok-4.6', noteAiEffort: 'xhigh', mailDraftModel: 'grok-4.7', mailDraftEffort: null,
    })
    expect(HouseSettingsSchema.safeParse(settings).success).toBe(true)
    const policy = SubagentPolicySchema.parse(read(after, 'subagentPolicy', 'current'))
    // Grok 4.6 was off in Settings when it ran on Cursor, so the list does not gain it.
    expect(policy.models).toEqual(['claude-opus-5-5', 'grok-4.7'])
    expect(policy.personas).toEqual({
      sage: { models: [], efforts: ['high'] }, smith: { models: ['grok-4.7', 'claude-opus-5-5'] }, wren: { models: [] }, argus: { efforts: ['low'] },
    })
    expect(policy.reviewers).toEqual([{ model: 'grok-4.7', effort: 'xhigh' }, { model: 'gpt-6.2-sol', effort: 'medium' }])
    // An emptied list allows nothing; it does not fall back to the house list.
    for (const { value } of Object.values(MODELS).flat()) expect(checkSubagentChoice(policy, 'sage', value, 'high').ok).toBe(false)
    expect(checkSubagentChoice(policy, 'argus', 'grok-4.7', 'low').ok).toBe(true)
  })

  it('changes nothing on a second run, and nothing at all in a house without Cursor', async () => {
    const { store, filename } = fresh()
    const { chatId } = await seededChat(store)
    const clean = dump(store)
    const untouched = migrate(store, filename)
    expect(dump(untouched)).toBe(clean)

    put(untouched, 'pins', `${chatId}::sage`, opus)
    put(untouched, 'sessions', `${chatId}::sage::cursor`, { sessionId: 'c', driver: 'cursor' })
    put(untouched, 'settings', 'house', { disabledModels: ['cursor-grok-4.6'] })
    putEvent(untouched, chatId, 1, { type: 'turn_result', agentId: 'sage', turnId: 't1', usage, sessionId: 's', driver: 'cursor' })
    const once = migrate(untouched, filename)
    const first = dump(once)
    expect(first).not.toContain('"cursor"')
    const twice = migrate(once, filename)
    expect(dump(twice)).toBe(first)
    expect(twice.db.prepare('PRAGMA user_version').get()?.user_version).toBe(SQLITE_SCHEMA_VERSION)
  })

  describe('the next turn of a chat that ran on Cursor', () => {
    const orchestrate = (store: Stored, seen: TurnInput[]) => new Orchestrator({
      agents: () => [sage, smith], store, mcpServers: () => [], skills: () => [], ensureScratchDir: scratchFor, emit: () => undefined,
      resolveDriver: () => scripted((input, attempt) => [
        { type: 'delta', messageId: `message-${attempt}`, text: `Answer ${attempt} on ${input.agent.driver}.` },
        { type: 'result', text: `Answer ${attempt} on ${input.agent.driver}.`, sessionId: input.sessionId ?? `${input.agent.driver}-session-${attempt}` },
      ], seen),
    })
    const told = (input: TurnInput | undefined) =>
      input?.catchUp.flatMap((event) => event.type === 'user_message' || event.type === 'agent_message' ? [event.text] : [])
    /** What `from` did becomes what Cursor did, the way the old Manor stored it. */
    const asCursor = (store: Stored, from: string) => {
      store.db.prepare(`UPDATE events SET payload = replace(payload, ?, '"driver":"cursor"')`).run(`"driver":"${from}"`)
      store.db.prepare(`UPDATE records SET value = replace(value, ?, '"driver":"cursor"'), key = replace(key, ?, '::cursor')
        WHERE collection IN ('sessions', 'pins', 'usageRuns')`).run(`"driver":"${from}"`, `::${from}`)
    }

    it('starts fresh on Grok with the whole conversation', async () => {
      const { store, filename } = fresh()
      const { chatId } = await seededChat(store)
      const seen: TurnInput[] = []
      const before = orchestrate(store, seen)
      await before.setOverride(chatId, 'sage', { driver: 'codex' })
      await before.submitUserMessage(chatId, '@Sage read the brief')
      await before.submitUserMessage(chatId, '@Sage and the second page')
      asCursor(store, 'codex')
      expect(keys(store, 'sessions')).toEqual([`${chatId}::sage::cursor`])

      const after = migrate(store, filename)
      const next = orchestrate(after, seen)
      await next.submitUserMessage(chatId, '@Sage go on')
      expect(seen[2]).toMatchObject({ agent: { driver: 'grok' }, isFullCatchUp: true })
      expect(seen[2]?.sessionId).toBeUndefined()
      expect(told(seen[2])).toEqual([
        '@Sage read the brief', 'Answer 1 on codex.', '@Sage and the second page', 'Answer 2 on codex.', '@Sage go on',
      ])
      // From there it resumes like any other chat.
      await next.submitUserMessage(chatId, '@Sage and on')
      expect(seen[3]).toMatchObject({ sessionId: 'grok-session-3', isFullCatchUp: false })
      expect(told(seen[3])).toEqual(['@Sage and on'])
    })

    it('does not resume a Grok session that never saw the Cursor turns after it', async () => {
      const { store, filename } = fresh()
      const { chatId } = await seededChat(store)
      const seen: TurnInput[] = []
      const before = orchestrate(store, seen)
      for (const [driver, text] of [['grok', 'on Grok'], ['codex', 'on Cursor']] as const) {
        await before.setOverride(chatId, 'sage', { driver })
        await before.submitUserMessage(chatId, `@Sage ${text}`)
      }
      asCursor(store, 'codex')

      const after = migrate(store, filename)
      expect(keys(after, 'sessions')).toEqual([])
      await orchestrate(after, seen).submitUserMessage(chatId, '@Sage go on')
      expect(told(seen[2])).toEqual(['@Sage on Grok', 'Answer 1 on grok.', '@Sage on Cursor', 'Answer 2 on codex.', '@Sage go on'])
    })

    it('keeps a Grok session that already caught up on them', async () => {
      const { store, filename } = fresh()
      const { chatId } = await seededChat(store)
      const seen: TurnInput[] = []
      const before = orchestrate(store, seen)
      for (const driver of ['codex', 'grok'] as const) {
        await before.setOverride(chatId, 'sage', { driver })
        await before.submitUserMessage(chatId, `@Sage on ${driver}`)
      }
      asCursor(store, 'codex')

      const after = migrate(store, filename)
      expect(keys(after, 'sessions')).toEqual([`${chatId}::sage::grok`])
      await orchestrate(after, seen).submitUserMessage(chatId, '@Sage go on')
      expect(seen[2]).toMatchObject({ sessionId: 'grok-session-2', isFullCatchUp: false })
      expect(told(seen[2])).toEqual(['@Sage go on'])
    })
  })
})
