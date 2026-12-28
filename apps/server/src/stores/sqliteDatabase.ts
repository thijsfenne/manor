import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import type { DatabaseSync as SqliteDatabase, StatementSync } from 'node:sqlite'
import { isCursorModel, moveCursorRuntime, movedCursorEffort, movedCursorModel, normalizeReviewers, saidByUser, splitUserMessage, turnEnding, type ThreadEvent } from '@manor/contracts'
import { foldUsageEvent, usageRunKey, type UsageRun } from '../usageReport.js'
import { snapshotBeforeMigration } from '../backupSqlite.js'
import { senderFromInstruction } from '../deviceScope.js'
import { botEvent, nameBots } from './botNames.js'
import { nameTracks } from './trackNames.js'
import { previewLine } from './previewLine.js'

// Vite 5's builtin list predates node:sqlite; Node owns loading this native module.
import { serverFile } from '../serverRoot.js'
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

interface Migration {
  /** In `sqlite/migrations/`; the file ends by setting `user_version` to its own number. */
  file: string
  /** Runs in the migration's transaction before the file; throwing leaves the database untouched. */
  before?: (db: SqliteDatabase) => void
  /** Runs in the same transaction after the file, for rewrites SQL alone cannot express. */
  after?: (db: SqliteDatabase) => void
}

/** One entry per schema version, in order. A new migration is a new file and a new line here. */
const MIGRATIONS: readonly Migration[] = [
  { file: '001_initial.sql' },
  { file: '002_work_proposals.sql' },
  { file: '003_chat_mode.sql' },
  { file: '004_project_memory_scope.sql' },
  { file: '005_event_lookup.sql' },
  { file: '006_documents.sql' },
  { file: '007_persona_placement.sql', before: refusePlacedPersonasInGroups },
  { file: '008_provider_sessions.sql' },
  { file: '009_usage_runs.sql', after: refoldUsageRuns },
  { file: '010_message_search.sql' },
  { file: '011_wren_character.sql' },
  { file: '012_model_only_text.sql', after: (db) => { moveManorWording(db); repairManorPreviews(db) } },
  { file: '013_shared_chat_agents.sql' },
  { file: '014_home_room.sql' },
  { file: '015_relink_hidden_threads.sql' },
  { file: '016_paired_devices.sql' },
  { file: '017_single_browser_sessions.sql' },
  { file: '018_preview_speaker.sql', after: recordPreviewSpeakers },
  { file: '019_endless_rooms_unsettled.sql' },
  { file: '020_canvas_frames.sql' },
  { file: '021_canvas_frames_without_chat.sql' },
  { file: '022_canvas_designs.sql' },
  { file: '023_trigger_events.sql' },
  { file: '024_device_scope.sql', before: addDeviceScope },
  { file: '025_message_sender.sql', after: nameGuestMessages },
  { file: '026_grok_build.sql', after: moveCursorToGrok },
  { file: '027_shared_dm.sql' },
  { file: '028_work_handoffs_index.sql' },
  { file: '029_turn_ending.sql', after: recordTurnEndings },
  { file: '030_replaced_evidence.sql' },
  { file: '031_bots.sql', before: nameBots },
  { file: '032_tracks.sql', before: nameTracks },
]

/** The `user_version` the last migration sets. */
export const SQLITE_SCHEMA_VERSION = MIGRATIONS.length

/**
 * Makes this process the one server on `filename` until it exits. A second server
 * would otherwise open the store and run its startup sweep, closing the first one's
 * live turns as hanging, before it fails on the taken port. The claim is an exclusive
 * transaction on the empty `<real path>.owner` file, so the OS drops it when the
 * process ends, even on SIGKILL. Keep the returned handle referenced; closing it
 * gives the claim up. Only the server claims: register scripts and backups still
 * open the database beside it.
 */
