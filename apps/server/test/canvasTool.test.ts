import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CANVAS_DESIGN_LIMITS, CANVAS_LIMITS } from '@manor/canvas'
import type { CanvasFrame, Driver, RuntimeEvent, ServerMessage } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { AsyncQueue } from '../src/asyncQueue.js'
import { changedDesignId, stepCanvasDesign, useCanvasTool, type CanvasAnnounce, type CanvasToolName } from '../src/canvasTool.js'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { ManorService } from '../src/service.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { roster, scratchFor, seededChat, until } from './helpers.js'

async function harness() {
  const store = createMemoryStore()
  // A direct message is one per persona, so the other chat is the seeded project chat and
  // the other direct message is another persona's.
  const { chatId: otherChatId } = await seededChat(store)
  const dm = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
  const otherDm = await store.createChat({ kind: 'dm', memberIds: ['smith'] })
  const use = (tool: CanvasToolName, input: unknown, chat = dm.id, turnId = 'turn_1') =>
    useCanvasTool(store, { chatId: chat, agentId: 'sage', turnId }, tool, input)
  return { store, chatId: dm.id, otherChatId, otherDmId: otherDm.id, use }
}

const card = { title: ' Card ', width: 400, height: 300, html: '<div style="color: red"><p>Hello</p></div>' }
type Written = { designId: string; frameId: string; outline: string; x: number; y: number }

/** The layer ids in outline order, read the way an agent reads them. */
const idsOf = (outline: unknown) => String(outline).split('\n').map((line) => line.trim().split(' ')[0] ?? '')

