import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ChatSchema, HouseSettingsSchema, ThreadEventSchema } from '@manor/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { snapshotBeforeMigration } from '../src/backupSqlite.js'
import { botEvent } from '../src/stores/botNames.js'
import { createStore } from '../src/stores/index.js'
import { openSqlite, SQLITE_SCHEMA_VERSION } from '../src/stores/sqliteDatabase.js'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** A database the released 0.5.0 wrote, on disk and not opened by this version yet. */
function released(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'manor-0.5.0-'))
  directories.push(directory)
  const filename = path.join(directory, 'manor.db')
  const db = new DatabaseSync(filename)
  db.exec(readFileSync(path.resolve(import.meta.dirname, 'fixtures/manor-0.5.0.sql'), 'utf8'))
  db.close()
  return filename
}
const copies = (filename: string) => {
  const dir = path.join(path.dirname(filename), 'pre-migration')
  return existsSync(dir) ? readdirSync(dir).filter((name) => !/-(?:wal|shm)$/.test(name)) : []
}
function read<T>(filename: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(filename, { readOnly: true })
  try {
    return run(db)
  } finally {
    db.close()
  }
}
const version = (filename: string) => read(filename, (db) => Number(db.prepare('PRAGMA user_version').get()?.user_version))
/** Every row, so two states of one database compare in full. */
const dump = (filename: string) => read(filename, (db) => ['events', 'records', 'paired_devices', 'canvas_design_revisions']
  .map((table) => db.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row }))))

/** Keys and Manor's own values that still say agent, by path. Text, details and the providers' names are not Manor's. */
function oldNames(value: unknown, at: string): string[] {
  if (Array.isArray(value)) return value.flatMap((held, index) => oldNames(held, `${at}[${index}]`))
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, held]) => [
    ...(/agent/i.test(key) && key !== 'agentType' ? [`${at}.${key}`] : []),
    ...(['type', 'source'].includes(key) && /agent/.test(String(held)) ? [`${at}.${key}=${String(held)}`] : []),
    ...oldNames(held, `${at}.${key}`),
  ])
}

