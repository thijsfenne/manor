import { insertLayer, parseDesignBody, setLayerStyle, setLayerText, type CanvasDesignFrame, type CanvasLayerTree } from '@manor/canvas'
import type { ServerMessage } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { HAND_EDIT_AUTHOR, createHandDesign, removeHandDesign, saveHandEdit, useCanvasTool, type CanvasToolName } from '../src/canvasTool.js'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { ManorService } from '../src/service.js'
import { createSqliteStore } from '../src/stores/sqliteStore.js'
import { roster, scratchFor } from './helpers.js'

const card = { title: 'Card', width: 400, height: 300, html: '<div style="display: flex; gap: 8px"><p>Hello</p><p>World</p></div>' }
type Store = ReturnType<typeof createSqliteStore>

/** A design as the editor holds it: its revision and its frames. */
async function openDesign(store: Store, designId: string) {
  const held = await store.loadCanvasDesign(designId)
  if (held === undefined) throw new Error('no design')
  return { revision: held.revision, frames: parseDesignBody(JSON.parse(held.body)).frames }
}

async function harness() {
  const store = createSqliteStore({ filename: ':memory:', seed: true, bots: roster })
  const { id: chatId } = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
  const use = (tool: CanvasToolName, input: unknown, turnId = 'turn_1') => useCanvasTool(store, { chatId, botId: 'sage', turnId }, tool, input)
  const { designId, frameId } = await use('write_frame', card) as { designId: string; frameId: string }
  /** The one frame, as the editor holds it. */
  const open = async () => {
    const { revision, frames: [frame] } = await openDesign(store, designId)
    if (frame === undefined) throw new Error('no frame')
    return { revision, frame, tree: frame.tree, style: frame.style }
  }
  /** Saves the one frame with a new tree and, optionally, other fields. */
  const save = async (editId: string, baseRevision: number, tree: CanvasLayerTree | unknown, fields: Partial<CanvasDesignFrame> = {}) => {
    const { frame } = await open()
    return saveHandEdit(store, { designId, editId, baseRevision, frames: [{ ...frame, tree, ...fields }] })
  }
  const count = () => Number(store.db.prepare('SELECT COUNT(*) AS count FROM canvas_design_revisions WHERE design_id = ?').get(designId)?.count)
  return { store, chatId, designId, frameId, use, open, save, count }
}

const firstText = (tree: CanvasLayerTree) => Object.values(tree.layers).find((layer) => layer.kind === 'text')?.id ?? ''
const rootOf = (tree: CanvasLayerTree) => tree.roots[0] ?? ''

