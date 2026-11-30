import { parseLayerTree, setLayerStyle, setLayerText, type CanvasLayerTree } from '@manor/canvas'
import type { ServerMessage } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { HAND_EDIT_AUTHOR, saveHandEdit, useCanvasTool, type CanvasToolName } from '../src/canvasTool.js'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { ManorService } from '../src/service.js'
import { createSqliteStore } from '../src/stores/sqliteStore.js'
import { roster, scratchFor } from './helpers.js'

const card = { title: 'Card', width: 400, height: 300, html: '<div style="display: flex; gap: 8px"><p>Hello</p><p>World</p></div>' }

async function harness() {
  const store = createSqliteStore({ filename: ':memory:', seed: true, agents: roster })
  const { id: chatId } = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
  const use = (tool: CanvasToolName, input: unknown, turnId = 'turn_1') => useCanvasTool(store, { chatId, agentId: 'sage', turnId }, tool, input)
  const { frameId } = await use('write_frame', card) as { frameId: string }
  /** The frame as the editor holds it: its revision, style and parsed tree. */
  const open = async () => {
    const held = await store.loadCanvasFrame(chatId, frameId)
    if (held === undefined) throw new Error('no frame')
    const body = JSON.parse(held.body) as { style: string; tree: unknown }
    return { revision: held.revision, style: body.style, tree: parseLayerTree(body.tree) }
  }
  const save = (editId: string, baseRevision: number, tree: CanvasLayerTree | unknown, style = '') =>
    saveHandEdit(store, { chatId, frameId, editId, baseRevision, style, tree })
  const count = () => Number(store.db.prepare('SELECT COUNT(*) AS count FROM canvas_revisions WHERE frame_id = ?').get(frameId)?.count)
  return { store, chatId, frameId, use, open, save, count }
}

const firstText = (tree: CanvasLayerTree) => Object.values(tree.layers).find((layer) => layer.kind === 'text')?.id ?? ''
const rootOf = (tree: CanvasLayerTree) => tree.roots[0] ?? ''

