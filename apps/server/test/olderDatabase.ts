import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../src/stores/sqliteDatabase.js'

/** What `031_bots.sql` renamed, turned around. Only a test needs the way back; the app has the copy made before the update. */
const OLD_NAMES: Record<string, string> = {
  botId: 'agentId', botName: 'agentName', botIds: 'agentIds', peerBotId: 'peerAgentId', authorBotId: 'authorAgentId',
  legacySessionBotIds: 'legacySessionAgentIds', reportBotId: 'reportAgentId',
  leadBotId: 'leadAgentId', leadBotName: 'leadAgentName', supportingBotIds: 'supportingAgentIds', supportingBotNames: 'supportingAgentNames',
  workAuthorBotId: 'workAuthorAgentId', workAuthorBotName: 'workAuthorAgentName',
  workSupportingBotIds: 'workSupportingAgentIds', workFirstExecutorBotId: 'workFirstExecutorAgentId',
}
const OLD_VALUES: Record<string, string> = {
  bot_message: 'agent_message', bot_relay: 'agent_relay', message_bot: 'message_agent',
  'manor.message_bot': 'manor.message_agent', mcp__manor__message_bot: 'mcp__manor__message_agent',
}

const older = (json: string): string => JSON.stringify(JSON.parse(json, (_key, value: unknown) => {
  if (typeof value === 'string') return OLD_VALUES[value] ?? value
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, held]) => [OLD_NAMES[key] ?? key, held]))
}))

/**
 * Turns a database today's code wrote into one a Manor on `version` left, for a test that
 * runs an old migration over it. Before version 31 everything named a bot an agent. The
 * rest of the shape is the test's own job.
 */
export function asOlderManor(db: DatabaseSync, version: number): void {
  // Before version 32 a Track was a work thread. No test here stores one, so only the collection has a way back.
  if (version < 32) db.exec("UPDATE records SET collection = 'workThreads' WHERE collection = 'tracks'")
  if (version < 31 && Number(db.prepare('PRAGMA user_version').get()?.user_version) >= 31) {
    transaction(db, () => {
      db.exec('DROP TRIGGER IF EXISTS message_search_insert; DROP TRIGGER IF EXISTS message_search_update')
      const saveEvent = db.prepare('UPDATE events SET payload = ? WHERE seq = ?')
      for (const row of db.prepare('SELECT seq, payload FROM events').all()) saveEvent.run(older(String(row.payload)), Number(row.seq))
      const saveRecord = db.prepare('UPDATE records SET value = ? WHERE ordinal = ?')
      for (const row of db.prepare('SELECT ordinal, value FROM records').all()) saveRecord.run(older(String(row.value)), Number(row.ordinal))
      db.exec("UPDATE records SET collection = 'agents' WHERE collection = 'bots'")
      for (const table of ['paired_devices', 'canvas_design_revisions']) {
        const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name)
        if (columns.includes('bot_id')) db.exec(`ALTER TABLE ${table} RENAME COLUMN bot_id TO agent_id`)
      }
      const search = readFileSync(path.resolve(import.meta.dirname, '../sqlite/migrations/010_message_search.sql'), 'utf8')
      for (const [trigger] of search.matchAll(/CREATE TRIGGER (?:IF NOT EXISTS )?message_search_(?:insert|update)\b[\s\S]*?\nEND;/g)) db.exec(trigger)
    })
  }
  db.exec(`PRAGMA user_version = ${version}`)
}