describe('hand edits on the canvas', () => {
  it('keeps one revision per editor opening, however often it saves', async () => {
    const { open, save, count, store, chatId, designId } = await harness()
    const opened = await open()
    let tree = opened.tree
    let base = opened.revision
    for (const word of ['A', 'Ab', 'Abc']) {
      tree = setLayerText(tree, firstText(tree), word)
      base = await save('edit-1', base, tree)
    }
    expect(count()).toBe(2)
    const [listed] = await store.listCanvasDesigns(chatId)
    expect(listed).toMatchObject({ revision: base, botId: HAND_EDIT_AUTHOR, undo: true, redo: false })
    expect((await open()).tree.layers[firstText(tree)]).toEqual({ id: firstText(tree), kind: 'text', text: 'Abc' })

    // The next opening is the next revision, and the panel's Undo steps back over the whole stretch.
    await save('edit-2', base, setLayerText(tree, firstText(tree), 'Next'))
    expect(count()).toBe(3)
    expect(await store.stepCanvasDesign(designId, 'undo')).toBe(true)
    expect((await open()).tree.layers[firstText(tree)]).toMatchObject({ text: 'Abc' })
  })

  it('takes a save again whose answer was lost, and still refuses one over a change made elsewhere', async () => {
    const { open, save, count, use, designId, frameId } = await harness()
    const { revision, tree } = await open()
    const word = (text: string) => setLayerText(tree, firstText(tree), text)
    const landed = await save('edit-1', revision, word('A'))
    // The connection dropped before the answer, so the editor still stands on the revision it opened.
    expect(await save('edit-1', revision, word('Ab'))).toBeGreaterThan(landed)
    expect(count()).toBe(2)
    expect((await open()).tree.layers[firstText(tree)]).toMatchObject({ text: 'Ab' })

    await expect(save('edit-2', revision, word('Other'))).rejects.toThrow('changed since you opened it')
    await use('read_canvas', { designId }, 'turn_2')
    await use('write_frame', { ...card, designId, frameId }, 'turn_2')
    await expect(save('edit-1', revision, word('Abc'))).rejects.toThrow('changed since you opened it')
  })

  it('stores a frame drawn beside the first and the places the user moved them to', async () => {
    const { open, store, designId } = await harness()
    const { revision, frame } = await open()
    const added = { id: 'added', title: 'Frame 2', x: 600, y: 40, width: 320, height: 200, style: 'background-color: white', tree: { roots: [], layers: {} } }
    await saveHandEdit(store, { designId, editId: 'e1', baseRevision: revision, frames: [{ ...frame, x: -50, title: '  ' }, added] })
    const stored = await openDesign(store, designId)
    expect(stored.frames.map(({ id, title, x, y }) => ({ id, title, x, y }))).toEqual([
      { id: frame.id, title: 'Frame', x: -50, y: 0 },
      { id: 'added', title: 'Frame 2', x: 600, y: 40 },
    ])
    const [listed] = await store.listCanvasDesigns((await store.loadCanvasDesign(designId))?.chatId ?? '')
    expect(JSON.parse(listed?.frames ?? '[]')).toHaveLength(2)
  })

  it('stores the canvas colour with a hand edit, keeps it through a bot edit and drops it when taken away', async () => {
    const { open, store, designId, use } = await harness()
    const { revision, frame, tree } = await open()
    const base = await saveHandEdit(store, { designId, editId: 'e1', baseRevision: revision, frames: [frame], background: '#123ABC' })
    expect(JSON.parse((await store.loadCanvasDesign(designId))?.body ?? '{}').background).toBe('#123abc')
    await use('read_canvas', { designId }, 'turn_2')
    await use('edit_layers', { designId, edits: [{ layerId: firstText(tree), text: 'Agent' }] }, 'turn_2')
    expect(JSON.parse((await store.loadCanvasDesign(designId))?.body ?? '{}').background).toBe('#123abc')
    const after = await open()
    expect(after.revision).not.toBe(base)
    await saveHandEdit(store, { designId, editId: 'e2', baseRevision: after.revision, frames: [after.frame] })
    expect(JSON.parse((await store.loadCanvasDesign(designId))?.body ?? '{}')).not.toHaveProperty('background')
    await expect(saveHandEdit(store, { designId, editId: 'e3', baseRevision: (await open()).revision, frames: [after.frame], background: 'url(x)' }))
      .rejects.toThrow('not a #rrggbb colour')
  })

  it('refuses a save on a revision the editor did not see', async () => {
    const { open, save, use, designId } = await harness()
    const opened = await open()
    await use('edit_layers', { designId, edits: [{ layerId: firstText(opened.tree), text: 'Agent' }] }, 'turn_2')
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
    await save('edit-1', opened.revision, tree, { style: 'background: white; animation: spin 1s' })
    const stored = await open()
    expect(stored.tree.layers[root.id]).toMatchObject({ attrs: { style: 'padding: 12px' } })
    expect(stored.style).toBe('background: white')
    await expect(save('edit-2', stored.revision, { roots: ['missing'], layers: {} })).rejects.toThrow('The edited design was not saved: Layer missing does not exist.')
  })

  it('tells the bot the user changed the design and makes it read before it writes', async () => {
    const { open, save, use, designId } = await harness()
    const opened = await open()
    await save('edit-1', opened.revision, setLayerStyle(opened.tree, rootOf(opened.tree), { padding: '24px' }).tree)

    await expect(use('edit_layers', { designId, edits: [{ layerId: rootOf(opened.tree), style: { padding: '0' } }] }, 'turn_2'))
      .rejects.toThrow(`The user changed design ${designId} by hand. Read it with read_canvas before you change it.`)
    const edited = 'The user changed this design by hand since the last bot write.'
    expect(await use('read_canvas', {}, 'turn_2')).toEqual({ designs: [expect.objectContaining({ designId, edited })], folders: [] })
    const read = await use('read_canvas', { designId }, 'turn_2')
    expect(read).toMatchObject({ edited, frames: [{ outline: expect.stringContaining('padding: 24px') }] })
    // Read in this turn, so the write goes through and the design is the bot's again.
    await use('edit_layers', { designId, edits: [{ layerId: rootOf(opened.tree), style: { gap: '4px' } }] }, 'turn_2')
    expect(await use('read_canvas', { designId }, 'turn_3')).not.toHaveProperty('edited')
  })

  it('forgets an earlier read once the user edits again', async () => {
    const { open, save, use, designId } = await harness()
    const opened = await open()
    const first = await save('edit-1', opened.revision, setLayerText(opened.tree, firstText(opened.tree), 'One'))
    await use('read_canvas', { designId }, 'turn_2')
    await save('edit-1', first, setLayerText(opened.tree, firstText(opened.tree), 'Two'))
    await expect(use('write_frame', { ...card, designId }, 'turn_2')).rejects.toThrow('by hand')
  })

  it('keeps a hand-edited design from being removed unread', async () => {
    const { open, save, use, designId } = await harness()
    const opened = await open()
    await save('edit-1', opened.revision, setLayerText(opened.tree, firstText(opened.tree), 'Mine'))
    await expect(use('remove_frame', { designId }, 'turn_2')).rejects.toThrow('by hand')
    await use('read_canvas', { designId }, 'turn_2')
    expect(await use('remove_frame', { designId }, 'turn_2')).toEqual({ removed: 'design', designId })
  })

  it('refuses a cleaned tree that no longer fits a stored one', async () => {
    const { open, save } = await harness()
    const opened = await open()
    const root = opened.tree.layers[rootOf(opened.tree)]
    if (root?.kind !== 'element') throw new Error('no root')
    // Within the limit as sent; each custom property name grows when the allowlists scope it.
    const style = Array.from({ length: 700 }, (_, index) => `--a${index}: 1`).join(';').slice(0, 7990)
    const tree = { ...opened.tree, layers: { ...opened.tree.layers, [root.id]: { ...root, attrs: { style } } } }
    await expect(save('edit-1', opened.revision, tree)).rejects.toThrow('The edited design was not saved')
  })
})

