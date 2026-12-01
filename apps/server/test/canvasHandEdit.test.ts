import { insertLayer, parseLayerTree, setLayerStyle, setLayerText, type CanvasLayerTree } from '@manor/canvas'
import type { ServerMessage } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { HAND_EDIT_AUTHOR, createHandFrame, removeHandFrame, saveHandEdit, useCanvasTool, type CanvasToolName } from '../src/canvasTool.js'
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
      { type: 'canvas_overview', frames: [expect.objectContaining({ id: frameId, chatId, undo: true })] },
    ])
    sent.length = 0
    await manor.handle({ ...message, requestId: 'r2' }, (reply) => sent.push(reply))
    expect(sent).toEqual([{ type: 'notice', kind: 'error', text: expect.stringContaining('changed since you opened it'), requestId: 'r2' }])
  })
})

describe('a frame the user draws by hand', () => {
  const EDITED = 'The user changed this frame by hand since the last agent write.'

  async function drawn(inChat: boolean) {
    const store = createSqliteStore({ filename: ':memory:', seed: true, agents: roster })
    const dm = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
    const chatId = inChat ? dm.id : null
    const frameId = await createHandFrame(store, chatId)
    const held = await store.loadCanvasFrame(chatId, frameId)
    if (held === undefined) throw new Error('no frame')
    const use = (tool: CanvasToolName, input: unknown, turnId = 'turn_1') => useCanvasTool(store, { chatId: dm.id, agentId: 'sage', turnId }, tool, input)
    return { store, dm, chatId, frameId, held, use }
  }

  it('starts empty as the user\'s own revision and reaches the agent\'s read_canvas with what was drawn', async () => {
    const { store, chatId, frameId, held, use } = await drawn(true)
    expect(held).toMatchObject({ title: 'Untitled', width: 1280, height: 800, agentId: HAND_EDIT_AUTHOR, undo: false })
    expect(await use('read_canvas', {})).toEqual({ frames: [expect.objectContaining({ frameId, title: 'Untitled', edited: EDITED })] })

    const { style, tree: empty } = JSON.parse(held.body) as { style: string; tree: unknown }
    const box = insertLayer(parseLayerTree(empty), null, { style: { position: 'absolute', left: '40px', top: '40px', width: '200px', height: '120px', 'background-color': 'gainsboro' }, name: 'Rectangle' })
    const label = insertLayer(box.tree, box.id, { style: { position: 'absolute', left: '8px', top: '8px', 'font-size': '16px' }, text: 'Hello' })
    await saveHandEdit(store, { chatId, frameId, editId: 'e1', baseRevision: held.revision, style, tree: label.tree, title: 'Sketch', width: 800, height: 600 })

    expect(await use('read_canvas', {})).toEqual({ frames: [expect.objectContaining({ frameId, title: 'Sketch', width: 800, height: 600, edited: EDITED })] })
    const read = await use('read_canvas', { frameId }) as { outline: string }
    expect(read).toMatchObject({ edited: EDITED })
    expect(read.outline).toContain(box.id)
    expect(read.outline).toContain('Hello')
    // Read in this turn, so the agent may build on what the user drew.
    await expect(use('edit_layers', { frameId, edits: [{ layerId: box.id, style: { 'border-radius': '8px' } }] })).resolves.toBeDefined()
  })

  it('passes a drawn layer through the allowlists, whatever the client sent with it', async () => {
    const { store, chatId, frameId, held } = await drawn(true)
    const { style, tree: empty } = JSON.parse(held.body) as { style: string; tree: unknown }
    const ellipse = insertLayer(parseLayerTree(empty), null, { style: { position: 'absolute', left: '10px', top: '10px', width: '80px', height: '80px', 'border-radius': '50%', 'background-color': 'gainsboro' }, name: 'Ellipse' })
    const layer = ellipse.tree.layers[ellipse.id]
    if (layer?.kind !== 'element') throw new Error('no layer')
    const tampered = { ...ellipse.tree, layers: { ...ellipse.tree.layers, [ellipse.id]: { ...layer, attrs: { ...layer.attrs, style: `${layer.attrs.style}; behavior: url(x.htc); background-image: url(https://x.test/a.png)`, onpointerdown: 'x()' } } } }
    await saveHandEdit(store, { chatId, frameId, editId: 'e1', baseRevision: held.revision, style, tree: tampered })
    const stored = parseLayerTree((JSON.parse((await store.loadCanvasFrame(chatId, frameId))?.body ?? '{}') as { tree: unknown }).tree)
    expect(stored.layers[ellipse.id]).toEqual({
      id: ellipse.id, kind: 'element', tag: 'div', children: [],
      attrs: { 'data-name': 'Ellipse', style: 'position: absolute; left: 10px; top: 10px; width: 80px; height: 80px; border-radius: 50%; background-color: gainsboro' },
    })
  })

  it('keeps a frame without a chat away from every chat\'s agent, and removes it by hand', async () => {
    const { store, frameId, use } = await drawn(false)
    expect(await use('read_canvas', {})).toEqual({ frames: [] })
    await expect(use('read_canvas', { frameId })).rejects.toThrow(`Frame ${frameId} is not on this canvas.`)
    const told: unknown[] = []
    expect(await removeHandFrame(store, null, frameId, (change) => told.push(change))).toBe(true)
    expect(told).toEqual([{ frames: [], first: false, all: [] }])
    expect(await removeHandFrame(store, null, frameId)).toBe(false)
  })

  it('answers the new frame before the lists and never asks for a reveal', async () => {
    const store = createSqliteStore({ filename: ':memory:', seed: true, agents: roster })
    const { id: chatId } = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
    const sent: ServerMessage[] = []
    const manor = new ManorService({
      store, agents: () => roster, setAgents: () => {}, mcpServers: () => [], setMcpServers: () => {},
      resolveDriver: () => createMockDriver({ deltaDelayMs: 0 }), ensureScratchDir: scratchFor,
      broadcast: (message) => sent.push(message),
    })
    await manor.handle({ type: 'create_canvas_frame', chatId, requestId: 'r1' }, (reply) => sent.push(reply))
    const frameId = sent[0]?.type === 'canvas_frame_created' ? sent[0].frameId : ''
    expect(sent).toEqual([
      { type: 'canvas_frame_created', chatId, frameId: expect.stringMatching(/.+/), requestId: 'r1' },
      { type: 'canvas_frames', chatId, frames: [expect.objectContaining({ id: frameId, title: 'Untitled' })] },
      { type: 'canvas_overview', frames: [expect.objectContaining({ id: frameId, chatId })] },
    ])
    sent.length = 0
    await manor.handle({ type: 'create_canvas_frame', chatId: null, requestId: 'r2' }, (reply) => sent.push(reply))
    expect(sent.map((message) => message.type)).toEqual(['canvas_frame_created', 'canvas_overview'])
    const loose = sent[0]?.type === 'canvas_frame_created' ? sent[0].frameId : ''
    sent.length = 0
    await manor.handle({ type: 'remove_canvas_frame', chatId: null, frameId: loose, requestId: 'r3' }, (reply) => sent.push(reply))
    expect(sent).toEqual([{ type: 'canvas_overview', frames: [expect.objectContaining({ id: frameId, chatId })] }, { type: 'ack', requestId: 'r3' }])
    sent.length = 0
    await manor.handle({ type: 'create_canvas_frame', chatId: 'gone', requestId: 'r4' }, (reply) => sent.push(reply))
    expect(sent).toEqual([{ type: 'notice', kind: 'error', text: expect.stringContaining('unknown chat'), requestId: 'r4' }])
  })
})