describe('the update of stored data from agents to bots', () => {
  it('opens a database of Manor 0.5.0 with every name renamed and every text as it was', async () => {
    const filename = released()
    const [oldEvents, oldRecords] = dump(filename)
    const store = createStore({ kind: 'sqlite', filename })
    try {
      const db = store.db!
      expect((await store.loadRoster()).map((bot) => bot.name)).toEqual(['Sage', 'Smith', 'Wren'])
      expect((await store.loadRoster())[0]).toMatchObject({ character: 'Plan the week. A good agent asks first.', allowedTools: expect.arrayContaining(['Agent']), skillIds: ['writing-for-agents'] })

      const events = db.prepare('SELECT seq, chat_id, event_id, payload FROM events ORDER BY seq').all()
      expect(events.map(({ seq, chat_id, event_id }) => ({ seq, chat_id, event_id })))
        .toEqual(oldEvents!.map(({ seq, chat_id, event_id }) => ({ seq, chat_id, event_id })))
      for (const [index, row] of events.entries()) {
        const event = JSON.parse(String(row.payload))
        expect(ThreadEventSchema.safeParse(event).error, String(row.payload)).toBeUndefined()
        expect(oldNames(event, 'event')).toEqual([])
        const before = JSON.parse(String(oldEvents![index]!.payload))
        for (const field of ['text', 'detail', 'output', 'subject', 'preview', 'id', 'ts', 'agentType']) expect(event[field]).toEqual(before[field])
      }
      const types = events.map((row) => JSON.parse(String(row.payload)).type)
      expect(types.filter((type) => type === 'bot_message')).toHaveLength(2)
      expect(types.filter((type) => type === 'bot_relay')).toHaveLength(1)
      const tools = events.map((row) => JSON.parse(String(row.payload)).tool).filter(Boolean)
      expect(tools).toEqual(['mcp__manor__message_bot', 'mcp__manor__message_bot', 'Agent'])

      const records = db.prepare('SELECT collection, key, value FROM records ORDER BY ordinal').all()
      expect(records.map((row) => row.key)).toEqual(oldRecords!.map((row) => row.key))
      expect(records.some((row) => row.collection === 'agents')).toBe(false)
      expect(records.flatMap((row) => oldNames(JSON.parse(String(row.value)), String(row.collection)))).toEqual([])

      const chats = await store.listChats()
      for (const chat of chats) expect(ChatSchema.safeParse(chat).error).toBeUndefined()
      const dm = chats.find((chat) => chat.kind === 'dm' && chat.memberIds[0] === 'sage')!
      expect((await store.listRoutines()).map((routine) => [routine.name, routine.botId, routine.prompt])).toEqual([['Morning plan', 'sage', 'Plan my day with the agent']])
      expect(await store.loadChatOverrides(dm.id)).toMatchObject({ sage: { model: 'claude-opus-5-5' } })
      expect((await store.getSessions(dm.id, 'sage')).map((session) => session.sessionId)).toEqual(['cli-session-1'])
      expect((await store.listUsageContinuations()).map((one) => one.botId)).toEqual(['sage'])
      expect((await store.usageRuns()).map((run) => run.botId)).toEqual(['sage'])
      expect((await store.listWorkHandoffs())[0]).toMatchObject({ title: 'Paint the shed', authorBotId: 'sage', leadBotId: 'sage', leadBotName: 'Sage', firstExecutor: { botId: 'wren', botName: 'Wren' } })
      const settings = await store.getHouseSettings()
      expect(HouseSettingsSchema.safeParse(settings).error).toBeUndefined()
      expect(settings.mailWatch.reportBotId).toBe('sage')

      expect(db.prepare('SELECT id, bot_id, person_name FROM paired_devices ORDER BY id').all().map((row) => ({ ...row })))
        .toEqual([{ id: 'phone', bot_id: 'sage', person_name: 'Kim' }, { id: 'tablet', bot_id: null, person_name: null }])
      expect(await store.loadCanvasDesign('d1')).toMatchObject({ title: 'Agent card' })
      expect(db.prepare('SELECT bot_id FROM canvas_design_revisions').get()?.bot_id).toBe('sage')

      const find = (query: string) => store.searchMessages(query, { chatIds: chats.map((chat) => chat.id), perChat: 5, limit: 20 })
      expect((await find('zinnias')).map((hit) => hit.botId)).toEqual(['sage'])
      expect(await find('bulbs')).toHaveLength(1)
      // The index follows a message that is said and changed after the update too.
      const said = await store.appendEvent(dm.id, { type: 'bot_message', turnId: 't9', botId: 'sage', text: 'Dahlias then.' })
      expect(await find('dahlias')).toHaveLength(1)
      await store.replaceEvent(dm.id, { ...said, text: 'Lupins then.' } as typeof said)
      expect([await find('dahlias'), await find('lupins')].map((hits) => hits.length)).toEqual([0, 1])
      expect(db.prepare("INSERT INTO message_search(message_search) VALUES ('integrity-check')").run()).toBeDefined()
    } finally {
      store.close?.()
    }
  })

  it('keeps a copy that the old version still opens, and leaves the data alone on the next start', () => {
    const filename = released()
    const before = dump(filename)
    openSqlite(filename).close()
    expect(copies(filename)).toEqual([expect.stringMatching(/^manor-v28-.*\.db$/)])
    const copy = path.join(path.dirname(filename), 'pre-migration', copies(filename)[0]!)
    expect(version(copy)).toBe(28)
    expect(dump(copy)).toEqual(before)

    const after = dump(filename)
    openSqlite(filename).close()
    expect(copies(filename)).toHaveLength(1)
    expect(dump(filename)).toEqual(after)
  })

  it('gives a new install the new names and no copy', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'manor-new-'))
    directories.push(directory)
    const filename = path.join(directory, 'manor.db')
    const db = openSqlite(filename)
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE sql LIKE '%agent%'").all()).toEqual([])
    db.close()
    expect(version(filename)).toBe(SQLITE_SCHEMA_VERSION)
    expect(copies(filename)).toEqual([])
  })

  it.each([1, 9, 18, 25])('starts over cleanly after it was killed at the %ith row', (row) => {
    const filename = released()
    const before = dump(filename)
    // The migration parses each row it may rename, so the count of parses is a place inside its transaction.
    const script = `
      const { openSqlite } = await import(${JSON.stringify(path.resolve(import.meta.dirname, '../src/stores/sqliteDatabase.ts'))})
      const { DatabaseSync } = await import('node:sqlite')
      const parse = JSON.parse
      const db = new DatabaseSync(${JSON.stringify(filename)})
      const left = () => db.prepare('PRAGMA user_version').get().user_version
      let seen = 0
      JSON.parse = (...input) => {
        if (left() === 30 && ++seen === ${row}) process.kill(process.pid, 'SIGKILL')
        return parse(...input)
      }
      openSqlite(${JSON.stringify(filename)})`
    const run = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: path.resolve(import.meta.dirname, '..'), encoding: 'utf8' })
    expect(run.signal, run.stderr).toBe('SIGKILL')
    expect(version(filename)).toBe(30)
    expect(dump(filename)[0]).toEqual(before[0])
    expect(read(filename, (db) => db.prepare("SELECT count(*) AS n FROM records WHERE collection = 'agents'").get()?.n)).toBe(3)

    openSqlite(filename).close()
    expect(version(filename)).toBe(SQLITE_SCHEMA_VERSION)
    const clean = released()
    openSqlite(clean).close()
    expect(dump(filename)).toEqual(dump(clean))
  })

  it('changes nothing when the disk is too full for the copy, and says how much it needs', () => {
    const filename = released()
    const before = dump(filename)
    const db = new DatabaseSync(filename)
    expect(() => snapshotBeforeMigration(db, filename, 28, Date.now(), { freeBytes: () => 50 * 1024 ** 2 }))
      .toThrow('the update needs 0.1 GB of free disk space and 0.0 GB is free. Free up space and start Manor again.')
    db.close()
    expect(copies(filename)).toEqual([])
    expect(dump(filename)).toEqual(before)
  })

  it('clears the half copy of a cut-off start before it looks at the free space', () => {
    const filename = released()
    const dir = path.join(path.dirname(filename), 'pre-migration')
    mkdirSync(dir)
    const half = path.join(dir, 'manor-v28-2026-12-26T000000Z.db.partial')
    writeFileSync(half, 'half')
    const db = new DatabaseSync(filename)
    snapshotBeforeMigration(db, filename, 28, Date.now(), { freeBytes: () => existsSync(half) ? 0 : Infinity })
    db.close()
    expect(existsSync(half)).toBe(false)
    expect(copies(filename)).toHaveLength(1)
  })

  it('refuses a copy that fails SQLite’s own check, before the update touches the data', () => {
    const filename = released()
    const db = new DatabaseSync(filename)
    expect(() => snapshotBeforeMigration(db, filename, 28, Date.now(), { cloneFile: (_from, to) => {
      const broken = new DatabaseSync(to)
      broken.exec("CREATE TABLE t(a TEXT NOT NULL); PRAGMA writable_schema = ON; INSERT INTO t VALUES ('x'); UPDATE sqlite_schema SET rootpage = 99 WHERE name = 't'")
      broken.close()
    } })).toThrow()
    db.close()
    expect(copies(filename)).toEqual([])
    expect(version(filename)).toBe(28)
  })
})

describe('one stored event', () => {
  it('is the same object when it holds none of the names', () => {
    const event = { id: 'e', ts: 1, type: 'user_message', text: 'agentId agent_message message_agent', mentions: [] }
    expect(botEvent(event)).toBe(event)
  })

  it('renames only Manor’s own places, keeps their order, and a second pass changes nothing', () => {
    const event = { id: 'e', type: 'tool_use', agentId: 'agentId', tool: 'manor.message_agent', agentType: 'agent_message', detail: '{"agentId":1}', input: { agentId: 'x' } }
    const renamed = botEvent(event)
    expect(JSON.stringify(renamed)).toBe('{"id":"e","type":"tool_use","botId":"agentId","tool":"manor.message_bot","agentType":"agent_message","detail":"{\\"agentId\\":1}","input":{"agentId":"x"}}')
    expect(botEvent(renamed)).toBe(renamed)
    expect(botEvent({ type: 'tool_use', tool: 'other.message_agent' })).toEqual({ type: 'tool_use', tool: 'other.message_agent' })
  })
})
