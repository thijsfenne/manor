import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSqliteStore } from '../src/stores/sqliteStore.js'
import { sage } from './helpers.js'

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
  const store = createSqliteStore({ filename, seed: true, agents: [sage] })
  opened.push(store)
  const chat = await store.createChat({ kind: 'dm', memberIds: [sage.id] })
  return { store, filename, chat }
}

const frame = (id: string, body = '{}') => ({ id, title: `Frame ${id}`, width: 400, height: 300, body })
const by = (turnId: string) => ({ turnId, agentId: sage.id })
const revisions = (store: Awaited<ReturnType<typeof fixture>>['store'], frameId: string) =>
  Number(store.db.prepare('SELECT COUNT(*) AS count FROM canvas_revisions WHERE frame_id = ?').get(frameId)?.count)

describe('canvas frames in SQLite', () => {
  it('loads what it saved, replaces within a turn and adds a revision per later turn', async () => {
    const { store, chat } = await fixture()
    await store.saveCanvasFrame(chat.id, frame('f1', 'one'), by('t1'))
    expect(await store.loadCanvasFrame(chat.id, 'f1')).toMatchObject({ id: 'f1', title: 'Frame f1', width: 400, height: 300, agentId: sage.id, body: 'one' })
    await store.saveCanvasFrame(chat.id, frame('f1', 'two'), by('t1'))
    expect(revisions(store, 'f1')).toBe(1)
    expect((await store.loadCanvasFrame(chat.id, 'f1'))?.body).toBe('two')
    await store.saveCanvasFrame(chat.id, frame('f1', 'three'), by('t2'))
    expect(revisions(store, 'f1')).toBe(2)
    expect((await store.loadCanvasFrame(chat.id, 'f1'))?.body).toBe('three')
    // The earlier turn saving again still becomes the current state.
    await store.saveCanvasFrame(chat.id, frame('f1', 'four'), by('t1'))
    expect((await store.loadCanvasFrame(chat.id, 'f1'))?.body).toBe('four')
  })

  it('raises the revision with a second save in the same turn', async () => {
    const { store, chat } = await fixture()
    await store.saveCanvasFrame(chat.id, frame('f1', 'one'), by('t1'))
    const [first] = await store.listCanvasFrames(chat.id)
    await store.saveCanvasFrame(chat.id, frame('f1', 'two'), by('t1'))
    const [second] = await store.listCanvasFrames(chat.id)
    expect(second?.revision).toBeGreaterThan(first?.revision ?? Infinity)
    expect((await store.loadCanvasFrame(chat.id, 'f1'))?.revision).toBe(second?.revision)
  })

  it('keeps the newest 20 revisions of a frame', async () => {
    const { store, chat } = await fixture()
    for (let turn = 1; turn <= 22; turn += 1) await store.saveCanvasFrame(chat.id, frame('f1', `turn ${turn}`), by(`t${turn}`))
    expect(revisions(store, 'f1')).toBe(20)
    expect((await store.loadCanvasFrame(chat.id, 'f1'))?.body).toBe('turn 22')
  })

  it('refuses a new frame beyond 30 live ones', async () => {
    const { store, chat } = await fixture()
    for (let index = 0; index < 30; index += 1) await store.saveCanvasFrame(chat.id, frame(`f${index}`), by('t1'))
    await expect(store.saveCanvasFrame(chat.id, frame('extra'), by('t1'))).rejects.toThrow('This canvas already holds 30 frames. Remove one first.')
    await store.saveCanvasFrame(chat.id, frame('f0', 'again'), by('t2'))
    await store.removeCanvasFrame(chat.id, 'f0')
    await store.saveCanvasFrame(chat.id, frame('extra'), by('t2'))
    expect((await store.listCanvasFrames(chat.id)).map((summary) => summary.id)).toEqual([...Array.from({ length: 29 }, (_, index) => `f${index + 1}`), 'extra'])
  })

  it('keeps a frame inside its own chat', async () => {
    const { store, chat } = await fixture()
    const project = await store.createProject('Client')
    const other = await store.createChat({ kind: 'project', projectId: project.id, mode: 'single' })
    await store.saveCanvasFrame(chat.id, frame('f1', 'mine'), by('t1'))
    expect(await store.loadCanvasFrame(other.id, 'f1')).toBeUndefined()
    await expect(store.saveCanvasFrame(other.id, frame('f1', 'theirs'), by('t2'))).rejects.toThrow('Frame f1 is not on this canvas.')
    expect(await store.removeCanvasFrame(other.id, 'f1')).toBe(false)
    expect((await store.loadCanvasFrame(chat.id, 'f1'))?.body).toBe('mine')
  })

  it('hides a removed frame, refuses to save over it and keeps only the newest 10 removed', async () => {
    const { store, chat } = await fixture()
    await store.saveCanvasFrame(chat.id, frame('f1'), by('t1'))
    expect(await store.removeCanvasFrame(chat.id, 'f1')).toBe(true)
    expect(await store.removeCanvasFrame(chat.id, 'f1')).toBe(false)
    expect(await store.listCanvasFrames(chat.id)).toEqual([])
    expect(await store.loadCanvasFrame(chat.id, 'f1')).toBeUndefined()
    expect(revisions(store, 'f1')).toBe(1)
    await expect(store.saveCanvasFrame(chat.id, frame('f1'), by('t2'))).rejects.toThrow('Frame f1 is not on this canvas.')
    for (let index = 2; index <= 12; index += 1) {
      await store.saveCanvasFrame(chat.id, frame(`f${index}`), by('t1'))
      await store.removeCanvasFrame(chat.id, `f${index}`)
    }
    expect(store.db.prepare('SELECT COUNT(*) AS count FROM canvas_frames').get()?.count).toBe(10)
    expect(await store.removeCanvasFrame(chat.id, 'never')).toBe(false)
    expect(store.db.prepare('SELECT COUNT(*) AS count FROM canvas_frames').get()?.count).toBe(10)
  })

  it('walks the revisions with undo and redo', async () => {
    const { store, chat } = await fixture()
    for (const turn of ['t1', 't2', 't3']) await store.saveCanvasFrame(chat.id, frame('f1', turn), by(turn))
    const shown = async () => {
      const [summary] = await store.listCanvasFrames(chat.id)
      return { body: (await store.loadCanvasFrame(chat.id, 'f1'))?.body, undo: summary?.undo, redo: summary?.redo }
    }
    expect(await shown()).toEqual({ body: 't3', undo: true, redo: false })
    expect(await store.stepCanvasFrame(chat.id, 'f1', 'redo')).toBe(false)
    expect(await store.stepCanvasFrame(chat.id, 'f1', 'undo')).toBe(true)
    expect(await shown()).toEqual({ body: 't2', undo: true, redo: true })
    expect(await store.stepCanvasFrame(chat.id, 'f1', 'undo')).toBe(true)
    expect(await shown()).toEqual({ body: 't1', undo: false, redo: true })
    expect(await store.stepCanvasFrame(chat.id, 'f1', 'undo')).toBe(false)
    expect(await store.stepCanvasFrame(chat.id, 'f1', 'redo')).toBe(true)
    expect(await store.stepCanvasFrame(chat.id, 'f1', 'redo')).toBe(true)
    expect(await shown()).toEqual({ body: 't3', undo: true, redo: false })
    expect(store.db.prepare('SELECT head_seq FROM canvas_frames WHERE id = ?').get('f1')?.head_seq).toBeNull()
  })

  it('drops the undone revisions with the next save', async () => {
    const { store, chat } = await fixture()
    for (const turn of ['t1', 't2', 't3']) await store.saveCanvasFrame(chat.id, frame('f1', turn), by(turn))
    await store.stepCanvasFrame(chat.id, 'f1', 'undo')
    await store.stepCanvasFrame(chat.id, 'f1', 'undo')
    await store.saveCanvasFrame(chat.id, frame('f1', 't4'), by('t4'))
    expect(revisions(store, 'f1')).toBe(2)
    expect(await store.listCanvasFrames(chat.id)).toEqual([expect.objectContaining({ undo: true, redo: false })])
    expect((await store.loadCanvasFrame(chat.id, 'f1'))?.body).toBe('t4')
    expect(await store.stepCanvasFrame(chat.id, 'f1', 'undo')).toBe(true)
    expect((await store.loadCanvasFrame(chat.id, 'f1'))?.body).toBe('t1')
  })

  it('steps only a live frame of its own chat', async () => {
    const { store, chat } = await fixture()
    const project = await store.createProject('Client')
    const other = await store.createChat({ kind: 'project', projectId: project.id, mode: 'single' })
    await store.saveCanvasFrame(chat.id, frame('f1', 'one'), by('t1'))
    await store.saveCanvasFrame(chat.id, frame('f1', 'two'), by('t2'))
    expect(await store.stepCanvasFrame(other.id, 'f1', 'undo')).toBe(false)
    expect(await store.stepCanvasFrame(chat.id, 'never', 'undo')).toBe(false)
    await store.removeCanvasFrame(chat.id, 'f1')
    expect(await store.stepCanvasFrame(chat.id, 'f1', 'undo')).toBe(false)
    expect(store.db.prepare('SELECT head_seq FROM canvas_frames WHERE id = ?').get('f1')?.head_seq).toBeNull()
  })

  it('refuses a save for a chat that is gone', async () => {
    const { store, chat } = await fixture()
    await store.deleteChat(chat.id)
    await expect(store.saveCanvasFrame(chat.id, frame('f1'), by('t1'))).rejects.toThrow('unknown chat')
    expect(store.db.prepare('SELECT COUNT(*) AS count FROM canvas_frames').get()?.count).toBe(0)
  })

  it('deletes frames and revisions with the chat', async () => {
    const { store, chat } = await fixture()
    await store.saveCanvasFrame(chat.id, frame('f1'), by('t1'))
    await store.saveCanvasFrame(chat.id, frame('f2'), by('t1'))
    await store.removeCanvasFrame(chat.id, 'f2')
    await store.deleteChat(chat.id)
    expect(store.db.prepare('SELECT COUNT(*) AS count FROM canvas_frames').get()?.count).toBe(0)
    expect(store.db.prepare('SELECT COUNT(*) AS count FROM canvas_revisions').get()?.count).toBe(0)
  })

  it('keeps a frame when the store is closed and opened again', async () => {
    const { store, filename, chat } = await fixture()
    await store.saveCanvasFrame(chat.id, frame('f1', 'kept'), by('t1'))
    store.close()
    const reopened = createSqliteStore({ filename })
    opened.push(reopened)
    expect(await reopened.listCanvasFrames(chat.id)).toEqual([expect.objectContaining({ id: 'f1', title: 'Frame f1' })])
    expect((await reopened.loadCanvasFrame(chat.id, 'f1'))?.body).toBe('kept')
  })

  it('holds a frame without a chat apart from every chat, through a restart', async () => {
    const { store, filename, chat } = await fixture()
    await store.saveCanvasFrame(null, frame('loose', 'one'), by('t1'))
    await store.saveCanvasFrame(chat.id, frame('f1', 'mine'), by('t1'))
    expect((await store.listCanvasFrames(null)).map((summary) => summary.id)).toEqual(['loose'])
    expect((await store.listCanvasFrames(chat.id)).map((summary) => summary.id)).toEqual(['f1'])
    expect(await store.loadCanvasFrame(chat.id, 'loose')).toBeUndefined()
    expect(await store.loadCanvasFrame(null, 'f1')).toBeUndefined()
    await expect(store.saveCanvasFrame(chat.id, frame('loose', 'theirs'), by('t2'))).rejects.toThrow('Frame loose is not on this canvas.')
    expect(await store.removeCanvasFrame(chat.id, 'loose')).toBe(false)

    await store.saveCanvasFrame(null, frame('loose', 'two'), by('t2'))
    expect(await store.stepCanvasFrame(chat.id, 'loose', 'undo')).toBe(false)
    expect(await store.stepCanvasFrame(null, 'loose', 'undo')).toBe(true)
    expect((await store.loadCanvasFrame(null, 'loose'))?.body).toBe('one')

    await store.deleteChat(chat.id)
    store.close()
    const reopened = createSqliteStore({ filename })
    opened.push(reopened)
    expect(await reopened.listAllCanvasFrames()).toEqual([expect.objectContaining({ id: 'loose', chatId: null, undo: false, redo: true })])
    expect(await reopened.removeCanvasFrame(null, 'loose')).toBe(true)
    expect(await reopened.listAllCanvasFrames()).toEqual([])
  })

  it('lists every live frame with its chat, newest first', async () => {
    const { store, chat } = await fixture()
    await store.saveCanvasFrame(chat.id, frame('first'), by('t1'))
    await store.saveCanvasFrame(null, frame('second'), by('t1'))
    await store.saveCanvasFrame(chat.id, frame('third'), by('t1'))
    await store.saveCanvasFrame(chat.id, frame('gone'), by('t1'))
    await store.removeCanvasFrame(chat.id, 'gone')
    expect((await store.listAllCanvasFrames()).map(({ id, chatId }) => ({ id, chatId }))).toEqual([
      { id: 'third', chatId: chat.id }, { id: 'second', chatId: null }, { id: 'first', chatId: chat.id },
    ])
  })

  it('holds more frames without a chat than one chat may, up to their own limit', async () => {
    const { store } = await fixture()
    for (let index = 0; index < 200; index += 1) await store.saveCanvasFrame(null, frame(`f${index}`), by('t1'))
    expect(await store.listCanvasFrames(null)).toHaveLength(200)
    await expect(store.saveCanvasFrame(null, frame('over'), by('t1'))).rejects.toThrow(/200/)
    // A frame that is already there still saves, and a removed one frees its place.
    await store.saveCanvasFrame(null, frame('f0', 'again'), by('t2'))
    await store.removeCanvasFrame(null, 'f1')
    await store.saveCanvasFrame(null, frame('over'), by('t1'))
    expect(await store.listCanvasFrames(null)).toHaveLength(200)
  })

  it('keeps the frames of a store from before a frame could go without a chat', async () => {
    const { store, filename, chat } = await fixture()
    await store.saveCanvasFrame(chat.id, frame('f1', 'one'), by('t1'))
    await store.saveCanvasFrame(chat.id, frame('f2', 'two'), by('t1'))
    await store.saveCanvasFrame(chat.id, frame('f1', 'three'), by('t2'))
    await store.stepCanvasFrame(chat.id, 'f1', 'undo')
    // The table as migration 020 made it.
    store.db.exec(`ALTER TABLE canvas_frames RENAME TO held;
      CREATE TABLE canvas_frames (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, created_at TEXT NOT NULL, removed_at TEXT, head_seq INTEGER);
      INSERT INTO canvas_frames SELECT id, chat_id, created_at, removed_at, head_seq FROM held ORDER BY rowid;
      DROP TABLE held;
      PRAGMA user_version = 20`)
    store.close()
    const migrated = createSqliteStore({ filename })
    opened.push(migrated)
    expect((await migrated.listCanvasFrames(chat.id)).map(({ id, redo }) => ({ id, redo }))).toEqual([{ id: 'f1', redo: true }, { id: 'f2', redo: false }])
    expect((await migrated.loadCanvasFrame(chat.id, 'f1'))?.body).toBe('one')
    await migrated.saveCanvasFrame(null, frame('loose'), by('t1'))
    expect((await migrated.listAllCanvasFrames()).map((summary) => summary.id)).toEqual(['loose', 'f2', 'f1'])
  })
})
