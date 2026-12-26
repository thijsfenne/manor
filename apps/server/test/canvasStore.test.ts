import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSqliteStore } from '../src/stores/sqliteStore.js'
import { sage } from './helpers.js'
import { asOlderManor } from './olderDatabase.js'

const directories: string[] = []
const opened: ReturnType<typeof createSqliteStore>[] = []
afterEach(() => {
  for (const store of opened.splice(0)) { try { store.close() } catch { /* A restart test closed this handle already. */ } }
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

async function fixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'manor-canvas-'))
  directories.push(directory)
  const filename = path.join(directory, 'manor.db')
  const store = createSqliteStore({ filename, seed: true, bots: [sage] })
  opened.push(store)
  const chat = await store.createChat({ kind: 'dm', memberIds: [sage.id] })
  return { store, filename, chat }
}
type Store = Awaited<ReturnType<typeof fixture>>['store']

const design = (id: string, body = '{}') => ({ id, frames: '[]', body })
const by = (turnId: string) => ({ turnId, botId: sage.id })
const place = (chatId: string | null, folderId: string | null = null, title = 'Design') => ({ chatId, folderId, title })
const count = (store: Store, sql: string, ...values: string[]) => Number(store.db.prepare(sql).get(...values)?.count)
const revisions = (store: Store, designId: string) => count(store, 'SELECT COUNT(*) AS count FROM canvas_design_revisions WHERE design_id = ?', designId)

/** A project with its thread, which is what gives it a design folder. */
async function projectWithThread(store: Store, name: string) {
  const project = await store.createProject(name)
  const thread = await store.createChat({ kind: 'project', projectId: project.id, mode: 'single', title: name })
  await store.setProjectThread(project.id, thread.id)
  const folder = await store.canvasFolderOfProject(project.id)
  if (folder === undefined) throw new Error('a project with a thread should have a folder')
  return { project, thread, folder }
}

