import type { DatabaseSync as SqliteDatabase } from 'node:sqlite'
import { isNonArrayRecord } from '../isRecord.js'

/**
 * The one conversion of stored data from "agent" to "bot". Every name sits in a table by
 * the place it has in Manor's own shapes, so text a user or a model wrote, file names and
 * the providers' own names are never touched. Only migrations use this file.
 */
type Json = Record<string, any>
type Names = Readonly<Record<string, string>>

const BOT_ID: Names = { agentId: 'botId' }

const EVENT_KEYS: Names = {
  agentId: 'botId',
  peerAgentId: 'peerBotId',
  authorAgentId: 'authorBotId',
  workAuthorAgentId: 'workAuthorBotId',
  workAuthorAgentName: 'workAuthorBotName',
  workSupportingAgentIds: 'workSupportingBotIds',
  workFirstExecutorAgentId: 'workFirstExecutorBotId',
}
/** Fields of an event that hold one object, or a list of them, naming a bot by `agentId`. */
const EVENT_PARTS = ['replyTo', 'quote', 'quotes', 'reaction', 'sessionQuestion', 'sessionForward', 'projectFileWrite'] as const
const EVENT_TYPES: Names = { agent_message: 'bot_message', agent_relay: 'bot_relay' }
const SOURCES: Names = { agent_relay: 'bot_relay' }
const TOOLS: Names = {
  message_agent: 'message_bot',
  'manor.message_agent': 'manor.message_bot',
  mcp__manor__message_agent: 'mcp__manor__message_bot',
}

const CHAT_KEYS: Names = { agentIds: 'botIds', legacySessionAgentIds: 'legacySessionBotIds' }
const HANDOFF_KEYS: Names = {
  authorAgentId: 'authorBotId',
  leadAgentId: 'leadBotId',
  leadAgentName: 'leadBotName',
  supportingAgentIds: 'supportingBotIds',
  supportingAgentNames: 'supportingBotNames',
}

/** The same object when it has none of the names, so an untouched row is never written. Key order stays. */
export function renameKeys(value: Json, names: Names): Json {
  if (!Object.keys(value).some((key) => Object.hasOwn(names, key))) return value
  return Object.fromEntries(Object.entries(value).map(([key, held]) => [Object.hasOwn(names, key) ? names[key]! : key, held]))
}

/** Renames inside one field, which holds an object, a list of objects, or nothing. */
function renamePart(value: Json, field: string, rename: (part: Json) => Json): Json {
  const held: unknown = value[field]
  const next = Array.isArray(held) ? held.map((part) => isNonArrayRecord(part) ? rename(part) : part) : isNonArrayRecord(held) ? rename(held) : held
  const changed = Array.isArray(held) ? (next as unknown[]).some((part, at) => part !== held[at]) : next !== held
  return changed ? { ...value, [field]: next } : value
}

/** Renames a value Manor itself writes in one field, such as an event's type. */
export function renameValue(value: Json, field: string, names: Names): Json {
  const held: unknown = value[field]
  return typeof held === 'string' && Object.hasOwn(names, held) ? { ...value, [field]: names[held] } : value
}

/** One stored transcript event under today's names. Answers the same object when nothing in it changes. */
export function botEvent(event: Json): Json {
  let next = renameKeys(event, EVENT_KEYS)
  for (const field of EVENT_PARTS) next = renamePart(next, field, (part) => renameKeys(part, BOT_ID))
  if (next.type === 'user_message') return renameValue(next, 'source', SOURCES)
  if (next.type === 'tool_use' || next.type === 'tool_result') return renameValue(next, 'tool', TOOLS)
  return renameValue(next, 'type', EVENT_TYPES)
}

/** Every collection whose records name a bot. */
const RECORDS: Readonly<Record<string, (value: Json) => Json>> = {
  chats: (chat) => renamePart(renameKeys(chat, CHAT_KEYS), 'subagent', (part) => renameKeys(part, BOT_ID)),
  outboundSubmissions: (submission) => renamePart(submission, 'event', botEvent),
  routines: (routine) => renameKeys(routine, BOT_ID),
  settings: (settings) => renamePart(settings, 'mailWatch', (part) => renameKeys(part, { reportAgentId: 'reportBotId' })),
  usageContinuations: (continuation) => renameKeys(continuation, BOT_ID),
  usageRuns: (run) => renameKeys(run, BOT_ID),
  workHandoffs: (handoff) => renamePart(
    renamePart(renameKeys(handoff, HANDOFF_KEYS), 'firstExecutor', (part) => renameKeys(part, { agentId: 'botId', agentName: 'botName' })),
    'legacyKickoffEvent', botEvent,
  ),
}

/** Rows read and written at a time, so a transcript of a gigabyte never sits in memory. */
const BATCH = 2_000

/** Renames one table's JSON in place, in row order. A row without `mark` in it is not parsed. */
export function rewrite(db: SqliteDatabase, mark: RegExp, read: string, write: string, rename: (value: Json, collection: string) => Json): void {
  const rows = db.prepare(read)
  const save = db.prepare(write)
  for (let after = 0; ;) {
    const batch = rows.all(after, BATCH)
    if (batch.length === 0) return
    for (const row of batch) {
      after = Number(row.id)
      const json = String(row.json)
      if (!mark.test(json)) continue
      const value: unknown = JSON.parse(json)
      if (!isNonArrayRecord(value)) continue
      const next = rename(value, String(row.collection))
      if (next !== value) save.run(JSON.stringify(next), after)
    }
  }
}

function renameColumn(db: SqliteDatabase, table: string): void {
  const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => String(row.name)))
  if (columns.has('agent_id')) db.exec(`ALTER TABLE ${table} RENAME COLUMN agent_id TO bot_id`)
}

/** Runs before `031_bots.sql`, in the same transaction, so a start that is cut off leaves every old name in place. */
export function nameBots(db: SqliteDatabase): void {
  // The index already holds these messages under the same `seq`; its trigger would write each of them again.
  db.exec('DROP TRIGGER IF EXISTS message_search_update')
  rewrite(db, /gent/,
    'SELECT seq AS id, payload AS json FROM events WHERE seq > ? ORDER BY seq LIMIT ?',
    'UPDATE events SET payload = ? WHERE seq = ?',
    botEvent)
  rewrite(db, /gent/,
    'SELECT ordinal AS id, collection, value AS json FROM records WHERE ordinal > ? ORDER BY ordinal LIMIT ?',
    'UPDATE records SET value = ? WHERE ordinal = ?',
    (value, collection) => RECORDS[collection]?.(value) ?? value)
  renameColumn(db, 'paired_devices')
  renameColumn(db, 'canvas_design_revisions')
}
