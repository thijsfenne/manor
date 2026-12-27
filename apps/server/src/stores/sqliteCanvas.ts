import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { CanvasDesignDraft, CanvasDesignPlace, CanvasDesignRow, CanvasFolderRow, StoredCanvasDesign } from '../store.js'

export const CANVAS_DESIGNS_PER_CHAT = 30
/** Designs made in no chat. No bot lists them unless they sit in a folder, so the cap only keeps the overview drawable. */
export const CANVAS_DESIGNS_WITHOUT_CHAT = 200
export const CANVAS_REVISIONS_KEPT = 20
export const CANVAS_REMOVED_KEPT = 10
export const CANVAS_FOLDERS_KEPT = 200

/** Every live design joined to its current revision: `head_seq` after an undo, else the newest. */
const CURRENT_DESIGNS = `FROM canvas_designs d JOIN canvas_design_revisions r
  ON r.seq = COALESCE(d.head_seq, (SELECT MAX(seq) FROM canvas_design_revisions WHERE design_id = d.id))
  WHERE d.removed_at IS NULL`

const ROW_COLUMNS = `d.id, d.title, d.chat_id, d.folder_id, r.seq, r.frames, r.saved_at, r.bot_id,
  (SELECT MAX(saved_at) FROM canvas_design_revisions WHERE design_id = d.id) AS changed_at,
  EXISTS (SELECT 1 FROM canvas_design_revisions o WHERE o.design_id = d.id AND o.seq < r.seq) AS undo,
  EXISTS (SELECT 1 FROM canvas_design_revisions n WHERE n.design_id = d.id AND n.seq > r.seq) AS redo`

const text = (value: unknown) => (value === null || value === undefined ? null : String(value))

function rowOf(row: Record<string, unknown>): CanvasDesignRow {
  return {
    id: String(row.id), title: String(row.title), chatId: text(row.chat_id), folderId: text(row.folder_id),
    revision: Number(row.seq), frames: String(row.frames), savedAt: String(row.changed_at ?? row.saved_at),
    botId: String(row.bot_id), undo: Number(row.undo) === 1, redo: Number(row.redo) === 1,
  }
}

const folderOf = (row: Record<string, unknown>): CanvasFolderRow => ({ id: String(row.id), name: String(row.name), projectId: text(row.project_id) })

/**
 * The designs in the house and the folders they sit in. The store runs every call inside
 * its transaction and never parses a revision's `body` or `frames`; the canvas tools check
 * them when they read them. Who may reach a design is decided there too, not here.
 */
