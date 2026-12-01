import type { DatabaseSync } from 'node:sqlite'
import type { CanvasFrameDraft, CanvasFramePlace, CanvasFrameSummary, StoredCanvasFrame } from '../store.js'

export const CANVAS_FRAMES_PER_CHAT = 30
/** Frames that belong to no chat. No agent lists them, so the cap only keeps the overview drawable. */
export const CANVAS_FRAMES_WITHOUT_CHAT = 200
export const CANVAS_REVISIONS_KEPT = 20
export const CANVAS_REMOVED_KEPT = 10

/** Every live frame joined to its current revision: `head_seq` after an undo, else the newest. */
const CURRENT_FRAMES = `FROM canvas_frames f JOIN canvas_revisions r
  ON r.seq = COALESCE(f.head_seq, (SELECT MAX(seq) FROM canvas_revisions WHERE frame_id = f.id))
  WHERE f.removed_at IS NULL`

/** The live frames of one chat. `IS` rather than `=`, so NULL finds the frames that belong to no chat. */
const LIVE_FRAMES = `${CURRENT_FRAMES} AND f.chat_id IS ?`

const SUMMARY_COLUMNS = `f.id, r.seq, r.title, r.width, r.height, r.saved_at, r.agent_id,
  EXISTS (SELECT 1 FROM canvas_revisions o WHERE o.frame_id = f.id AND o.seq < r.seq) AS undo,
  EXISTS (SELECT 1 FROM canvas_revisions n WHERE n.frame_id = f.id AND n.seq > r.seq) AS redo`

function summaryOf(row: Record<string, unknown>): CanvasFrameSummary {
  return {
    id: String(row.id), title: String(row.title), width: Number(row.width), height: Number(row.height), revision: Number(row.seq),
    savedAt: String(row.saved_at), agentId: String(row.agent_id), undo: Number(row.undo) === 1, redo: Number(row.redo) === 1,
  }
}

/**
 * The design frames of each chat, and those that belong to none under a null chat id. The
 * store runs every call inside its transaction, and never parses a revision's `body`; the
 * canvas tools check it when they read it.
 */