describe('hand edits through the service', () => {
  it('answers the saved revision before every client hears the list, and a refusal as a notice', async () => {
    const store = createSqliteStore({ filename: ':memory:', seed: true, bots: roster })
    const { id: chatId } = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
    const sent: ServerMessage[] = []
    const manor = new ManorService({
      store, bots: () => roster, setBots: () => {}, mcpServers: () => [], setMcpServers: () => {},
      resolveDriver: () => createMockDriver({ deltaDelayMs: 0 }), ensureScratchDir: scratchFor,
      broadcast: (message) => sent.push(message),
    })
    const { designId } = await manor.useCanvasTool({ chatId, botId: 'sage', turnId: 'turn_1' }, 'write_frame', card) as { designId: string }
    const { revision, frames } = await openDesign(store, designId)
    sent.length = 0
    const message = { type: 'save_canvas_design' as const, designId, editId: 'e1', baseRevision: revision, frames: [...frames], requestId: 'r1' }
    await manor.handle(message, (reply) => sent.push(reply))
    expect(sent).toEqual([
      { type: 'canvas_design_saved', designId, revision: expect.any(Number), requestId: 'r1' },
      { type: 'canvas_designs', chatId, designs: [expect.objectContaining({ id: designId, undo: true })] },
      { type: 'canvas_overview', designs: [expect.objectContaining({ id: designId, chatId, undo: true })], folders: [] },
    ])
    sent.length = 0
    await manor.handle({ ...message, editId: 'e2', requestId: 'r2' }, (reply) => sent.push(reply))
    expect(sent).toEqual([{ type: 'notice', kind: 'error', text: expect.stringContaining('changed since you opened it'), requestId: 'r2' }])
  })
})

