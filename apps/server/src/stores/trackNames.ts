import type { DatabaseSync as SqliteDatabase } from 'node:sqlite'
import { renameKeys, renameValue, rewrite } from './botNames.js'

/**
 * The one conversion of stored data from "work thread" to "Track". It renames only what
 * Manor itself wrote, by its place, so no message, title or goal changes. Only
 * `032_tracks.sql` uses this file.
 */
type Json = Record<string, any>

const TOOLS = {
  plan_work_thread: 'plan_track',
  'work.plan_work_thread': 'work.plan_track',
  mcp__work__plan_work_thread: 'mcp__work__plan_track',
}
/** What a Session its Track started keeps as the turn it came from: the Track's id and the attempt follow. */
const OLD_START = 'work-thread:'

function trackEvent(event: Json): Json {
  if (event.type === 'system_note') return renameKeys(event, { workThread: 'track' })
  return event.type === 'tool_use' || event.type === 'tool_result' ? renameValue(event, 'tool', TOOLS) : event
}

function trackHandoff(handoff: Json): Json {
  const from: unknown = handoff.sourceTurnId
  return typeof from === 'string' && from.startsWith(OLD_START)
    ? { ...handoff, sourceTurnId: `track:${from.slice(OLD_START.length)}` }
    : handoff
}

/** Runs before `032_tracks.sql`, in the same transaction. */
export function nameTracks(db: SqliteDatabase): void {
  // No message text changes, so the index stays right without its trigger. The file puts it back.
  db.exec('DROP TRIGGER IF EXISTS message_search_update')
  rewrite(db, /workThread|plan_work_thread/,
    'SELECT seq AS id, payload AS json FROM events WHERE seq > ? ORDER BY seq LIMIT ?',
    'UPDATE events SET payload = ? WHERE seq = ?',
    trackEvent)
  rewrite(db, /work-thread:/,
    'SELECT ordinal AS id, collection, value AS json FROM records WHERE ordinal > ? ORDER BY ordinal LIMIT ?',
    'UPDATE records SET value = ? WHERE ordinal = ?',
    (value, collection) => collection === 'workHandoffs' ? trackHandoff(value) : value)
}