export class SqliteCanvas {
  constructor(private db: DatabaseSync) {}
  list(chatId: string | null): CanvasFrameSummary[] {
    return this.db.prepare(`SELECT ${SUMMARY_COLUMNS} ${LIVE_FRAMES} ORDER BY f.created_at, f.rowid`).all(chatId).map(summaryOf)
  }
  listAll(): CanvasFramePlace[] {
    return this.db.prepare(`SELECT ${SUMMARY_COLUMNS}, f.chat_id ${CURRENT_FRAMES} ORDER BY f.created_at DESC, f.rowid DESC`).all()
      .map((row) => ({ ...summaryOf(row), chatId: row.chat_id === null ? null : String(row.chat_id) }))
  }
  load(chatId: string | null, frameId: string): StoredCanvasFrame | undefined {
    const row = this.db.prepare(`SELECT ${SUMMARY_COLUMNS}, r.body ${LIVE_FRAMES} AND f.id = ?`).get(chatId, frameId)
    return row === undefined ? undefined : { ...summaryOf(row), body: String(row.body) }
  }
  save(chatId: string | null, frame: CanvasFrameDraft, by: { turnId: string; agentId: string }): void {
    const now = new Date().toISOString()
    const held = this.db.prepare('SELECT chat_id, removed_at, head_seq FROM canvas_frames WHERE id = ?').get(frame.id)
    if (held !== undefined && (held.chat_id !== chatId || held.removed_at !== null)) throw new Error(`Frame ${frame.id} is not on this canvas.`)
    if (held !== undefined && held.head_seq !== null) {
      // A change on a frame the user took back drops what was undone, so it builds on what the frame shows.
      this.db.prepare('DELETE FROM canvas_revisions WHERE frame_id = ? AND seq > ?').run(frame.id, Number(held.head_seq))
      this.db.prepare('UPDATE canvas_frames SET head_seq = NULL WHERE id = ?').run(frame.id)
    }
    if (held === undefined) {
      const live = Number(this.db.prepare('SELECT COUNT(*) AS count FROM canvas_frames WHERE chat_id IS ? AND removed_at IS NULL').get(chatId)?.count)
      const cap = chatId === null ? CANVAS_FRAMES_WITHOUT_CHAT : CANVAS_FRAMES_PER_CHAT
      if (live >= cap) throw new Error(`This canvas already holds ${cap} frames. Remove one first.`)
      this.db.prepare('INSERT INTO canvas_frames(id, chat_id, created_at) VALUES (?, ?, ?)').run(frame.id, chatId, now)
    }
    // Deleted first, so this turn's revision takes the highest `seq` and reads as current.
    this.db.prepare('DELETE FROM canvas_revisions WHERE frame_id = ? AND turn_id = ?').run(frame.id, by.turnId)
    this.db.prepare(`INSERT INTO canvas_revisions(frame_id, turn_id, agent_id, title, width, height, body, saved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(frame.id, by.turnId, by.agentId, frame.title, frame.width, frame.height, frame.body, now)
    this.db.prepare(`DELETE FROM canvas_revisions WHERE frame_id = ? AND seq NOT IN
      (SELECT seq FROM canvas_revisions WHERE frame_id = ? ORDER BY seq DESC LIMIT ?)`).run(frame.id, frame.id, CANVAS_REVISIONS_KEPT)
  }
  /** Moves a live frame to its nearest older or newer revision; NULL again once it is back on the newest. */
  step(chatId: string | null, frameId: string, direction: 'undo' | 'redo'): boolean {
    const current = this.db.prepare(`SELECT r.seq, (SELECT MAX(seq) FROM canvas_revisions WHERE frame_id = f.id) AS newest
      ${LIVE_FRAMES} AND f.id = ?`).get(chatId, frameId)
    if (current === undefined) return false
    const next = this.db.prepare(direction === 'undo'
      ? 'SELECT MAX(seq) AS seq FROM canvas_revisions WHERE frame_id = ? AND seq < ?'
      : 'SELECT MIN(seq) AS seq FROM canvas_revisions WHERE frame_id = ? AND seq > ?').get(frameId, Number(current.seq))?.seq
    if (next === undefined || next === null) return false
    this.db.prepare('UPDATE canvas_frames SET head_seq = ? WHERE id = ?').run(Number(next) === Number(current.newest) ? null : Number(next), frameId)
    return true
  }
  remove(chatId: string | null, frameId: string): boolean {
    const removed = this.db.prepare('UPDATE canvas_frames SET removed_at = ? WHERE id = ? AND chat_id IS ? AND removed_at IS NULL')
      .run(new Date().toISOString(), frameId, chatId).changes > 0
    if (!removed) return false
    // Never the frame removed just now, which a removal in the same millisecond could outrank.
    const expired = this.db.prepare(`SELECT id FROM canvas_frames WHERE chat_id IS ? AND removed_at IS NOT NULL AND id <> ?
      ORDER BY removed_at DESC, rowid DESC LIMIT -1 OFFSET ?`).all(chatId, frameId, CANVAS_REMOVED_KEPT - 1)
    for (const row of expired) {
      this.db.prepare('DELETE FROM canvas_revisions WHERE frame_id = ?').run(String(row.id))
      this.db.prepare('DELETE FROM canvas_frames WHERE id = ?').run(String(row.id))
    }
    return true
  }
  delete(chatId: string): void {
    this.db.prepare('DELETE FROM canvas_revisions WHERE frame_id IN (SELECT id FROM canvas_frames WHERE chat_id = ?)').run(chatId)
    this.db.prepare('DELETE FROM canvas_frames WHERE chat_id = ?').run(chatId)
  }
}