describe('canvas designs in SQLite', () => {
  it('loads what it saved, replaces within a turn and adds a revision per later turn', async () => {
    const { store, chat } = await fixture()
    await store.saveCanvasDesign(design('d1', 'one'), by('t1'), place(chat.id, null, 'Home'))
    expect(await store.loadCanvasDesign('d1')).toMatchObject({ id: 'd1', title: 'Home', chatId: chat.id, folderId: null, botId: sage.id, body: 'one' })
    await store.saveCanvasDesign(design('d1', 'two'), by('t1'))
    expect(revisions(store, 'd1')).toBe(1)
    await store.saveCanvasDesign(design('d1', 'three'), by('t2'))
    expect(revisions(store, 'd1')).toBe(2)
    expect((await store.loadCanvasDesign('d1'))?.body).toBe('three')
    // A design that does not exist needs a place to be made in.
    await expect(store.saveCanvasDesign(design('nowhere'), by('t1'))).rejects.toThrow('Design nowhere does not exist.')
  })

  it('keeps the newest 20 revisions and refuses a new design beyond 30 in a chat', async () => {
    const { store, chat } = await fixture()
    for (let turn = 1; turn <= 22; turn += 1) await store.saveCanvasDesign(design('d0', `turn ${turn}`), by(`t${turn}`), place(chat.id))
    expect(revisions(store, 'd0')).toBe(20)
    for (let index = 1; index < 30; index += 1) await store.saveCanvasDesign(design(`d${index}`), by('t1'), place(chat.id))
    await expect(store.saveCanvasDesign(design('extra'), by('t1'), place(chat.id))).rejects.toThrow('There are already 30 designs here. Remove one first.')
    await store.removeCanvasDesign('d0')
    await store.saveCanvasDesign(design('extra'), by('t1'), place(chat.id))
    expect(await store.listCanvasDesigns(chat.id)).toHaveLength(30)
  })

  it('walks the revisions with undo and redo and drops the undone ones with the next save', async () => {
    const { store, chat } = await fixture()
    for (const turn of ['t1', 't2', 't3']) await store.saveCanvasDesign(design('d1', turn), by(turn), place(chat.id))
    const shown = async () => {
      const [summary] = await store.listCanvasDesigns(chat.id)
      return { body: (await store.loadCanvasDesign('d1'))?.body, undo: summary?.undo, redo: summary?.redo }
    }
    expect(await store.stepCanvasDesign('d1', 'redo')).toBe(false)
    expect(await store.stepCanvasDesign('d1', 'undo')).toBe(true)
    expect(await store.stepCanvasDesign('d1', 'undo')).toBe(true)
    expect(await shown()).toEqual({ body: 't1', undo: false, redo: true })
    await store.saveCanvasDesign(design('d1', 't4'), by('t4'))
    expect(await shown()).toEqual({ body: 't4', undo: true, redo: false })
    expect(revisions(store, 'd1')).toBe(2)
    await store.removeCanvasDesign('d1')
    expect(await store.stepCanvasDesign('d1', 'undo')).toBe(false)
    await expect(store.saveCanvasDesign(design('d1'), by('t5'))).rejects.toThrow('Design d1 was removed.')
  })

  it('renames a design, and lists every live one newest first with its chat and folder', async () => {
    const { store, chat } = await fixture()
    const folder = await store.createCanvasFolder('Mine')
    await store.saveCanvasDesign(design('first'), by('t1'), place(chat.id))
    await store.saveCanvasDesign(design('second'), by('t1'), place(null, folder.id))
    await store.saveCanvasDesign(design('gone'), by('t1'), place(chat.id))
    await store.removeCanvasDesign('gone')
    expect(await store.renameCanvasDesign('first', 'Landing')).toBe(true)
    expect(await store.renameCanvasDesign('gone', 'Ghost')).toBe(false)
    const all = await store.listAllCanvasDesigns()
    expect(all.map(({ id, chatId, folderId, title }) => ({ id, chatId, folderId, title }))).toEqual([
      { id: 'second', chatId: null, folderId: folder.id, title: 'Design' },
      { id: 'first', chatId: chat.id, folderId: null, title: 'Landing' },
    ])
  })

  it('refuses a folder that does not exist and moves a design between folders', async () => {
    const { store, chat } = await fixture()
    await expect(store.saveCanvasDesign(design('d1'), by('t1'), place(chat.id, 'nope'))).rejects.toThrow('Folder nope does not exist.')
    await store.saveCanvasDesign(design('d1'), by('t1'), place(chat.id))
    const folder = await store.createCanvasFolder('Ideas')
    expect(await store.moveCanvasDesign('d1', folder.id)).toBe(true)
    expect((await store.loadCanvasDesign('d1'))?.folderId).toBe(folder.id)
    await expect(store.moveCanvasDesign('d1', 'nope')).rejects.toThrow('Folder nope does not exist.')
    expect(await store.moveCanvasDesign('d1', null)).toBe(true)
    expect((await store.loadCanvasDesign('d1'))?.folderId).toBeNull()
    expect(await store.moveCanvasDesign('never', folder.id)).toBe(false)
  })

  it('renames and deletes the user\'s own folder; its designs stay, in no folder', async () => {
    const { store, chat } = await fixture()
    const folder = await store.createCanvasFolder('Ideas')
    await store.saveCanvasDesign(design('d1'), by('t1'), place(chat.id, folder.id))
    expect(await store.renameCanvasFolder(folder.id, 'Sketches')).toBe(true)
    expect((await store.listCanvasFolders()).map((each) => each.name)).toContain('Sketches')
    expect(await store.removeCanvasFolder(folder.id)).toBe(true)
    expect((await store.listCanvasFolders()).some((each) => each.id === folder.id)).toBe(false)
    expect((await store.loadCanvasDesign('d1'))?.folderId).toBeNull()
  })

  it('deletes a chat\'s designs in no folder with it and keeps those in a folder without a chat', async () => {
    const { store, chat } = await fixture()
    const folder = await store.createCanvasFolder('Kept')
    await store.saveCanvasDesign(design('loose'), by('t1'), place(chat.id))
    await store.saveCanvasDesign(design('kept'), by('t1'), place(chat.id, folder.id))
    await store.deleteChat(chat.id)
    expect(await store.loadCanvasDesign('loose')).toBeUndefined()
    expect(revisions(store, 'loose')).toBe(0)
    expect(await store.loadCanvasDesign('kept')).toMatchObject({ chatId: null, folderId: folder.id })
    await expect(store.saveCanvasDesign(design('late'), by('t1'), place(chat.id))).rejects.toThrow('unknown chat')
  })

  it('keeps designs and folders when the store is closed and opened again', async () => {
    const { store, filename, chat } = await fixture()
    const folder = await store.createCanvasFolder('Ideas')
    await store.saveCanvasDesign(design('d1', 'kept'), by('t1'), place(chat.id, folder.id, 'Home'))
    store.close()
    const reopened = createSqliteStore({ filename })
    opened.push(reopened)
    expect(await reopened.loadCanvasDesign('d1')).toMatchObject({ title: 'Home', folderId: folder.id, body: 'kept' })
    expect((await reopened.listCanvasFolders()).map((each) => each.name)).toContain('Ideas')
  })
})