export function claimDatabaseOwner(filename: string): SqliteDatabase {
  mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 })
  // Named after the real file, so a symlinked or relative path to it meets the same
  // claim. The file is made first: a symlink's target that does not exist yet resolves
  // to the symlink, and the next start would claim under the target's name.
  closeSync(openSync(filename, 'a', 0o600))
  const owner = new DatabaseSync(`${realpathSync(filename)}.owner`)
  try {
    owner.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
  } catch (error) {
    owner.close()
    if ((error as { errcode?: unknown }).errcode === 5)
      throw new Error(`Another Manor server already uses ${filename}. Stop that one first; this start changed nothing.`)
    throw error
  }
  return owner
}

export interface OpenSqliteOptions {
  migrate?: boolean
  /** Called once before an existing database is updated, which can take minutes on a large one. */
  onUpdate?: () => void
}

/** All private state stays beside the database, including WAL and shared-memory files. */
/**
 * `migrate: false` is for a helper that opens the database beside a running Manor,
 * such as a connector's register script. It refuses a database that still needs a
 * migration instead of applying one: the running app is on the older code, and a
 * database changed under it is one it can no longer read.
 */
export function openSqlite(filename: string, options: OpenSqliteOptions = {}): SqliteDatabase {
  if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(filename)
  if (filename !== ':memory:') chmodSync(filename, 0o600)
  const startVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  if (startVersion > SQLITE_SCHEMA_VERSION) {
    db.close()
    throw new Error('This SQLite database requires a newer Manor version')
  }
  if (options.migrate === false && startVersion > 0 && startVersion < SQLITE_SCHEMA_VERSION) {
    db.close()
    throw new Error('This database is from an older Manor. Start Manor once so it can update the database, then run this again.')
  }
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA cache_size = -4096;')
  // A fresh database has nothing to lose; an existing one about to change gets a copy
  // first. Failing to copy stops the start, before any migration has touched the file.
  if (filename !== ':memory:' && startVersion > 0 && startVersion < SQLITE_SCHEMA_VERSION) {
    options.onUpdate?.()
    try {
      snapshotBeforeMigration(db, filename, startVersion)
    } catch (error) {
      db.close()
      throw new Error(`Could not copy the database before migrating it, so nothing was changed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  for (const [index, migration] of MIGRATIONS.entries()) {
    if (Number(db.prepare('PRAGMA user_version').get()?.user_version) > index) continue
    transaction(db, () => {
      migration.before?.(db)
      db.exec(readFileSync(serverFile('sqlite', 'migrations', migration.file), 'utf8'))
      migration.after?.(db)
    })
  }
  return db
}

/** The two columns that limit a paired device to one bot, added only where missing. */
function addDeviceScope(db: SqliteDatabase): void {
  const columns = new Set(db.prepare('PRAGMA table_info(paired_devices)').all().map((row) => String(row.name)))
  for (const column of ['agent_id', 'person_name'])
    if (!columns.has(column)) db.exec(`ALTER TABLE paired_devices ADD COLUMN ${column} TEXT`)
}

/** Names who sent each message a limited phone wrote before messages carried a `sender`. */
function nameGuestMessages(db: SqliteDatabase): void {
  const rows = db.prepare(`SELECT seq, payload FROM events
    WHERE json_extract(payload, '$.type') = 'user_message' AND json_extract(payload, '$.sender') IS NULL
      AND json_extract(payload, '$.instruction') LIKE '%paired to this chat only%'`).all()
  const save = db.prepare('UPDATE events SET payload = ? WHERE seq = ?')
  for (const row of rows) {
    const event = JSON.parse(String(row.payload)) as Extract<ThreadEvent, { type: 'user_message' }>
    const sender = senderFromInstruction(event.instruction ?? '')
    if (sender !== undefined) save.run(JSON.stringify({ ...event, sender }), Number(row.seq))
  }
}

type Json = Record<string, any>

/** A stored event as today's code reads it, for a migration from before `031_bots.sql` that calls that code. */
const eventOf = (payload: unknown): ThreadEvent => botEvent(JSON.parse(String(payload)) as Json) as ThreadEvent

/** Rewrites the records of one collection that name Cursor. `move` answers the same object to leave a row as it is. */
function moveRecords(db: SqliteDatabase, collection: string, move: (value: Json) => Json): void {
  const rows = db.prepare(`SELECT key, value FROM records WHERE collection = ? AND instr(value, 'cursor') > 0`).all(collection)
  const save = db.prepare('UPDATE records SET value = ? WHERE collection = ? AND key = ?')
  for (const row of rows) {
    const value = JSON.parse(String(row.value)) as Json
    const moved = move(value)
    if (moved !== value) save.run(JSON.stringify(moved), collection, String(row.key))
  }
}

/** Names the provider of something that already ran. Its model and effort stay what they were. */
const ranOnGrok = <T extends Json | undefined>(ran: T): T => ran?.driver === 'cursor' ? { ...ran, driver: 'grok' } : ran

/** One model and effort pair under its own field names, for the settings that keep one. */
function moveChoice(value: Json, model: string, effort: string): Json {
  if (!isCursorModel(value[model])) return value
  const moved = movedCursorModel(value[model])
  return { ...value, [model]: moved, ...(typeof value[effort] === 'string' ? { [effort]: movedCursorEffort(moved, value[effort]) } : {}) }
}

/**
 * Cursor became Grok Build, and Manor runs both as `grok`. What can still run moves to a
 * Grok model; what records a finished run keeps its model and changes provider only. A
 * row that does not name Cursor is never written, so a second run changes nothing.
 */
function moveCursorToGrok(db: SqliteDatabase): void {
  moveRecords(db, 'agents', moveCursorRuntime)
  moveRecords(db, 'routines', moveCursorRuntime)
  moveRecords(db, 'pins', (pin) => {
    const moved = moveCursorRuntime(pin)
    // A model alone named its provider by its id, which a Grok model under another provider's bot does not.
    return isCursorModel(pin.model) ? { ...moved, driver: 'grok' } : moved
  })
  moveRecords(db, 'chats', (chat) => {
    const moved = moveChoice(chat, 'sideModel', 'sideEffort')
    return moved.subagent?.driver === 'cursor' ? { ...moved, subagent: ranOnGrok(moved.subagent) } : moved
  })
  moveRecords(db, 'usageRuns', ranOnGrok)
  moveRecords(db, 'workHandoffs', (handoff) => {
    // Accepted or settled, the proposal is only the record of what its Session started on.
    const open = handoff.state === 'active' && (handoff.acceptedAt ?? null) === null
    const proposed = handoff.proposedRuntime?.runtime
    const proposal = proposed === undefined ? proposed : open ? moveCursorRuntime(proposed) : ranOnGrok(proposed)
    const forwarded = handoff.forwardAccept?.runtime
    const forward = forwarded === undefined ? forwarded : moveCursorRuntime(forwarded)
    if (proposal === proposed && forward === forwarded) return handoff
    return {
      ...handoff,
      ...(proposal === proposed ? {} : { proposedRuntime: { ...handoff.proposedRuntime, runtime: proposal } }),
      ...(forward === forwarded ? {} : { forwardAccept: { ...handoff.forwardAccept, runtime: forward } }),
    }
  })

  // The allowed lists first, because they read which Cursor models the user had turned off.
  const house = db.prepare(`SELECT value FROM records WHERE collection = 'settings' AND key = 'house'`).get()
  const off = new Set<string>(house === undefined ? [] : (JSON.parse(String(house.value)) as Json).disabledModels ?? [])
  moveRecords(db, 'subagentPolicy', (policy) => {
    // Never wider than it was: only a Grok model the user allowed on Cursor, and had on, passes to its twin.
    const allowed = (models: string[]): string[] => models.some(isCursorModel)
      ? [...new Set(models.flatMap((model) => !isCursorModel(model) ? [model]
        : model.startsWith('cursor-grok-') && !off.has(model) ? [movedCursorModel(model)] : []))]
      : models
    return {
      ...policy,
      models: allowed(policy.models),
      personas: Object.fromEntries(Object.entries(policy.personas as Json).map(([id, rules]) =>
        [id, rules.models === undefined ? rules : { ...rules, models: allowed(rules.models) }])),
      ...(policy.reviewers === undefined ? {} : {
        reviewers: normalizeReviewers((policy.reviewers as Json[]).map((reviewer) =>
          typeof reviewer.model === 'string' && reviewer.model.startsWith('cursor-grok-') ? moveCursorRuntime(reviewer) : reviewer)),
      }),
    }
  })
  moveRecords(db, 'settings', (settings) => {
    const moved = moveChoice(moveChoice(settings, 'noteAiModel', 'noteAiEffort'), 'mailDraftModel', 'mailDraftEffort')
    return moved.disabledModels?.some(isCursorModel)
      ? { ...moved, disabledModels: moved.disabledModels.filter((model: string) => !isCursorModel(model)) }
      : moved
  })

  // The last turn each bot ran on Cursor in each chat, by its place in the transcript.
  const lastTurn = new Map<string, { chatId: string; agentId: string; seq: number }>()
  const rows = db.prepare(`SELECT seq, chat_id, payload FROM events WHERE instr(payload, '"driver":"cursor"') > 0 ORDER BY seq`).all()
  const save = db.prepare('UPDATE events SET payload = ? WHERE seq = ?')
  for (const row of rows) {
    const event = JSON.parse(String(row.payload)) as Json
    let moved = event
    if (event.type === 'turn_result') {
      moved = ranOnGrok(event)
      if (moved !== event && event.routineOutcome === undefined) {
        const turn = { chatId: String(row.chat_id), agentId: String(event.agentId), seq: Number(row.seq) }
        lastTurn.set(`${turn.chatId}::${turn.agentId}`, turn)
      }
    } else if (event.type === 'tool_use') moved = { ...event, subagent: ranOnGrok(event.subagent) }
    else if (event.type === 'user_message') moved = { ...event, wakeItems: event.wakeItems?.map(ranOnGrok) }
    else if (event.type === 'system_note') moved = { ...event, runtime: ranOnGrok(event.runtime) }
    const payload = JSON.stringify(moved)
    if (payload !== String(row.payload)) save.run(payload, Number(row.seq))
  }

  // A Grok session the chat left for Cursor never saw those later turns. They now read as
  // Grok's own, so the next turn would not be told of them: it starts fresh instead.
  const since = db.prepare(`SELECT 1 FROM events WHERE chat_id = ? AND seq > ? AND json_extract(payload, '$.type') = 'turn_result'
    AND json_extract(payload, '$.agentId') = ? AND json_extract(payload, '$.driver') = 'grok'
    AND json_extract(payload, '$.routineOutcome') IS NULL LIMIT 1`)
  const drop = db.prepare(`DELETE FROM records WHERE collection = 'sessions' AND key = ?`)
  for (const [key, turn] of lastTurn)
    if (since.get(turn.chatId, turn.seq, turn.agentId) === undefined) drop.run(`${key}::grok`)
}

/** Placement cannot be decided for a persona that still sits in a group or owns a routine. */
function refusePlacedPersonasInGroups(db: SqliteDatabase): void {
  const bound = db.prepare(`SELECT 1 FROM records
    WHERE (collection = 'chats' AND json_extract(value, '$.kind') = 'group'
      AND EXISTS (SELECT 1 FROM json_each(records.value, '$.memberIds') WHERE value IN ('wren', 'argus', 'ellis')))
    OR (collection = 'routines' AND json_extract(value, '$.agentId') IN ('wren', 'argus', 'ellis'))
    LIMIT 1`).get()
  if (bound !== undefined) throw new Error('Move Wren, Argus and Ellis out of groups and routines before migrating bot placement. No placement changes were saved.')
}

/**
 * Gives a user message stored before `instruction` existed the shape a new one has: the
 * wording only the model reads moves out of `text`, the model's input stays the same
 * string, and the search index follows through its update trigger. A message with an
 * `instruction` is skipped, so a second run changes nothing.
 */
function moveManorWording(db: SqliteDatabase): void {
  const rows = db.prepare(`SELECT seq, payload FROM events
    WHERE json_extract(payload, '$.type') = 'user_message' AND json_extract(payload, '$.text') LIKE '[Manor]%'
      AND json_extract(payload, '$.instruction') IS NULL`).all()
  const save = db.prepare('UPDATE events SET payload = ? WHERE seq = ?')
  for (const row of rows) {
    const event = JSON.parse(String(row.payload)) as Extract<ThreadEvent, { type: 'user_message' }>
    const { visible, instruction } = splitUserMessage(eventOf(row.payload) as typeof event)
    if (instruction !== '') save.run(JSON.stringify({ ...event, text: visible, instruction }), Number(row.seq))
  }
}

/**
 * A chat whose stored line is Manor's own wording for the model, such as a Single
 * Session that has not answered yet, gets the line its events would make now.
 */
function repairManorPreviews(db: SqliteDatabase): void {
  const rows = db.prepare(`SELECT key, value FROM records
    WHERE collection = 'transcriptMetadata' AND json_extract(value, '$.preview') LIKE '[Manor]%'`).all()
  const events = db.prepare('SELECT payload FROM events WHERE chat_id = ? ORDER BY seq')
  const save = db.prepare("UPDATE records SET value = ? WHERE collection = 'transcriptMetadata' AND key = ?")
  for (const row of rows) {
    const meta = JSON.parse(String(row.value)) as { preview: string | null }
    let preview: string | null = null
    for (const event of events.all(String(row.key))) {
      const line = previewLine(eventOf(event.payload))
      if (line !== undefined) preview = line
    }
    save.run(JSON.stringify({ ...meta, preview }), String(row.key))
  }
}

/**
 * Records who said each stored line, which metadata written before `fromUser` existed
 * lacks. The newest event that sets a line is the one that set it, so the scan walks
 * back from the end and stops there.
 */
function recordPreviewSpeakers(db: SqliteDatabase): void {
  const rows = db.prepare(`SELECT key, value FROM records
    WHERE collection = 'transcriptMetadata' AND json_extract(value, '$.preview') IS NOT NULL`).all()
  const events = db.prepare('SELECT payload FROM events WHERE chat_id = ? ORDER BY seq DESC')
  const save = db.prepare("UPDATE records SET value = ? WHERE collection = 'transcriptMetadata' AND key = ?")
  for (const row of rows) {
    for (const stored of events.iterate(String(row.key))) {
      const event = eventOf(stored.payload)
      if (previewLine(event) === undefined) continue
      const fromUser = saidByUser(event)
      const meta = JSON.parse(String(row.value)) as Record<string, unknown>
      if (fromUser !== undefined) save.run(JSON.stringify({ ...meta, fromUser }), String(row.key))
      break
    }
  }
}

/**
 * Records how each chat's last turn ended, which metadata written before `ended` existed
 * lacks. The newest event that says how a turn ended decides, so the
 * scan walks back from the end and stops there.
 */
function recordTurnEndings(db: SqliteDatabase): void {
  const rows = db.prepare("SELECT key, value FROM records WHERE collection = 'transcriptMetadata'").all()
  const events = db.prepare('SELECT payload FROM events WHERE chat_id = ? ORDER BY seq DESC')
  const save = db.prepare("UPDATE records SET value = ? WHERE collection = 'transcriptMetadata' AND key = ?")
  for (const row of rows) {
    for (const stored of events.iterate(String(row.key))) {
      const ended = turnEnding(eventOf(stored.payload))
      if (ended === undefined) continue
      const meta = JSON.parse(String(row.value)) as Record<string, unknown>
      save.run(JSON.stringify({ ...meta, ended }), String(row.key))
      break
    }
  }
}

/** Rebuilds every derived usage run from the transcript, in event order per chat. */
function refoldUsageRuns(db: SqliteDatabase): void {
  const runs = new Map<string, UsageRun>()
  const rows = db.prepare(`SELECT chat_id, payload FROM events
    WHERE json_extract(payload, '$.type') IN ('turn_result', 'agent_message') ORDER BY chat_id, seq`).all()
  for (const row of rows) {
    const chatId = String(row.chat_id)
    const event = eventOf(row.payload)
    if (event.type !== 'turn_result' && event.type !== 'bot_message') continue
    const key = usageRunKey(chatId, event.turnId, event.botId)
    const run = foldUsageEvent(runs.get(key), chatId, event)
    if (run !== undefined) runs.set(key, run)
  }
  const insert = db.prepare('INSERT INTO records(collection, key, value) VALUES(?, ?, ?)')
  for (const [key, run] of runs) insert.run('usageRuns', key, JSON.stringify(run))
}

export function transaction<T>(db: SqliteDatabase, run: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/**
 * One WAL snapshot for a read that spans several queries. A deferred read never
 * waits on another connection's write lock, and `query_only` turns a write that
 * slipped into a read path into an immediate error instead of a lock upgrade.
 */
export function readTransaction<T>(db: SqliteDatabase, run: () => T): T {
  db.exec('BEGIN DEFERRED')
  db.exec('PRAGMA query_only = ON')
  try {
    return run()
  } finally {
    db.exec('PRAGMA query_only = OFF')
    db.exec('COMMIT')
  }
}

/** Small domain records. Values are detached on read, so every mutation is an explicit write. */
export class SqliteRecords<T> {
  private stmtGet: StatementSync | undefined
  private stmtHas: StatementSync | undefined
  private stmtSet: StatementSync | undefined
  private stmtDelete: StatementSync | undefined
  private stmtClear: StatementSync | undefined
  private stmtSize: StatementSync | undefined
  private stmtEntries: StatementSync | undefined
  private stmtKeys: StatementSync | undefined

  constructor(private db: SqliteDatabase, readonly collection: string) {}
  get(key: string): T | undefined {
    const stmt = (this.stmtGet ??= this.db.prepare('SELECT value FROM records WHERE collection = ? AND key = ?'))
    const row = stmt.get(this.collection, key)
    return row === undefined ? undefined : JSON.parse(String(row.value)) as T
  }
  has(key: string): boolean {
    const stmt = (this.stmtHas ??= this.db.prepare('SELECT 1 FROM records WHERE collection = ? AND key = ?'))
    return stmt.get(this.collection, key) !== undefined
  }
  set(key: string, value: T): this {
    const stmt = (this.stmtSet ??= this.db.prepare(`INSERT INTO records(collection, key, value) VALUES(?, ?, ?)
      ON CONFLICT(collection, key) DO UPDATE SET value = excluded.value`))
    stmt.run(this.collection, key, JSON.stringify(value))
    return this
  }
  delete(key: string): boolean {
    const stmt = (this.stmtDelete ??= this.db.prepare('DELETE FROM records WHERE collection = ? AND key = ?'))
    return stmt.run(this.collection, key).changes !== 0
  }
  clear(): void {
    const stmt = (this.stmtClear ??= this.db.prepare('DELETE FROM records WHERE collection = ?'))
    stmt.run(this.collection)
  }
  get size(): number {
    const stmt = (this.stmtSize ??= this.db.prepare('SELECT count(*) AS count FROM records WHERE collection = ?'))
    return Number(stmt.get(this.collection)?.count)
  }
  asMap(): Map<string, T> {
    const out = new Map<string, T>()
    for (const [key, value] of this.entries()) out.set(key, value)
    return out
  }
  /**
   * In the order the records were made. The inner select settles that order on row numbers
   * alone: sorting the values themselves spills to a temporary file above the page cache.
   */
  *entries(): IterableIterator<[string, T]> {
    const stmt = (this.stmtEntries ??= this.db.prepare(
      'SELECT key, value FROM records WHERE ordinal IN (SELECT ordinal FROM records WHERE collection = ?) ORDER BY ordinal'))
    for (const row of stmt.all(this.collection)) {
      yield [String(row.key), JSON.parse(String(row.value)) as T]
    }
  }
  *keys(): IterableIterator<string> {
    const stmt = (this.stmtKeys ??= this.db.prepare('SELECT key FROM records WHERE collection = ? ORDER BY ordinal'))
    for (const row of stmt.all(this.collection)) yield String(row.key)
  }
  *values(): IterableIterator<T> { for (const [, value] of this.entries()) yield value }
  [Symbol.iterator](): IterableIterator<[string, T]> { return this.entries() }
}