describe('hand edits on the canvas', () => {
  it('keeps one revision per editor opening, however often it saves', async () => {
    const { open, save, count, store, chatId } = await harness()
    const opened = await open()
    let tree = opened.tree
    let base = opened.revision
    for (const word of ['A', 'Ab', 'Abc']) {
      tree = setLayerText(tree, firstText(tree), word)
      base = await save('edit-1', base, tree)
    }
    expect(count()).toBe(2)
    const [listed] = await store.listCanvasFrames(chatId)
    expect(listed).toMatchObject({ revision: base, agentId: HAND_EDIT_AUTHOR, undo: true, redo: false })
    expect((await open()).tree.layers[firstText(tree)]).toEqual({ id: firstText(tree), kind: 'text', text: 'Abc' })

    // The next opening is the next revision, and the panel's Undo steps back over the whole stretch.
    await save('edit-2', base, setLayerText(tree, firstText(tree), 'Next'))
    expect(count()).toBe(3)
    expect(await store.stepCanvasFrame(chatId, listed?.id ?? '', 'undo')).toBe(true)
    expect((await open()).tree.layers[firstText(tree)]).toMatchObject({ text: 'Abc' })
  })

  it('refuses a save on a revision the editor did not see', async () => {
    const { open, save, use, frameId } = await harness()
    const opened = await open()
    await use('edit_layers', { frameId, edits: [{ layerId: firstText(opened.tree), text: 'Agent' }] }, 'turn_2')
    await expect(save('edit-1', opened.revision, setLayerText(opened.tree, firstText(opened.tree), 'Mine'))).rejects.toThrow('changed since you opened it')
    expect((await open()).tree.layers[firstText(opened.tree)]).toMatchObject({ text: 'Agent' })
  })

  it('passes what the user typed through the allowlists before it is stored', async () => {
    const { open, save } = await harness()
    const opened = await open()
    const root = opened.tree.layers[rootOf(opened.tree)]
    if (root?.kind !== 'element') throw new Error('no root')
    // A client that skipped the editor's own checks.
    const tree = { ...opened.tree, layers: { ...opened.tree.layers, [root.id]: { ...root, attrs: { style: 'padding: 12px; transition: all 1s; background: url(https://x.test/a.png)', onclick: 'x()' } } } }
    await save('edit-1', opened.revision, tree, 'background: white; animation: spin 1s')
    const stored = await open()
    expect(stored.tree.layers[root.id]).toMatchObject({ attrs: { style: 'padding: 12px' } })
    expect(stored.style).toBe('background: white')
    await expect(save('edit-2', stored.revision, { roots: ['missing'], layers: {} })).rejects.toThrow('The edited frame was not saved: Layer missing does not exist.')
  })

  it('tells the agent the user changed the frame and makes it read before it writes', async () => {
    const { open, save, use, frameId } = await harness()
    const opened = await open()
    await save('edit-1', opened.revision, setLayerStyle(opened.tree, rootOf(opened.tree), { padding: '24px' }).tree)

    await expect(use('edit_layers', { frameId, edits: [{ layerId: rootOf(opened.tree), style: { padding: '0' } }] }, 'turn_2'))
      .rejects.toThrow(`The user changed frame ${frameId} by hand. Read it with read_canvas before you change it.`)
    const edited = 'The user changed this frame by hand since the last agent write.'
    expect(await use('read_canvas', {}, 'turn_2')).toEqual({ frames: [expect.objectContaining({ frameId, edited })] })
    const read = await use('read_canvas', { frameId }, 'turn_2')
    expect(read).toMatchObject({ edited, outline: expect.stringContaining('padding: 24px') })
    // Read in this turn, so the write goes through and the frame is the agent's again.
    await use('edit_layers', { frameId, edits: [{ layerId: rootOf(opened.tree), style: { gap: '4px' } }] }, 'turn_2')
    expect(await use('read_canvas', { frameId }, 'turn_3')).not.toHaveProperty('edited')
  })

  it('forgets an earlier read once the user edits again', async () => {
    const { open, save, use, frameId } = await harness()
    const opened = await open()
    const first = await save('edit-1', opened.revision, setLayerText(opened.tree, firstText(opened.tree), 'One'))
    await use('read_canvas', { frameId }, 'turn_2')
    await save('edit-1', first, setLayerText(opened.tree, firstText(opened.tree), 'Two'))
    await expect(use('write_frame', { ...card, frameId }, 'turn_2')).rejects.toThrow('by hand')
  })

  it('keeps a hand-edited frame from being removed unread', async () => {
    const { open, save, use, frameId } = await harness()
    const opened = await open()
    await save('edit-1', opened.revision, setLayerText(opened.tree, firstText(opened.tree), 'Mine'))
    await expect(use('remove_frame', { frameId }, 'turn_2')).rejects.toThrow('by hand')
    await use('read_canvas', { frameId }, 'turn_2')
    expect(await use('remove_frame', { frameId }, 'turn_2')).toEqual({ removed: true })
  })

  it('refuses a cleaned tree that no longer fits a stored one', async () => {
    const { open, save } = await harness()
    const opened = await open()
    const root = opened.tree.layers[rootOf(opened.tree)]
    if (root?.kind !== 'element') throw new Error('no root')
    // Within the limit as sent; each custom property name grows when the allowlists scope it.
    const style = Array.from({ length: 700 }, (_, index) => `--a${index}: 1`).join(';').slice(0, 7990)
    const tree = { ...opened.tree, layers: { ...opened.tree.layers, [root.id]: { ...root, attrs: { style } } } }
    await expect(save('edit-1', opened.revision, tree)).rejects.toThrow('The edited frame was not saved')
  })
})

describe('hand edits through the service', () => {
  it('answers the saved revision before every client hears the list, and a refusal as a notice', async () => {
    const store = createSqliteStore({ filename: ':memory:', seed: true, agents: roster })
    const { id: chatId } = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
    const sent: ServerMessage[] = []
    const manor = new ManorService({
      store, agents: () => roster, setAgents: () => {}, mcpServers: () => [], setMcpServers: () => {},
      resolveDriver: () => createMockDriver({ deltaDelayMs: 0 }), ensureScratchDir: scratchFor,
      broadcast: (message) => sent.push(message),
    })
    const { frameId } = await manor.useCanvasTool({ chatId, agentId: 'sage', turnId: 'turn_1' }, 'write_frame', card) as { frameId: string }
    const [summary] = await store.listCanvasFrames(chatId)
    const held = await store.loadCanvasFrame(chatId, frameId)
    const tree = (JSON.parse(held?.body ?? '{}') as { tree: unknown }).tree
    sent.length = 0
    const message = { type: 'save_canvas_frame' as const, chatId, frameId, editId: 'e1', baseRevision: summary?.revision ?? 0, style: '', tree, requestId: 'r1' }
    await manor.handle(message, (reply) => sent.push(reply))
    expect(sent).toEqual([
      { type: 'canvas_frame_saved', chatId, frameId, revision: expect.any(Number), requestId: 'r1' },
      { type: 'canvas_frames', chatId, frames: [expect.objectContaining({ id: frameId, undo: true })] },
    ])
    sent.length = 0
    await manor.handle({ ...message, requestId: 'r2' }, (reply) => sent.push(reply))
    expect(sent).toEqual([{ type: 'notice', kind: 'error', text: expect.stringContaining('changed since you opened it'), requestId: 'r2' }])
  })
})