describe('design folders that follow the projects', () => {
  it('gives a project a folder once it has a thread, and the folder follows its renames', async () => {
    const { store } = await fixture()
    const plain = await store.createProject('No thread')
    expect(await store.canvasFolderOfProject(plain.id)).toBeUndefined()
    const { project, folder } = await projectWithThread(store, 'Client')
    expect(folder).toMatchObject({ name: 'Client', projectId: project.id })
    await store.updateProject(project.id, 'Client B', [])
    expect(await store.canvasFolderOfProject(project.id)).toMatchObject({ id: folder.id, name: 'Client B' })
    await expect(store.renameCanvasFolder(folder.id, 'Mine')).rejects.toThrow(/follows its project/)
    await expect(store.removeCanvasFolder(folder.id)).rejects.toThrow(/follows its project/)
  })

  it('keeps a removed project\'s folder while it holds a design, and drops it once empty', async () => {
    const { store, chat } = await fixture()
    const { project, folder } = await projectWithThread(store, 'Client')
    await store.saveCanvasDesign(design('d1'), by('t1'), place(chat.id, folder.id))
    await store.deleteProject(project.id)
    expect(await store.listCanvasFolders()).toContainEqual({ id: folder.id, name: 'Client', projectId: null })
    // It is the user's now: renamed and deleted by hand like any other.
    expect(await store.renameCanvasFolder(folder.id, 'Old client')).toBe(true)
    await store.moveCanvasDesign('d1', null)
    expect((await store.listCanvasFolders()).some((each) => each.id === folder.id)).toBe(false)
  })

  it('drops a removed project\'s empty folder at once, and gives existing projects folders on start', async () => {
    const { store, filename } = await fixture()
    const { project, folder } = await projectWithThread(store, 'Empty')
    await store.deleteProject(project.id)
    expect((await store.listCanvasFolders()).some((each) => each.id === folder.id)).toBe(false)

    // A store from before folders: the project has a thread and no folder until the store opens.
    const { project: older } = await projectWithThread(store, 'Older')
    store.db.prepare('DELETE FROM canvas_folders WHERE project_id = ?').run(older.id)
    store.close()
    const reopened = createSqliteStore({ filename })
    opened.push(reopened)
    expect(await reopened.canvasFolderOfProject(older.id)).toMatchObject({ name: 'Older' })
  })
})

