import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ClientMessageSchema, historyPrompt, ServerMessageSchema, type ServerMessage, type ThreadEvent } from '@manor/contracts'
import type { DraftEvent } from '../src/store.js'
import { guestMessage } from '../src/deviceScope.js'
import { SearchModule } from '../src/searchModule.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { createSqliteStore } from '../src/stores/sqliteStore.js'
import { sage } from './helpers.js'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

type UserDraft = Extract<DraftEvent, { type: 'user_message' }>
const say = (text: string, rest: Partial<UserDraft> = {}): UserDraft => ({ type: 'user_message', text, mentions: [], ...rest })
const read = (text: string, rest: Partial<UserDraft> = {}) => historyPrompt({ id: 'evt_1', ts: 1, ...say(text, rest) } as ThreadEvent)

describe('historyPrompt', () => {
  it('reads what the owner typed, without the space around it', () => {
    expect(read('  plan the week\n')).toBe('plan the week')
    expect(read('waiting its turn', { dispatchState: 'pending' })).toBe('waiting its turn')
    expect(read('an addition', { steersTurnId: 't1' })).toBe('an addition')
    // The owner's own message in a shared DM, and one that carried a reaction along.
    expect(read('shared', { sender: { name: 'Owner' } })).toBe('shared')
    expect(read('thanks', { instruction: '[Manor] Owner reacted 👍 to your message.\n\n' })).toBe('thanks')
    expect(read('mail sam@example.com about the $50 [sic]')).toBe('mail sam@example.com about the $50 [sic]')
  })

  it('leaves out every event nobody typed here', () => {
    expect(historyPrompt({ id: 'evt_1', ts: 1, type: 'agent_message', agentId: 'sage', turnId: 't1', text: 'a reply' })).toBeNull()
    expect(historyPrompt({ id: 'evt_1', ts: 1, type: 'system_note', kind: 'info', text: 'a note' })).toBeNull()
    for (const source of ['routine', 'work_handoff', 'agent_relay', 'subagent_task', 'background_wake', 'project_thread'] as const)
      expect(read('do it', { source }), source).toBeNull()
    expect(read('do it', { authorAgentId: 'sage' })).toBeNull()
    expect(read('do it', { forwardedFrom: { threadChatId: 'c1', eventId: 'evt_1' } })).toBeNull()
    expect(read('do it', { confirmRequest: { variant: 'checkout', worktrees: [] } })).toBeNull()
    expect(read('do it', { mergeTrouble: { handoffId: 'h1', kind: 'hook' } })).toBeNull()
    expect(read('do it', guestMessage({ personName: 'Guest Person' }))).toBeNull()
  })

  it("leaves out Manor's own wording, also from before it had its own field", () => {
    expect(read('', { instruction: '[Manor] Interview the user.' })).toBeNull()
    expect(read('[Manor] The user confirmed the goal, and that is their approval to commit. Commit it.')).toBeNull()
    expect(read('[Manor] The merge stopped on a conflict.')).toBeNull()
  })

  it('leaves out a mention, a chip and anything sent beside the words', () => {
    for (const text of ['@Sage plan it', 'ask (@sage)', 'read @Manor/apps/web/main.ts', 'open it in @browser', 'run $review now',
      'like [Image #1]', 'as in [Quote #2]', 'see [Session #3]', 'the key is [redacted]']) expect(read(text), text).toBeNull()
    expect(read('do it', { mentions: ['sage'] })).toBeNull()
    expect(read('do it', { skillIds: ['review'] })).toBeNull()
    expect(read('do it', { files: [{ name: 'a.txt', text: 'a' }] as never })).toBeNull()
    expect(read('do it', { quotes: [{ kind: 'note', path: 'a.md', text: 'a' }] })).toBeNull()
    expect(read('do it', { replyTo: { turnId: 't1', agentId: 'sage', text: 'Shall I?' } })).toBeNull()
  })

  it('keeps one line of at most 500 UTF-16 units', () => {
    expect(read('x'.repeat(500))).toHaveLength(500)
    expect(read('x'.repeat(501))).toBeNull()
    expect(read('😀'.repeat(250))).toHaveLength(500)
    expect(read('😀'.repeat(251))).toBeNull()
    for (const text of ['', '  \n', 'two\nlines', 'two\rlines', 'two\u2028lines']) expect(read(text)).toBeNull()
  })
})

describe('prompt history', () => {
  it('lists distinct prompts from every chat, the newest send first', async () => {
    const store = createMemoryStore({ agents: [sage] })
    const projectId = (await store.listProjects())[0]!.id
    const session = await store.createChat({ kind: 'project', projectId, title: 'Session' })
    const dm = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
    const side = await store.sideChatFor(session.id)
    await store.appendEvent(session.id, say('first'))
    await store.appendEvent(dm.id, say('again'))
    await store.appendEvent(dm.id, { type: 'agent_message', agentId: 'sage', turnId: 't1', text: 'a reply' })
    await store.appendEvent(side.id, say('from the side'))
    await store.appendEvent(session.id, { type: 'tool_use', agentId: 'sage', turnId: 't1', toolCallId: 'c1', tool: 'Bash', command: 'echo' })
    await store.appendEvent(dm.id, say('the morning brief', { source: 'routine', routineName: 'Brief' }))
    await store.appendEvent(dm.id, say('let me in', guestMessage({ personName: 'Guest Person' })))
    await store.appendEvent(session.id, say('again'))
    expect(await store.promptHistory()).toEqual(['again', 'from the side', 'first'])

    await store.deleteChat(dm.id)
    await store.deleteChat(session.id)
    expect(await store.promptHistory()).toEqual([])
  })

  it('keeps older prompts after a thousand newer distinct sends', async () => {
    const store = createMemoryStore({ agents: [sage] })
    const chat = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
    for (let index = 0; index <= 1_000; index += 1) await store.appendEvent(chat.id, say(`prompt ${index}`))
    const replies: ServerMessage[] = []
    await new SearchModule({ store }).promptHistory((message) => replies.push(message))
    expect(replies).toHaveLength(1)
    const [reply] = replies
    if (reply?.type !== 'prompt_history') throw new Error('no history')
    expect(reply.prompts).toHaveLength(1_001)
    expect([reply.prompts[0], reply.prompts.at(-1)]).toEqual(['prompt 1000', 'prompt 0'])
    expect(ServerMessageSchema.parse(reply)).toEqual(reply)
    expect(ClientMessageSchema.parse({ type: 'load_prompt_history' })).toEqual({ type: 'load_prompt_history' })
  })

  it('reads the same prompts after a restart, from the stored messages alone', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'manor-prompts-'))
    directories.push(directory)
    const filename = path.join(directory, 'manor.db')
    const store = createSqliteStore({ filename, seed: true, agents: [sage] })
    const chat = (await store.listChats())[0]!
    await store.appendEvent(chat.id, say('remember this'))
    await store.appendEvent(chat.id, say('and this'))
    expect(await store.promptHistory()).toEqual(['and this', 'remember this'])
    store.close()
    const reopened = createSqliteStore({ filename })
    try {
      expect(await reopened.promptHistory()).toEqual(['and this', 'remember this'])
    } finally {
      reopened.close()
    }
  })
})