describe('the canvas tools', () => {
  it('writes a design of one frame, lists it and reads its outline', async () => {
    const { use } = await harness()
    const written = await use('write_frame', card) as Written
    expect(written).toMatchObject({ title: 'Card', width: 400, height: 300, x: 0, y: 0, layers: 3, dropped: [] })
    expect(written).not.toHaveProperty('note')
    const { designId, frameId } = written
    expect(designId).toMatch(/^[a-z][a-z0-9]{9}$/)
    expect(await use('read_canvas', {})).toEqual({ designs: [{ designId, title: 'Card', frames: [{ frameId, title: 'Card', width: 400, height: 300 }] }], folders: [] })
    // The only frame of a design needs no frameId.
    const read = await use('read_canvas', { designId, frameId }) as { outline: string }
    expect(read).toMatchObject({ designId, frameId, title: 'Card', style: '', layers: 3 })
    const [div, p, text] = idsOf(read.outline)
    expect(read.outline).toBe(`${div} div style="color: red"\n  ${p} p\n    ${text} "Hello"`)
    expect(await use('read_canvas', { designId, frameId, layerId: text ?? '' })).toMatchObject({ layers: 1, outline: `${text} "Hello"` })
    await expect(use('read_canvas', { designId, layerId: 'a' })).rejects.toThrow('frameId')
    await expect(use('read_canvas', { frameId })).rejects.toThrow('designId')
  })

  it('adds a frame beside the others, replaces one where it stands and asks which frame once there are two', async () => {
    const { use } = await harness()
    const { designId, frameId } = await use('write_frame', { ...card, design: 'Onboarding' }) as Written
    const second = await use('write_frame', { ...card, title: 'Step 2', designId }) as Written
    expect(second).toMatchObject({ designId, x: 400 + CANVAS_DESIGN_LIMITS.gap, y: 0 })
    expect(await use('write_frame', { title: 'Wide', width: 800, height: 200, html: '<h1>New</h1>', designId, frameId }, undefined, 'turn_2'))
      .toMatchObject({ designId, frameId, title: 'Wide', width: 800, x: 0, y: 0, layers: 2 })
    const read = await use('read_canvas', { designId }) as { title: string; frames: { frameId: string; title: string }[] }
    expect(read.title).toBe('Onboarding')
    expect(read.frames.map((frame) => [frame.frameId, frame.title])).toEqual([[frameId, 'Wide'], [second.frameId, 'Step 2']])
    await expect(use('edit_layers', { designId, edits: [{ layerId: 'a', text: 'x' }] })).rejects.toThrow(`Design ${designId} holds 2 frames. Name one with its frameId.`)
    await expect(use('write_frame', { ...card, designId, frameId: 'unknown' })).rejects.toThrow(`Frame unknown is not in design ${designId}.`)
    await expect(use('write_frame', { ...card, html: '<script>x()</script>' })).rejects.toThrow('The HTML has nothing to draw.')
    await expect(use('write_frame', { ...card, designId, design: 'Rename' })).rejects.toThrow('only name a new design')
  })

  it('edits text and style, reports a dropped value and removes a layer', async () => {
    const { use } = await harness()
    const { designId, frameId, outline } = await use('write_frame', card) as Written
    const [div, p, text] = idsOf(outline) as [string, string, string]
    const edited = await use('edit_layers', { designId, edits: [
      { layerId: text, text: 'Bye' },
      { layerId: div, style: { color: 'url(https://example.test/a.png)', padding: '4px' } },
    ] })
    expect(edited).toEqual({ designId, frameId, layers: 3, dropped: ['style color: the value loads something that is not an inline picture'] })
    expect(await use('read_canvas', { designId, frameId })).toMatchObject({ outline: `${div} div style="padding: 4px"\n  ${p} p\n    ${text} "Bye"` })
    expect(await use('edit_layers', { designId, frameId, edits: [{ layerId: p, remove: true }] })).toEqual({ designId, frameId, layers: 1, dropped: [] })
    await expect(use('edit_layers', { designId, edits: [{ layerId: div, text: 'x', remove: true }] })).rejects.toThrow('exactly one')
  })

  it('lands two edits sent side by side and names the field of a bad argument', async () => {
    const { use } = await harness()
    const { designId, outline } = await use('write_frame', { ...card, html: '<p>one</p><p>two</p>' }) as Written
    const [, one, , two] = idsOf(outline)
    await Promise.all([
      use('edit_layers', { designId, edits: [{ layerId: one ?? '', text: 'first' }] }),
      use('edit_layers', { designId, edits: [{ layerId: two ?? '', text: 'second' }] }),
    ])
    expect(await use('read_canvas', { designId })).toMatchObject({ frames: [{ outline: expect.stringMatching(/"first"[^]*"second"/) }] })
    await expect(use('write_frame', { ...card, width: 0 })).rejects.toThrow('write_frame received invalid fields at width')
  })

  it('saves nothing when one edit fails or the result passes the byte budget', async () => {
    const { use } = await harness()
    const html = Array.from({ length: 60 }, () => '<p>x</p>').join('')
    const { designId, outline } = await use('write_frame', { ...card, html }) as Written
    const before = await use('read_canvas', { designId })
    const texts = idsOf(outline).filter((_, index) => index % 2 === 1)
    await expect(use('edit_layers', { designId, edits: [{ layerId: texts[0] ?? '', text: 'changed' }, { layerId: 'missing', text: 'x' }] }))
      .rejects.toThrow('Edit 2 failed, nothing was saved: Layer missing does not exist.')
    const long = 'y'.repeat(CANVAS_LIMITS.textChars)
    await expect(use('edit_layers', { designId, edits: texts.map((layerId) => ({ layerId, text: long })) })).rejects.toThrow('larger than')
    expect(await use('read_canvas', { designId })).toEqual(before)
  })

  it('removes one frame of several, then the whole design with its last frame', async () => {
    const { use } = await harness()
    const { designId, frameId } = await use('write_frame', card) as Written
    const second = await use('write_frame', { ...card, designId }) as Written
    expect(await use('remove_frame', { designId, frameId })).toEqual({ removed: 'frame', designId, frameId })
    expect(await use('read_canvas', { designId })).toMatchObject({ frames: [{ frameId: second.frameId }] })
    expect(await use('remove_frame', { designId, frameId: second.frameId })).toEqual({ removed: 'design', designId })
    await expect(use('read_canvas', { designId })).rejects.toThrow(`Design ${designId} is not in this conversation or in a folder.`)
    await expect(use('remove_frame', { designId })).rejects.toThrow('is not in this conversation')
    expect(await use('read_canvas', {})).toEqual({ designs: [], folders: [] })
  })

  it('reads a corrupt body as a plain error', async () => {
    const { store, chatId, use } = await harness()
    const by = { turnId: 'turn_1', agentId: 'sage' }
    const place = { chatId, folderId: null, title: 'Broken' }
    await store.saveCanvasDesign({ id: 'broken', frames: '[]', body: '{' }, by, place)
    await store.saveCanvasDesign({ id: 'cyclic', frames: '[]', body: JSON.stringify({ frames: [{ id: 'f', title: 'F', x: 0, y: 0, width: 1, height: 1, style: '', tree: { roots: ['a'], layers: {} } }] }) }, by, place)
    await expect(use('read_canvas', { designId: 'broken' })).rejects.toThrow('Design broken could not be read.')
    await expect(use('edit_layers', { designId: 'cyclic', edits: [{ layerId: 'a', remove: true }] })).rejects.toThrow('Design cyclic could not be read.')
  })
})