describe('the move from frames to designs', () => {
  it('turns every frame into a design of one frame with its revisions, its undo state and its id', async () => {
    const { store, filename, chat } = await fixture()
    const { project, thread } = await projectWithThread(store, 'Manor')
    // The tables as migrations 020 and 021 left them, with three frames: one stepped back, one without a chat, one in a project's thread.
    asOlderManor(store.db, 21)
    store.db.exec(`DROP TABLE canvas_design_revisions; DROP TABLE canvas_designs; DROP TABLE canvas_folders;
      CREATE TABLE canvas_frames (id TEXT PRIMARY KEY, chat_id TEXT, created_at TEXT NOT NULL, removed_at TEXT, head_seq INTEGER);
      CREATE TABLE canvas_revisions (seq INTEGER PRIMARY KEY AUTOINCREMENT, frame_id TEXT NOT NULL, turn_id TEXT NOT NULL, agent_id TEXT NOT NULL,
        title TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, body TEXT NOT NULL, saved_at TEXT NOT NULL, UNIQUE(frame_id, turn_id));`)
    const tree = { roots: ['a'], layers: { a: { id: 'a', kind: 'text', text: 'Hi' } } }
    const frameBody = (word: string) => JSON.stringify({ style: `color: ${word}`, tree })
    store.db.prepare("INSERT INTO canvas_frames VALUES ('f1', ?, '2026-11-01T10:00:00.000Z', NULL, NULL)").run(chat.id)
    store.db.prepare("INSERT INTO canvas_frames VALUES ('loose', NULL, '2026-11-02T10:00:00.000Z', NULL, NULL)").run()
    store.db.prepare("INSERT INTO canvas_frames VALUES ('plan', ?, '2026-11-03T10:00:00.000Z', NULL, NULL)").run(thread.id)
    const revision = store.db.prepare('INSERT INTO canvas_revisions(frame_id, turn_id, agent_id, title, width, height, body, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    revision.run('f1', 't1', sage.id, 'Home', 400, 300, frameBody('red'), '2026-11-01T10:00:00.000Z')
    revision.run('f1', 't2', sage.id, 'Home v2', 640, 480, frameBody('blue'), '2026-11-01T11:00:00.000Z')
    revision.run('loose', 't1', '', 'Sketch', 320, 200, 'not json', '2026-11-02T10:00:00.000Z')
    revision.run('plan', 't1', sage.id, 'Plan', 400, 300, frameBody('green'), '2026-11-03T10:00:00.000Z')
    const stepped = Number(store.db.prepare("SELECT seq FROM canvas_revisions WHERE frame_id = 'f1' AND turn_id = 't1'").get()?.seq)
    store.db.prepare("UPDATE canvas_frames SET head_seq = ? WHERE id = 'f1'").run(stepped)
    store.close()

    const migrated = createSqliteStore({ filename })
    opened.push(migrated)
    expect(Number(migrated.db.prepare('PRAGMA user_version').get()?.user_version)).toBeGreaterThanOrEqual(22)
    // Both revisions came along, and the design still shows the one the user stepped back to.
    expect(revisions(migrated, 'f1')).toBe(2)
    const [summary] = await migrated.listCanvasDesigns(chat.id)
    expect(summary).toMatchObject({ id: 'f1', title: 'Home', revision: stepped, undo: false, redo: true, folderId: null })
    expect(JSON.parse(summary?.frames ?? '')).toEqual([{ id: 'f1', title: 'Home', x: 0, y: 0, width: 400, height: 300 }])
    expect(JSON.parse((await migrated.loadCanvasDesign('f1'))?.body ?? '')).toEqual({
      frames: [{ id: 'f1', title: 'Home', x: 0, y: 0, width: 400, height: 300, style: 'color: red', tree }],
    })
    expect(await migrated.stepCanvasDesign('f1', 'redo')).toBe(true)
    expect(JSON.parse((await migrated.loadCanvasDesign('f1'))?.body ?? '')).toMatchObject({ frames: [{ title: 'Home v2', width: 640, style: 'color: blue' }] })
    // A body that never read stays a frame without layers, and the frame without a chat stays without one.
    expect(await migrated.loadCanvasDesign('loose')).toMatchObject({ chatId: null, title: 'Sketch' })
    expect(JSON.parse((await migrated.loadCanvasDesign('loose'))?.body ?? '')).toEqual({ frames: [{ id: 'loose', title: 'Sketch', x: 0, y: 0, width: 320, height: 200, style: '', tree: null }] })
    // The frame from the project's thread sits in the project's folder, which the move made.
    const folder = await migrated.canvasFolderOfProject(project.id)
    expect(folder).toMatchObject({ name: 'Manor' })
    expect(await migrated.loadCanvasDesign('plan')).toMatchObject({ chatId: thread.id, folderId: folder?.id })
    expect(count(migrated, 'SELECT COUNT(*) AS count FROM canvas_folders')).toBe(1)
    expect(count(migrated, "SELECT COUNT(*) AS count FROM sqlite_master WHERE name IN ('canvas_frames', 'canvas_revisions')")).toBe(0)
  })
})