describe('a design the user starts by hand', () => {
  const EDITED = 'The user changed this design by hand since the last bot write.'

  async function drawn(inChat: boolean, folderId?: string | null) {
    const store = createSqliteStore({ filename: ':memory:', seed: true, bots: roster })
    const dm = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
    const chatId = inChat ? dm.id : null
    const designId = await createHandDesign(store, chatId, folderId)
    const held = await openDesign(store, designId)
    const use = (tool: CanvasToolName, input: unknown, turnId = 'turn_1') => useCanvasTool(store, { chatId: dm.id, botId: 'sage', turnId }, tool, input)
    return { store, dm, chatId, designId, held, use }
  }

  it('starts with one empty frame as the user\'s own revision and reaches the bot with what was drawn', async () => {
    const { store, designId, held, use } = await drawn(true)
    expect(await store.loadCanvasDesign(designId)).toMatchObject({ title: 'Untitled', botId: HAND_EDIT_AUTHOR, folderId: null })
    expect(held.frames).toEqual([expect.objectContaining({ title: 'Frame 1', x: 0, y: 0, width: 1280, height: 800, tree: { roots: [], layers: {} } })])
    expect(await use('read_canvas', {})).toEqual({ designs: [expect.objectContaining({ designId, title: 'Untitled', edited: EDITED })], folders: [] })

    const [frame] = held.frames
    if (frame === undefined) throw new Error('no frame')
    const box = insertLayer(frame.tree, null, { style: { position: 'absolute', left: '40px', top: '40px', width: '200px', height: '120px', 'background-color': 'gainsboro' }, name: 'Rectangle' })
    const label = insertLayer(box.tree, box.id, { style: { position: 'absolute', left: '8px', top: '8px', 'font-size': '16px' }, text: 'Hello' })
    await saveHandEdit(store, { designId, editId: 'e1', baseRevision: held.revision, frames: [{ ...frame, tree: label.tree, title: 'Sketch', width: 800, height: 600 }] })

    const read = await use('read_canvas', { designId }) as { frames: { outline: string }[] }
    expect(read).toMatchObject({ edited: EDITED, frames: [{ title: 'Sketch', width: 800, height: 600 }] })
    expect(read.frames[0]?.outline).toContain(box.id)
    expect(read.frames[0]?.outline).toContain('Hello')
    // Read in this turn, so the bot may build on what the user drew.
    await expect(use('edit_layers', { designId, edits: [{ layerId: box.id, style: { 'border-radius': '8px' } }] })).resolves.toBeDefined()
  })

  it('passes a drawn layer through the allowlists, whatever the client sent with it', async () => {
    const { store, designId, held } = await drawn(true)
    const [frame] = held.frames
    if (frame === undefined) throw new Error('no frame')
    const ellipse = insertLayer(frame.tree, null, { style: { position: 'absolute', left: '10px', top: '10px', width: '80px', height: '80px', 'border-radius': '50%', 'background-color': 'gainsboro' }, name: 'Ellipse' })
    const layer = ellipse.tree.layers[ellipse.id]
    if (layer?.kind !== 'element') throw new Error('no layer')
    const tampered = { ...ellipse.tree, layers: { ...ellipse.tree.layers, [ellipse.id]: { ...layer, attrs: { ...layer.attrs, style: `${layer.attrs.style}; behavior: url(x.htc); background-image: url(https://x.test/a.png)`, onpointerdown: 'x()' } } } }
    await saveHandEdit(store, { designId, editId: 'e1', baseRevision: held.revision, frames: [{ ...frame, tree: tampered }] })
    const stored = (await openDesign(store, designId)).frames[0]?.tree
    expect(stored?.layers[ellipse.id]).toEqual({
      id: ellipse.id, kind: 'element', tag: 'div', children: [],
      attrs: { 'data-name': 'Ellipse', style: 'position: absolute; left: 10px; top: 10px; width: 80px; height: 80px; border-radius: 50%; background-color: gainsboro' },
    })
  })

  it('keeps a design without a chat or folder away from every bot, and removes it by hand', async () => {
    const { store, designId, use } = await drawn(false)
    expect(await use('read_canvas', {})).toEqual({ designs: [], folders: [] })
    await expect(use('read_canvas', { designId })).rejects.toThrow(`Design ${designId} is not in this conversation or in a folder.`)
    const told: unknown[] = []
    expect(await removeHandDesign(store, designId, (change) => told.push(change))).toBe(true)
    expect(told).toEqual([{ chatId: null, designs: [], first: false, overview: { designs: [], folders: [] } }])
    expect(await removeHandDesign(store, designId)).toBe(false)
  })

  it('goes into the folder it was started in, which every bot reaches', async () => {
    const store = createSqliteStore({ filename: ':memory:', seed: true, bots: roster })
    const dm = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
    const folder = await store.createCanvasFolder('Ideas')
    const designId = await createHandDesign(store, null, folder.id)
    expect(await store.loadCanvasDesign(designId)).toMatchObject({ chatId: null, folderId: folder.id })
    expect(await useCanvasTool(store, { chatId: dm.id, botId: 'sage', turnId: 't1' }, 'read_canvas', { designId })).toMatchObject({ designId })
    await expect(createHandDesign(store, null, 'nope')).rejects.toThrow('Folder nope does not exist.')
  })

  it('answers the new design before the lists and never asks for a reveal', async () => {
    const store = createSqliteStore({ filename: ':memory:', seed: true, bots: roster })
    const { id: chatId } = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
    const sent: ServerMessage[] = []
    const manor = new ManorService({
      store, bots: () => roster, setBots: () => {}, mcpServers: () => [], setMcpServers: () => {},
      resolveDriver: () => createMockDriver({ deltaDelayMs: 0 }), ensureScratchDir: scratchFor,
      broadcast: (message) => sent.push(message),
    })
    await manor.handle({ type: 'create_canvas_design', chatId, requestId: 'r1' }, (reply) => sent.push(reply))
    const designId = sent[0]?.type === 'canvas_design_created' ? sent[0].designId : ''
    expect(sent).toEqual([
      { type: 'canvas_design_created', designId: expect.stringMatching(/.+/), requestId: 'r1' },
      { type: 'canvas_designs', chatId, designs: [expect.objectContaining({ id: designId, title: 'Untitled' })] },
      { type: 'canvas_overview', designs: [expect.objectContaining({ id: designId, chatId })], folders: [] },
    ])
    sent.length = 0
    await manor.handle({ type: 'create_canvas_design', chatId: null, folderId: null, requestId: 'r2' }, (reply) => sent.push(reply))
    expect(sent.map((message) => message.type)).toEqual(['canvas_design_created', 'canvas_overview'])
    const loose = sent[0]?.type === 'canvas_design_created' ? sent[0].designId : ''
    sent.length = 0
    await manor.handle({ type: 'remove_canvas_design', designId: loose, requestId: 'r3' }, (reply) => sent.push(reply))
    expect(sent).toEqual([{ type: 'canvas_overview', designs: [expect.objectContaining({ id: designId, chatId })], folders: [] }, { type: 'ack', requestId: 'r3' }])
    sent.length = 0
    await manor.handle({ type: 'create_canvas_design', chatId: 'gone', requestId: 'r4' }, (reply) => sent.push(reply))
    expect(sent).toEqual([{ type: 'notice', kind: 'error', text: expect.stringContaining('unknown chat'), requestId: 'r4' }])
  })
})