describe('which designs an agent reaches', () => {
  it('keeps a design in no folder with the chat it was made in', async () => {
    const { use, otherDmId } = await harness()
    const { designId, outline } = await use('write_frame', card) as Written
    const [div] = idsOf(outline) as [string]
    expect(await use('read_canvas', {}, otherDmId)).toEqual({ designs: [], folders: [] })
    const away = 'is not in this conversation or in a folder'
    await expect(use('read_canvas', { designId }, otherDmId)).rejects.toThrow(away)
    await expect(use('write_frame', { ...card, designId }, otherDmId)).rejects.toThrow(away)
    await expect(use('edit_layers', { designId, edits: [{ layerId: div, remove: true }] }, otherDmId)).rejects.toThrow(away)
    await expect(use('remove_frame', { designId }, otherDmId)).rejects.toThrow(away)
    await expect(use('view_frame', { designId }, otherDmId)).rejects.toThrow(away)
    expect(await use('read_canvas', { designId })).toMatchObject({ title: 'Card', frames: [{ layers: 3 }] })
  })

  it('opens every design in a folder to an agent in any chat, listed by folder', async () => {
    const { store, use, otherChatId } = await harness()
    const folder = await store.createCanvasFolder('Shared')
    const { designId, outline } = await use('write_frame', { ...card, folderId: folder.id }) as Written
    const [, , text] = idsOf(outline) as [string, string, string]
    // A Session sees the folder, lists it and changes the design in it.
    expect(await use('read_canvas', {}, otherChatId)).toEqual({ designs: [], folders: [{ folderId: folder.id, name: 'Shared', designs: 1 }] })
    expect(await use('read_canvas', { folderId: folder.id }, otherChatId)).toEqual({
      folderId: folder.id, name: 'Shared',
      designs: [{ designId, title: 'Card', folder: 'Shared', frames: [expect.objectContaining({ title: 'Card' })] }],
    })
    expect(await use('edit_layers', { designId, edits: [{ layerId: text, text: 'From elsewhere' }] }, otherChatId)).toMatchObject({ designId })
    expect(await use('write_frame', { ...card, title: 'Added', designId }, otherChatId)).toMatchObject({ designId })
    await expect(use('read_canvas', { folderId: 'nope' })).rejects.toThrow('Folder nope does not exist.')
    await expect(use('write_frame', { ...card, folderId: 'nope' })).rejects.toThrow('Folder nope does not exist.')

    // Out of the folder again, it is back to the chat it was made in.
    await store.moveCanvasDesign(designId, null)
    await expect(use('read_canvas', { designId }, otherChatId)).rejects.toThrow('is not in this conversation or in a folder')
  })

  it('puts a design made in a project\'s chat into the project\'s folder', async () => {
    const { store, chatId } = await harness()
    const project = await store.createProject('Client')
    const thread = await store.createChat({ kind: 'project', projectId: project.id, mode: 'single', title: 'Client' })
    await store.setProjectThread(project.id, thread.id)
    const folder = await store.canvasFolderOfProject(project.id)
    const { designId } = await useCanvasTool(store, { chatId: thread.id, agentId: 'sage', turnId: 'turn_1' }, 'write_frame', card) as Written
    expect((await store.loadCanvasDesign(designId))?.folderId).toBe(folder?.id)
    // So a direct message reaches it.
    expect(await useCanvasTool(store, { chatId, agentId: 'sage', turnId: 'turn_1' }, 'read_canvas', { designId })).toMatchObject({ designId })
  })
})