export class SqliteCanvas {
  constructor(private db: DatabaseSync) {}
  /** The live designs made in one chat, oldest first. */
  list(chatId: string): CanvasDesignRow[] {
    return this.db.prepare(`SELECT ${ROW_COLUMNS} ${CURRENT_DESIGNS} AND d.chat_id = ? ORDER BY d.created_at, d.rowid`).all(chatId).map(rowOf)
  }
  /** Every live design, the one changed last first. */
  listAll(): CanvasDesignPlace[] {
    return this.db.prepare(`SELECT ${ROW_COLUMNS} ${CURRENT_DESIGNS} ORDER BY changed_at DESC, d.rowid DESC`).all().map(rowOf)
  }
  load(designId: string): StoredCanvasDesign | undefined {
    const row = this.db.prepare(`SELECT ${ROW_COLUMNS}, r.body, r.turn_id ${CURRENT_DESIGNS} AND d.id = ?`).get(designId)
    return row === undefined ? undefined : { ...rowOf(row), body: String(row.body), turnId: String(row.turn_id) }
  }
  /**
   * Saves a design as its newest revision. A new id needs `place`: the chat it is made in and
   * the folder and name it starts with. Throws for a removed design and past a cap.
   */
  save(design: CanvasDesignDraft, by: { turnId: string; botId: string }, place?: { chatId: string | null; folderId: string | null; title: string }): void {
    const now = new Date().toISOString()
    const held = this.db.prepare('SELECT removed_at, head_seq FROM canvas_designs WHERE id = ?').get(design.id)
    if (held !== undefined && held.removed_at !== null) throw new Error(`Design ${design.id} was removed.`)
    if (held !== undefined && held.head_seq !== null) {
      // A change on a design the user took back drops what was undone, so it builds on what the design shows.
      this.db.prepare('DELETE FROM canvas_design_revisions WHERE design_id = ? AND seq > ?').run(design.id, Number(held.head_seq))
      this.db.prepare('UPDATE canvas_designs SET head_seq = NULL WHERE id = ?').run(design.id)
    }
    if (held === undefined) {
      if (place === undefined) throw new Error(`Design ${design.id} does not exist.`)
      const { chatId, folderId, title } = place
      if (folderId !== null && !this.folderExists(folderId)) throw new Error(`Folder ${folderId} does not exist.`)
      const live = Number(this.db.prepare('SELECT COUNT(*) AS count FROM canvas_designs WHERE chat_id IS ? AND removed_at IS NULL').get(chatId)?.count)
      const cap = chatId === null ? CANVAS_DESIGNS_WITHOUT_CHAT : CANVAS_DESIGNS_PER_CHAT
      if (live >= cap) throw new Error(`There are already ${cap} designs here. Remove one first.`)
      this.db.prepare('INSERT INTO canvas_designs(id, chat_id, folder_id, title, created_at) VALUES (?, ?, ?, ?, ?)').run(design.id, chatId, folderId, title, now)
    }
    // Deleted first, so this turn's revision takes the highest `seq` and reads as current.
    this.db.prepare('DELETE FROM canvas_design_revisions WHERE design_id = ? AND turn_id = ?').run(design.id, by.turnId)
    this.db.prepare(`INSERT INTO canvas_design_revisions(design_id, turn_id, bot_id, frames, body, saved_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(design.id, by.turnId, by.botId, design.frames, design.body, now)
    this.db.prepare(`DELETE FROM canvas_design_revisions WHERE design_id = ? AND seq NOT IN
      (SELECT seq FROM canvas_design_revisions WHERE design_id = ? ORDER BY seq DESC LIMIT ?)`).run(design.id, design.id, CANVAS_REVISIONS_KEPT)
  }
  /** Moves a live design to its nearest older or newer revision; NULL again once it is back on the newest. */
  step(designId: string, direction: 'undo' | 'redo'): boolean {
    const current = this.db.prepare(`SELECT r.seq, (SELECT MAX(seq) FROM canvas_design_revisions WHERE design_id = d.id) AS newest
      ${CURRENT_DESIGNS} AND d.id = ?`).get(designId)
    if (current === undefined) return false
    const next = this.db.prepare(direction === 'undo'
      ? 'SELECT MAX(seq) AS seq FROM canvas_design_revisions WHERE design_id = ? AND seq < ?'
      : 'SELECT MIN(seq) AS seq FROM canvas_design_revisions WHERE design_id = ? AND seq > ?').get(designId, Number(current.seq))?.seq
    if (next === undefined || next === null) return false
    this.db.prepare('UPDATE canvas_designs SET head_seq = ? WHERE id = ?').run(Number(next) === Number(current.newest) ? null : Number(next), designId)
    return true
  }
  rename(designId: string, title: string): boolean {
    return this.db.prepare('UPDATE canvas_designs SET title = ? WHERE id = ? AND removed_at IS NULL').run(title, designId).changes > 0
  }
  move(designId: string, folderId: string | null): boolean {
    if (folderId !== null && !this.folderExists(folderId)) throw new Error(`Folder ${folderId} does not exist.`)
    const before = this.db.prepare('SELECT folder_id FROM canvas_designs WHERE id = ? AND removed_at IS NULL').get(designId)
    if (before === undefined) return false
    this.db.prepare('UPDATE canvas_designs SET folder_id = ? WHERE id = ?').run(folderId, designId)
    this.dropEmptyLeftovers()
    return true
  }
  remove(designId: string): boolean {
    const held = this.db.prepare('SELECT chat_id FROM canvas_designs WHERE id = ? AND removed_at IS NULL').get(designId)
    if (held === undefined) return false
    const chatId = text(held.chat_id)
    this.db.prepare('UPDATE canvas_designs SET removed_at = ? WHERE id = ?').run(new Date().toISOString(), designId)
    // Never the design removed just now, which a removal in the same millisecond could outrank.
    const expired = this.db.prepare(`SELECT id FROM canvas_designs WHERE chat_id IS ? AND removed_at IS NOT NULL AND id <> ?
      ORDER BY removed_at DESC, rowid DESC LIMIT -1 OFFSET ?`).all(chatId, designId, CANVAS_REMOVED_KEPT - 1)
    for (const row of expired) this.deleteDesign(String(row.id))
    this.dropEmptyLeftovers()
    return true
  }
  /**
   * A chat is deleted: its designs in no folder go with it, those in a folder stay there
   * without a chat, so a project's designs outlive the conversation they were made in.
   */
  deleteChat(chatId: string): void {
    for (const row of this.db.prepare('SELECT id FROM canvas_designs WHERE chat_id = ? AND folder_id IS NULL').all(chatId)) this.deleteDesign(String(row.id))
    this.db.prepare('UPDATE canvas_designs SET chat_id = NULL WHERE chat_id = ?').run(chatId)
    this.dropEmptyLeftovers()
  }

  listFolders(): CanvasFolderRow[] {
    return this.db.prepare('SELECT id, name, project_id FROM canvas_folders ORDER BY name COLLATE NOCASE, rowid').all().map(folderOf)
  }
  folder(folderId: string): CanvasFolderRow | undefined {
    const row = this.db.prepare('SELECT id, name, project_id FROM canvas_folders WHERE id = ?').get(folderId)
    return row === undefined ? undefined : folderOf(row)
  }
  /** The folder of a project, if it has one. */
  projectFolder(projectId: string): CanvasFolderRow | undefined {
    const row = this.db.prepare('SELECT id, name, project_id FROM canvas_folders WHERE project_id = ?').get(projectId)
    return row === undefined ? undefined : folderOf(row)
  }
  createFolder(name: string): CanvasFolderRow {
    const count = Number(this.db.prepare('SELECT COUNT(*) AS count FROM canvas_folders').get()?.count)
    if (count >= CANVAS_FOLDERS_KEPT) throw new Error(`There are already ${CANVAS_FOLDERS_KEPT} folders. Delete one first.`)
    const id = randomUUID()
    this.db.prepare('INSERT INTO canvas_folders(id, name, created_at) VALUES (?, ?, ?)').run(id, name, new Date().toISOString())
    return { id, name, projectId: null }
  }
  /** A project's folder follows the project, so only a folder without one is renamed or deleted by hand. */
  renameFolder(folderId: string, name: string): boolean {
    this.refuseProjectFolder(folderId)
    return this.db.prepare('UPDATE canvas_folders SET name = ? WHERE id = ?').run(name, folderId).changes > 0
  }
  /** Deletes a folder; its designs stay, in no folder. */
  removeFolder(folderId: string): boolean {
    this.refuseProjectFolder(folderId)
    this.db.prepare('UPDATE canvas_designs SET folder_id = NULL WHERE folder_id = ?').run(folderId)
    return this.db.prepare('DELETE FROM canvas_folders WHERE id = ?').run(folderId).changes > 0
  }
  /**
   * Brings the project folders in line with the projects: a project with a thread gains a
   * folder, a project's folder takes its current name, and the folder of a project that is
   * gone keeps its last name until it is empty or the user deletes it.
   */
  syncFolders(projects: readonly { id: string; name: string; threadChatId?: string | undefined }[]): void {
    const now = new Date().toISOString()
    const live = new Map(projects.map((project) => [project.id, project]))
    for (const folder of this.db.prepare('SELECT id, name, project_id FROM canvas_folders WHERE project_id IS NOT NULL').all().map(folderOf)) {
      const project = folder.projectId === null ? undefined : live.get(folder.projectId)
      if (project === undefined) this.db.prepare('UPDATE canvas_folders SET project_id = NULL, from_project = 1 WHERE id = ?').run(folder.id)
      else if (project.name !== folder.name) this.db.prepare('UPDATE canvas_folders SET name = ? WHERE id = ?').run(project.name, folder.id)
    }
    for (const project of projects) {
      if (project.threadChatId === undefined) continue
      this.db.prepare('INSERT INTO canvas_folders(id, name, project_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(project_id) DO NOTHING')
        .run(randomUUID(), project.name, project.id, now)
    }
    this.dropEmptyLeftovers()
  }

  private folderExists(folderId: string) {
    return this.db.prepare('SELECT 1 FROM canvas_folders WHERE id = ?').get(folderId) !== undefined
  }
  private refuseProjectFolder(folderId: string) {
    if (this.folder(folderId)?.projectId != null) throw new Error('A project\'s folder follows its project and cannot be renamed or deleted here.')
  }
  /** A removed project's folder goes once no live design sits in it. A removed design in it then sits in none. */
  private dropEmptyLeftovers() {
    const empty = this.db.prepare(`SELECT id FROM canvas_folders f WHERE from_project = 1 AND project_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM canvas_designs d WHERE d.folder_id = f.id AND d.removed_at IS NULL)`).all()
    for (const row of empty) {
      this.db.prepare('UPDATE canvas_designs SET folder_id = NULL WHERE folder_id = ?').run(String(row.id))
      this.db.prepare('DELETE FROM canvas_folders WHERE id = ?').run(String(row.id))
    }
  }
  private deleteDesign(designId: string) {
    this.db.prepare('DELETE FROM canvas_design_revisions WHERE design_id = ?').run(designId)
    this.db.prepare('DELETE FROM canvas_designs WHERE id = ?').run(designId)
  }
}