describe('the canvas announce', () => {
  async function announced() {
    const { store, chatId } = await harness()
    const changes: Parameters<CanvasAnnounce>[0][] = []
    const use = (tool: CanvasToolName, input: unknown, announce: CanvasAnnounce = (change) => changes.push(change)) =>
      useCanvasTool(store, { chatId, agentId: 'sage', turnId: 'turn_1' }, tool, input, { announce })
    return { use, changes }
  }

  it('follows each write with the designs, first only for the new only design', async () => {
    const { use, changes } = await announced()
    const { designId } = await use('write_frame', card) as Written
    await use('write_frame', { ...card, title: 'Second frame', designId })
    await use('write_frame', { ...card, title: 'Other' })
    await use('edit_layers', { designId, edits: [{ layerId: 'missing', text: 'x' }] }).catch(() => undefined)
    await use('read_canvas', {})
    await use('remove_frame', { designId })
    expect(changes.map((change) => [change.designs.map((design) => [design.title, design.frames.length]), change.first])).toEqual([
      [[['Card', 1]], true],
      [[['Card', 2]], false],
      [[['Card', 2], ['Other', 1]], false],
      [[['Other', 1]], false],
    ])
    expect(Object.keys(changes[0]?.designs[0] ?? {})).toEqual(['id', 'title', 'revision', 'undo', 'redo', 'frames'])
    expect(changes[0]?.overview.designs).toHaveLength(1)
    expect(changes[1]?.designs[0]?.revision).toBeGreaterThan(changes[0]?.designs[0]?.revision ?? Infinity)
  })

  it('keeps two writes sent side by side in order, and survives a listener that throws', async () => {
    const { use, changes } = await announced()
    const { designId, outline } = await use('write_frame', card) as Written
    const [, , text] = idsOf(outline) as [string, string, string]
    await Promise.all([
      use('edit_layers', { designId, edits: [{ layerId: text, text: 'one' }] }),
      use('write_frame', { ...card, title: 'Second' }),
    ])
    expect(changes.slice(1).map((change) => change.designs.length)).toEqual([1, 2])
    expect(await use('remove_frame', { designId }, () => { throw new Error('listener failed') })).toEqual({ removed: 'design', designId })
  })
})

describe('a design the user took back', () => {
  async function takenBack() {
    const { store, chatId, otherDmId, use } = await harness()
    const { designId, outline } = await use('write_frame', card) as Written
    await use('write_frame', { ...card, title: 'Second', designId }, undefined, 'turn_2')
    expect(await stepCanvasDesign(store, designId, 'undo')).toBe(true)
    const [, , text] = idsOf(outline) as [string, string, string]
    return { store, chatId, otherDmId, use, designId, text }
  }
  const refusal = (designId: string) => `The user took design ${designId} back to an earlier version. Read it with read_canvas before you change it.`
  const undone = 'The user took this design back to an earlier version.'

  it('tells the agent in both reads', async () => {
    const { use, designId } = await takenBack()
    expect(await use('read_canvas', {})).toEqual({ designs: [expect.objectContaining({ designId, title: 'Card', undone })], folders: [] })
    expect(await use('read_canvas', { designId })).toMatchObject({ designId, undone })
  })

  it('refuses a write, an edit and a removal until this turn has read the design', async () => {
    const { use, designId, text } = await takenBack()
    await expect(use('write_frame', { ...card, designId }, undefined, 'turn_3')).rejects.toThrow(refusal(designId))
    await expect(use('edit_layers', { designId, edits: [{ layerId: text, text: 'x' }] }, undefined, 'turn_3')).rejects.toThrow(refusal(designId))
    await expect(use('remove_frame', { designId }, undefined, 'turn_3')).rejects.toThrow(refusal(designId))
    await expect(use('read_canvas', { designId, frameId: 'gone' }, undefined, 'turn_3')).rejects.toThrow()
    await expect(use('edit_layers', { designId, edits: [{ layerId: text, text: 'x' }] }, undefined, 'turn_3')).rejects.toThrow(refusal(designId))
    await use('read_canvas', { designId }, undefined, 'turn_3')
    expect(await use('edit_layers', { designId, edits: [{ layerId: text, text: 'x' }] }, undefined, 'turn_3')).toMatchObject({ designId })
    expect(await use('read_canvas', {}, undefined, 'turn_3')).toEqual({ designs: [expect.not.objectContaining({ undone })], folders: [] })
  })

  it('does not count a read from another turn, another chat or from before the step', async () => {
    const { store, use, designId, otherDmId } = await takenBack()
    await store.moveCanvasDesign(designId, (await store.createCanvasFolder('Shared')).id)
    await use('read_canvas', { designId }, undefined, 'turn_3')
    await expect(use('write_frame', { ...card, designId }, undefined, 'turn_4')).rejects.toThrow(refusal(designId))
    await expect(use('write_frame', { ...card, designId }, otherDmId, 'turn_3')).rejects.toThrow(refusal(designId))
    await use('read_canvas', { designId }, undefined, 'turn_4')
    await stepCanvasDesign(store, designId, 'redo')
    await stepCanvasDesign(store, designId, 'undo')
    await expect(use('write_frame', { ...card, designId }, undefined, 'turn_4')).rejects.toThrow(refusal(designId))
  })

  it('never refuses a design that is not taken back', async () => {
    const { store, use, designId } = await takenBack()
    await stepCanvasDesign(store, designId, 'redo')
    expect(await use('write_frame', { ...card, designId }, undefined, 'turn_3')).toMatchObject({ designId })
  })

  it('announces a step and keeps it in order with a write', async () => {
    const { store, chatId, designId } = await takenBack()
    const seen: unknown[] = []
    const announce: CanvasAnnounce = ({ designs }) => { seen.push(designs.map((design) => design.frames.length)) }
    const context = { chatId, agentId: 'sage', turnId: 'turn_2' }
    await useCanvasTool(store, context, 'read_canvas', { designId })
    await Promise.all([
      useCanvasTool(store, context, 'write_frame', { ...card, title: 'Third', designId }, { announce }),
      stepCanvasDesign(store, designId, 'undo', announce),
    ])
    expect(seen).toEqual([[2], [1]])
    expect(await stepCanvasDesign(store, designId, 'undo', announce)).toBe(false)
    expect(seen).toHaveLength(2)
  })
})

describe('view_frame', () => {
  const picture = 'data:image/png;base64,AAAA'

  async function viewing() {
    const { store, chatId } = await harness()
    const asked: CanvasFrame[] = []
    const changes: unknown[] = []
    const use = (tool: CanvasToolName, input: unknown) => useCanvasTool(store, { chatId, agentId: 'sage', turnId: 'turn_1' }, tool, input, {
      announce: (change) => changes.push(change),
      picture: async (frame) => { asked.push(frame); return { picture, scale: 0.5 } },
    })
    return { store, chatId, use, asked, changes }
  }

  it('answers the frame with its picture and announces nothing', async () => {
    const { use, asked, changes } = await viewing()
    const { designId, frameId } = await use('write_frame', card) as Written
    expect(await use('view_frame', { designId })).toEqual({ designId, frameId, title: 'Card', width: 400, height: 300, scale: 0.5, picture })
    expect(asked[0]).toMatchObject({ id: frameId, title: 'Card', width: 400, height: 300, style: '', tree: { roots: [expect.any(String)] } })
    expect(changes).toHaveLength(1)
  })

  it('refuses an unknown design, extra fields and a server with no way to ask', async () => {
    const { store, chatId, use } = await viewing()
    await expect(use('view_frame', { designId: 'unknown' })).rejects.toThrow('Design unknown is not in this conversation or in a folder.')
    await expect(use('view_frame', { designId: 'a', scale: 2 })).rejects.toThrow('view_frame received invalid fields')
    const { designId } = await use('write_frame', card) as Written
    await expect(useCanvasTool(store, { chatId, agentId: 'sage', turnId: 'turn_1' }, 'view_frame', { designId }))
      .rejects.toThrow('No Manor window is open to draw the picture. Work from the outline of read_canvas.')
  })

  it('draws the frame as the write sent before it left it', async () => {
    const { use, asked } = await viewing()
    const { designId, frameId } = await use('write_frame', card) as Written
    await Promise.all([
      use('write_frame', { ...card, title: 'Replaced', designId, frameId }),
      use('view_frame', { designId }),
    ])
    expect(asked.map((frame) => frame.title)).toEqual(['Replaced'])
  })

  it('lets an edit land while a window is still drawing', async () => {
    const { store, chatId } = await harness()
    const context = { chatId, agentId: 'sage', turnId: 'turn_1' }
    const { designId, frameId } = await useCanvasTool(store, context, 'write_frame', card) as Written
    const never = new Promise<never>(() => {})
    void useCanvasTool(store, context, 'view_frame', { designId }, { picture: () => never })
    await expect(useCanvasTool(store, context, 'write_frame', { ...card, title: 'Replaced', designId, frameId })).resolves.toMatchObject({ frameId })
  })
})

describe('the canvas through the service', () => {
  async function serviceHarness(driver: Driver = createMockDriver({ deltaDelayMs: 0 })) {
    const store = createMemoryStore({ agents: roster })
    const dm = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
    const broadcast: ServerMessage[] = []
    const manor = new ManorService({
      store, agents: () => roster, setAgents: () => {}, mcpServers: () => [], setMcpServers: () => {},
      resolveDriver: () => driver, ensureScratchDir: scratchFor,
      structuredMemoryRoot: mkdtempSync(path.join(os.tmpdir(), 'manor-canvas-memory-')),
      broadcast: (message) => broadcast.push(message),
    })
    const ask = async (message: Parameters<ManorService['handle']>[0]) => {
      const replies: ServerMessage[] = []
      await manor.handle(message, (reply) => replies.push(reply))
      return replies
    }
    return { store, manor, chatId: dm.id, broadcast, ask }
  }

  it('notes each design a running turn wrote or changed once in its transcript', async () => {
    const queues: AsyncQueue<RuntimeEvent>[] = []
    const { store, manor, chatId, broadcast, ask } = await serviceHarness({
      startTurn() {
        const queue = new AsyncQueue<RuntimeEvent>()
        queues.push(queue)
        return { events: queue, stop: () => queue.close() }
      },
    })
    const sent = ask({ type: 'send_message', chatId, text: 'draw it' })
    const running = () => broadcast.find((message) => message.type === 'turn_state' && message.state === 'running')
    await until(() => queues.length === 1 && running() !== undefined, 'the turn to start')
    const turn = running()
    const context = { chatId, agentId: 'sage', turnId: turn?.type === 'turn_state' ? turn.turnId : '' }
    const use = (tool: CanvasToolName, input: unknown, by = context) => manor.useCanvasTool(by, tool, input)
    const noted = async () => (await store.loadEvents(chatId)).flatMap((event) =>
      event.type === 'canvas_design_change' ? [{ turnId: event.turnId, agentId: event.agentId, designId: event.designId }] : [])

    // A turn that is not running is not noted, and its call still succeeds.
    const old = await use('write_frame', card, { ...context, turnId: 'turn_over' }) as Written
    await use('read_canvas', { designId: old.designId })
    await use('remove_frame', { designId: old.designId })
    expect(await noted()).toEqual([])

    const { designId, frameId } = await use('write_frame', card) as Written
    await use('write_frame', { ...card, title: 'Second', designId })
    await use('remove_frame', { designId, frameId })
    expect(await noted()).toEqual([{ turnId: context.turnId, agentId: 'sage', designId }])

    queues[0]!.push({ type: 'message', messageId: 'answer', text: 'Done.' })
    queues[0]!.push({ type: 'result', text: 'Done.', sessionId: 'session-1' })
    queues[0]!.close()
    await sent
    await until(() => broadcast.some((message) => message.type === 'turn_state' && message.state !== 'running'), 'the turn to end')
  })

  it('names the design only for a call that wrote or changed one', () => {
    const result = { designId: 'a' }
    expect((['write_frame', 'edit_layers', 'remove_frame'] as const).map((tool) => changedDesignId(tool, result))).toEqual(['a', 'a', 'a'])
    expect(changedDesignId('remove_frame', { ...result, removed: 'frame' })).toBe('a')
    expect(changedDesignId('remove_frame', { ...result, removed: 'design' })).toBeNull()
    expect(changedDesignId('read_canvas', result)).toBeNull()
    expect(changedDesignId('view_frame', result)).toBeNull()
  })

  it('broadcasts the designs after a tool call and answers the list and a body', async () => {
    const { manor, chatId, broadcast, ask } = await serviceHarness()
    const { designId, frameId } = await manor.useCanvasTool({ chatId, agentId: 'sage', turnId: 'turn_1' }, 'write_frame', card) as Written
    const designs = [{ id: designId, title: 'Card', revision: expect.any(Number), undo: false, redo: false, frames: [{ id: frameId, title: 'Card', x: 0, y: 0, width: 400, height: 300 }] }]
    expect(broadcast).toEqual([
      { type: 'canvas_designs', chatId, designs, first: true },
      { type: 'canvas_overview', designs: [{ ...designs[0], chatId, folderId: null, savedAt: expect.any(String) }], folders: [] },
    ])
    expect(await ask({ type: 'get_canvas_designs', chatId, requestId: 'r1' })).toEqual([{ type: 'canvas_designs', chatId, designs, requestId: 'r1' }])
    expect(await ask({ type: 'get_canvas_design', designId, requestId: 'r2' })).toEqual([{
      type: 'canvas_design', designId, requestId: 'r2',
      design: { id: designId, title: 'Card', revision: expect.any(Number), frames: [expect.objectContaining({ id: frameId, x: 0, style: '', tree: expect.objectContaining({ roots: [expect.any(String)] }) })] },
    }])
  })

  it('steps a design for every client and acks the asking socket', async () => {
    const { manor, chatId, broadcast, ask } = await serviceHarness()
    const { designId } = await manor.useCanvasTool({ chatId, agentId: 'sage', turnId: 'turn_1' }, 'write_frame', card) as Written
    await manor.useCanvasTool({ chatId, agentId: 'sage', turnId: 'turn_2' }, 'write_frame', { ...card, designId })
    broadcast.length = 0
    expect(await ask({ type: 'step_canvas_design', designId, direction: 'undo', requestId: 'r1' })).toEqual([{ type: 'ack', requestId: 'r1' }])
    expect(broadcast.map((message) => message.type)).toEqual(['canvas_designs', 'canvas_overview'])
    expect(broadcast[0]).toMatchObject({ designs: [{ undo: false, redo: true, frames: [expect.anything()] }] })
    expect(await ask({ type: 'step_canvas_design', designId, direction: 'undo', requestId: 'r2' })).toEqual([{ type: 'ack', requestId: 'r2' }])
    expect(broadcast).toHaveLength(2)
  })

  it('moves a design and changes folders for every client, and refuses a project\'s folder as a notice', async () => {
    const { store, manor, chatId, broadcast, ask } = await serviceHarness()
    const { designId } = await manor.useCanvasTool({ chatId, agentId: 'sage', turnId: 'turn_1' }, 'write_frame', card) as Written
    broadcast.length = 0
    expect(await ask({ type: 'create_canvas_folder', name: 'Ideas', requestId: 'r1' })).toEqual([{ type: 'ack', requestId: 'r1' }])
    const [folder] = await store.listCanvasFolders()
    expect(broadcast).toEqual([{ type: 'canvas_overview', designs: [expect.objectContaining({ id: designId })], folders: [{ id: folder?.id, name: 'Ideas', projectId: null }] }])
    broadcast.length = 0
    expect(await ask({ type: 'move_canvas_design', designId, folderId: folder?.id ?? '', requestId: 'r2' })).toEqual([{ type: 'ack', requestId: 'r2' }])
    expect(broadcast.map((message) => message.type)).toEqual(['canvas_designs', 'canvas_overview'])
    expect(broadcast[1]).toMatchObject({ designs: [{ id: designId, folderId: folder?.id }] })

    // A project's folder comes with its thread, and every client hears of it.
    const project = await store.createProject('Client')
    broadcast.length = 0
    await ask({ type: 'create_project_thread', projectId: project.id })
    const projectFolder = await store.canvasFolderOfProject(project.id)
    expect(broadcast.filter((message) => message.type === 'canvas_overview').at(-1)).toMatchObject({ folders: expect.arrayContaining([{ id: projectFolder?.id, name: 'Client', projectId: project.id }]) })
    expect(await ask({ type: 'remove_canvas_folder', folderId: projectFolder?.id ?? '', requestId: 'r3' }))
      .toEqual([{ type: 'notice', kind: 'error', text: expect.stringContaining('follows its project'), requestId: 'r3' }])
  })

  it('answers an unknown chat or design with nothing and no notice', async () => {
    const { ask } = await serviceHarness()
    expect(await ask({ type: 'get_canvas_designs', chatId: 'unknown' })).toEqual([{ type: 'canvas_designs', chatId: 'unknown', designs: [] }])
    expect(await ask({ type: 'get_canvas_design', designId: 'missing' })).toEqual([{ type: 'canvas_design', designId: 'missing', design: null }])
  })
})
