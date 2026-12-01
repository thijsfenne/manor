import { CANVAS_LIMITS } from '@manor/canvas'
import type { ServerMessage } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { stepCanvasFrame, useCanvasTool, type CanvasAnnounce, type CanvasToolName } from '../src/canvasTool.js'
import type { CanvasFrame } from '@manor/contracts'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { ManorService } from '../src/service.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { roster, scratchFor, seededChat } from './helpers.js'

async function harness() {
  const store = createMemoryStore()
  const { chatId } = await seededChat(store)
  const dm = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
  const use = (tool: CanvasToolName, input: unknown, chat = chatId, turnId = 'turn_1') =>
    useCanvasTool(store, { chatId: chat, agentId: 'sage', turnId }, tool, input)
  return { store, chatId, otherChatId: dm.id, use }
}

const card = { title: ' Card ', width: 400, height: 300, html: '<div style="color: red"><p>Hello</p></div>' }

/** The layer ids in outline order, read the way an agent reads them. */
const idsOf = (outline: unknown) => String(outline).split('\n').map((line) => line.trim().split(' ')[0] ?? '')

describe('the canvas tools', () => {
  it('writes a frame, lists it and reads its outline', async () => {
    const { use } = await harness()
    const written = await use('write_frame', card)
    expect(written).toMatchObject({ title: 'Card', width: 400, height: 300, layers: 3, dropped: [] })
    expect(written).not.toHaveProperty('note')
    const frameId = 'frameId' in written ? written.frameId : ''
    expect(frameId).toMatch(/^[a-z][a-z0-9]{9}$/)
    expect(await use('read_canvas', {})).toEqual({ frames: [{ frameId, title: 'Card', width: 400, height: 300 }] })
    const read = await use('read_canvas', { frameId })
    expect(read).toMatchObject({ frameId, title: 'Card', style: '', layers: 3 })
    const [div, p, text] = idsOf('outline' in read ? read.outline : '')
    expect('outline' in read && read.outline).toBe(`${div} div style="color: red"\n  ${p} p\n    ${text} "Hello"`)
    expect(await use('read_canvas', { frameId, layerId: text ?? '' })).toMatchObject({ layers: 1, outline: `${text} "Hello"` })
    await expect(use('read_canvas', { layerId: 'a' })).rejects.toThrow('frameId')
  })

  it('replaces a frame by its id and refuses an unknown one', async () => {
    const { use } = await harness()
    const { frameId } = await use('write_frame', card) as { frameId: string }
    expect(await use('write_frame', { title: 'Wide', width: 800, height: 200, html: '<h1>New</h1>', frameId }, undefined, 'turn_2'))
      .toMatchObject({ frameId, title: 'Wide', width: 800, layers: 2 })
    expect(await use('read_canvas', {})).toEqual({ frames: [{ frameId, title: 'Wide', width: 800, height: 200 }] })
    await expect(use('write_frame', { ...card, frameId: 'unknown' })).rejects.toThrow('Frame unknown is not on this canvas.')
    await expect(use('write_frame', { ...card, html: '<script>x()</script>' })).rejects.toThrow('The HTML has nothing to draw.')
  })

  it('edits text and style, reports a dropped value and removes a layer', async () => {
    const { use } = await harness()
    const { frameId, outline } = await use('write_frame', card) as { frameId: string; outline: string }
    const [div, p, text] = idsOf(outline) as [string, string, string]
    const edited = await use('edit_layers', { frameId, edits: [
      { layerId: text, text: 'Bye' },
      { layerId: div, style: { color: 'url(https://example.test/a.png)', padding: '4px' } },
    ] })
    expect(edited).toEqual({ frameId, layers: 3, dropped: ['style color: the value loads something that is not an inline picture'] })
    expect(await use('read_canvas', { frameId })).toMatchObject({ outline: `${div} div style="padding: 4px"\n  ${p} p\n    ${text} "Bye"` })
    expect(await use('edit_layers', { frameId, edits: [{ layerId: p, remove: true }] })).toEqual({ frameId, layers: 1, dropped: [] })
    expect(await use('read_canvas', { frameId })).toMatchObject({ outline: `${div} div style="padding: 4px"` })
    await expect(use('edit_layers', { frameId, edits: [{ layerId: div, text: 'x', remove: true }] })).rejects.toThrow('exactly one')
  })

  it('lands two edits sent side by side and names the field of a bad argument', async () => {
    const { use } = await harness()
    const { frameId, outline } = await use('write_frame', { ...card, html: '<p>one</p><p>two</p>' }) as { frameId: string; outline: string }
    const [, one, , two] = idsOf(outline)
    await Promise.all([
      use('edit_layers', { frameId, edits: [{ layerId: one ?? '', text: 'first' }] }),
      use('edit_layers', { frameId, edits: [{ layerId: two ?? '', text: 'second' }] }),
    ])
    expect(await use('read_canvas', { frameId })).toMatchObject({ outline: expect.stringMatching(/"first"[^]*"second"/) })
    await expect(use('write_frame', { ...card, width: 0 })).rejects.toThrow('write_frame received invalid fields at width')
  })

  it('saves nothing when one edit fails or the result passes the byte budget', async () => {
    const { use } = await harness()
    const html = Array.from({ length: 60 }, () => '<p>x</p>').join('')
    const { frameId, outline } = await use('write_frame', { ...card, html }) as { frameId: string; outline: string }
    const before = await use('read_canvas', { frameId })
    const texts = idsOf(outline).filter((_, index) => index % 2 === 1)
    await expect(use('edit_layers', { frameId, edits: [{ layerId: texts[0] ?? '', text: 'changed' }, { layerId: 'missing', text: 'x' }] }))
      .rejects.toThrow('Edit 2 failed, nothing was saved: Layer missing does not exist.')
    const long = 'y'.repeat(CANVAS_LIMITS.textChars)
    await expect(use('edit_layers', { frameId, edits: texts.map((layerId) => ({ layerId, text: long })) })).rejects.toThrow('larger than')
    expect(await use('read_canvas', { frameId })).toEqual(before)
  })

  it('reads a removed frame as gone', async () => {
    const { use } = await harness()
    const { frameId } = await use('write_frame', card) as { frameId: string }
    expect(await use('remove_frame', { frameId })).toEqual({ removed: true })
    await expect(use('read_canvas', { frameId })).rejects.toThrow(`Frame ${frameId} is not on this canvas.`)
    await expect(use('remove_frame', { frameId })).rejects.toThrow('is not on this canvas')
    expect(await use('read_canvas', {})).toEqual({ frames: [] })
  })

  it('keeps another chat away from the frame', async () => {
    const { use, otherChatId } = await harness()
    const { frameId, outline } = await use('write_frame', card) as { frameId: string; outline: string }
    const [div] = idsOf(outline) as [string]
    expect(await use('read_canvas', {}, otherChatId)).toEqual({ frames: [] })
    await expect(use('read_canvas', { frameId }, otherChatId)).rejects.toThrow('is not on this canvas')
    await expect(use('write_frame', { ...card, frameId }, otherChatId)).rejects.toThrow('is not on this canvas')
    await expect(use('edit_layers', { frameId, edits: [{ layerId: div, remove: true }] }, otherChatId)).rejects.toThrow('is not on this canvas')
    await expect(use('remove_frame', { frameId }, otherChatId)).rejects.toThrow('is not on this canvas')
    expect(await use('read_canvas', { frameId })).toMatchObject({ title: 'Card', layers: 3 })
  })

  it('reads a corrupt body as a plain error', async () => {
    const { store, chatId, use } = await harness()
    const by = { turnId: 'turn_1', agentId: 'sage' }
    await store.saveCanvasFrame(chatId, { id: 'broken', title: 'Broken', width: 1, height: 1, body: '{' }, by)
    await store.saveCanvasFrame(chatId, { id: 'cyclic', title: 'Cyclic', width: 1, height: 1, body: JSON.stringify({ style: '', tree: { roots: ['a'], layers: {} } }) }, by)
    await expect(use('read_canvas', { frameId: 'broken' })).rejects.toThrow('Frame broken could not be read.')
    await expect(use('edit_layers', { frameId: 'cyclic', edits: [{ layerId: 'a', remove: true }] })).rejects.toThrow('Frame cyclic could not be read.')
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

  it('follows each write with the frames, first only for the new only frame', async () => {
    const { use, changes } = await announced()
    const { frameId } = await use('write_frame', card) as { frameId: string }
    await use('write_frame', { ...card, frameId })
    await use('write_frame', { ...card, title: 'Second' })
    await use('edit_layers', { frameId, edits: [{ layerId: 'missing', text: 'x' }] }).catch(() => undefined)
    await use('read_canvas', {})
    await use('remove_frame', { frameId })
    expect(changes.map((change) => [change.frames.map((frame) => frame.title), change.first])).toEqual([
      [['Card'], true],
      [['Card'], false],
      [['Card', 'Second'], false],
      [['Second'], false],
    ])
    expect(Object.keys(changes[0]?.frames[0] ?? {})).toEqual(['id', 'title', 'width', 'height', 'revision', 'undo', 'redo'])
    expect(changes[1]?.frames[0]?.revision).toBeGreaterThan(changes[0]?.frames[0]?.revision ?? Infinity)
  })

  it('announces an edit, keeps two writes sent side by side in order, and survives a listener that throws', async () => {
    const { use, changes } = await announced()
    const { frameId, outline } = await use('write_frame', card) as { frameId: string; outline: string }
    const [, , text] = idsOf(outline) as [string, string, string]
    await Promise.all([
      use('edit_layers', { frameId, edits: [{ layerId: text, text: 'one' }] }),
      use('write_frame', { ...card, title: 'Second' }),
    ])
    expect(changes.slice(1).map((change) => change.frames.length)).toEqual([1, 2])
    expect(await use('remove_frame', { frameId }, () => { throw new Error('listener failed') })).toEqual({ removed: true })
  })
})

describe('a frame the user took back', () => {
  async function takenBack() {
    const { store, chatId, use } = await harness()
    const { frameId, outline } = await use('write_frame', card) as { frameId: string; outline: string }
    await use('write_frame', { ...card, title: 'Second', frameId }, undefined, 'turn_2')
    expect(await stepCanvasFrame(store, chatId, frameId, 'undo')).toBe(true)
    const [, , text] = idsOf(outline) as [string, string, string]
    return { store, chatId, use, frameId, text }
  }
  const refusal = (frameId: string) => `The user took frame ${frameId} back to an earlier version. Read it with read_canvas before you change it.`
  const undone = 'The user took this frame back to an earlier version.'

  it('tells the agent in both reads', async () => {
    const { use, frameId } = await takenBack()
    expect(await use('read_canvas', {})).toEqual({ frames: [{ frameId, title: 'Card', width: 400, height: 300, undone }] })
    expect(await use('read_canvas', { frameId })).toMatchObject({ frameId, title: 'Card', undone })
  })

  it('refuses a write and an edit until this turn has read the frame', async () => {
    const { use, frameId, text } = await takenBack()
    await expect(use('write_frame', { ...card, frameId }, undefined, 'turn_3')).rejects.toThrow(refusal(frameId))
    await expect(use('edit_layers', { frameId, edits: [{ layerId: text, text: 'x' }] }, undefined, 'turn_3')).rejects.toThrow(refusal(frameId))
    await expect(use('read_canvas', { frameId, layerId: 'gone' }, undefined, 'turn_3')).rejects.toThrow()
    await expect(use('write_frame', { ...card, frameId }, undefined, 'turn_3')).rejects.toThrow(refusal(frameId))
    await use('read_canvas', { frameId }, undefined, 'turn_3')
    expect(await use('edit_layers', { frameId, edits: [{ layerId: text, text: 'x' }] }, undefined, 'turn_3')).toMatchObject({ frameId })
    expect(await use('read_canvas', {}, undefined, 'turn_3')).toEqual({ frames: [{ frameId, title: 'Card', width: 400, height: 300 }] })
  })

  it('does not count a read from another turn or from before the step', async () => {
    const { store, chatId, use, frameId } = await takenBack()
    await use('read_canvas', { frameId }, undefined, 'turn_3')
    await expect(use('write_frame', { ...card, frameId }, undefined, 'turn_4')).rejects.toThrow(refusal(frameId))
    await use('read_canvas', { frameId }, undefined, 'turn_4')
    await stepCanvasFrame(store, chatId, frameId, 'redo')
    await stepCanvasFrame(store, chatId, frameId, 'undo')
    await expect(use('write_frame', { ...card, frameId }, undefined, 'turn_4')).rejects.toThrow(refusal(frameId))
  })

  it('never refuses a frame that is not taken back', async () => {
    const { store, chatId, use, frameId } = await takenBack()
    await stepCanvasFrame(store, chatId, frameId, 'redo')
    expect(await use('write_frame', { ...card, frameId }, undefined, 'turn_3')).toMatchObject({ frameId })
  })

  it('announces a step and keeps it in order with a write', async () => {
    const { store, chatId, frameId } = await takenBack()
    const titles: unknown[] = []
    const announce: CanvasAnnounce = ({ frames, first }) => { titles.push([frames.map((frame) => frame.title), first]) }
    const context = { chatId, agentId: 'sage', turnId: 'turn_2' }
    await useCanvasTool(store, context, 'read_canvas', { frameId })
    await Promise.all([
      useCanvasTool(store, context, 'write_frame', { ...card, title: 'Third', frameId }, { announce }),
      stepCanvasFrame(store, chatId, frameId, 'undo', announce),
    ])
    expect(titles).toEqual([[['Third'], false], [['Card'], false]])
    expect(await stepCanvasFrame(store, chatId, frameId, 'undo', announce)).toBe(false)
    expect(titles).toHaveLength(2)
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
    const { frameId } = await use('write_frame', card) as { frameId: string }
    expect(await use('view_frame', { frameId })).toEqual({ frameId, title: 'Card', width: 400, height: 300, scale: 0.5, picture })
    expect(asked[0]).toMatchObject({ id: frameId, title: 'Card', width: 400, height: 300, style: '', tree: { roots: [expect.any(String)] } })
    expect(changes).toHaveLength(1)
  })

  it('refuses an unknown frame, extra fields and a server with no way to ask', async () => {
    const { store, chatId, use } = await viewing()
    await expect(use('view_frame', { frameId: 'unknown' })).rejects.toThrow('Frame unknown is not on this canvas.')
    await expect(use('view_frame', { frameId: 'a', scale: 2 })).rejects.toThrow('view_frame received invalid fields')
    const { frameId } = await use('write_frame', card) as { frameId: string }
    await expect(useCanvasTool(store, { chatId, agentId: 'sage', turnId: 'turn_1' }, 'view_frame', { frameId }))
      .rejects.toThrow('No Manor window is open to draw the picture. Work from the outline of read_canvas.')
  })

  it('draws the frame as the write sent before it left it', async () => {
    const { use, asked } = await viewing()
    const { frameId } = await use('write_frame', card) as { frameId: string }
    await Promise.all([
      use('write_frame', { ...card, title: 'Replaced', frameId }),
      use('view_frame', { frameId }),
    ])
    expect(asked.map((frame) => frame.title)).toEqual(['Replaced'])
  })

  it('lets an edit land while a window is still drawing', async () => {
    const { store, chatId } = await harness()
    const context = { chatId, agentId: 'sage', turnId: 'turn_1' }
    const { frameId } = await useCanvasTool(store, context, 'write_frame', card) as { frameId: string }
    const never = new Promise<never>(() => {})
    void useCanvasTool(store, context, 'view_frame', { frameId }, { picture: () => never })
    await expect(useCanvasTool(store, context, 'write_frame', { ...card, title: 'Replaced', frameId })).resolves.toMatchObject({ frameId })
  })
})

describe('the canvas through the service', () => {
  async function serviceHarness() {
    const store = createMemoryStore({ agents: roster })
    const dm = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
    const broadcast: ServerMessage[] = []
    const manor = new ManorService({
      store, agents: () => roster, setAgents: () => {}, mcpServers: () => [], setMcpServers: () => {},
      resolveDriver: () => createMockDriver({ deltaDelayMs: 0 }), ensureScratchDir: scratchFor,
      broadcast: (message) => broadcast.push(message),
    })
    const ask = async (message: Parameters<ManorService['handle']>[0]) => {
      const replies: ServerMessage[] = []
      await manor.handle(message, (reply) => replies.push(reply))
      return replies
    }
    return { manor, chatId: dm.id, broadcast, ask }
  }

  it('broadcasts the frames after a tool call and answers the list and a body', async () => {
    const { manor, chatId, broadcast, ask } = await serviceHarness()
    const { frameId } = await manor.useCanvasTool({ chatId, agentId: 'sage', turnId: 'turn_1' }, 'write_frame', card) as { frameId: string }
    const frames = [{ id: frameId, title: 'Card', width: 400, height: 300, revision: expect.any(Number), undo: false, redo: false }]
    expect(broadcast).toEqual([{ type: 'canvas_frames', chatId, frames, first: true }, { type: 'canvas_overview', frames: [{ ...frames[0], chatId }] }])
    expect(await ask({ type: 'get_canvas_frames', chatId, requestId: 'r1' })).toEqual([{ type: 'canvas_frames', chatId, frames, requestId: 'r1' }])
    expect(await ask({ type: 'get_canvas_frame', chatId, frameId, requestId: 'r2' })).toEqual([{
      type: 'canvas_frame', chatId, frameId, requestId: 'r2',
      frame: { id: frameId, title: 'Card', width: 400, height: 300, revision: expect.any(Number), style: '', tree: expect.objectContaining({ roots: [expect.any(String)] }) },
    }])
  })

  it('steps a frame for every client and acks the asking socket', async () => {
    const { manor, chatId, broadcast, ask } = await serviceHarness()
    const { frameId } = await manor.useCanvasTool({ chatId, agentId: 'sage', turnId: 'turn_1' }, 'write_frame', card) as { frameId: string }
    await manor.useCanvasTool({ chatId, agentId: 'sage', turnId: 'turn_2' }, 'write_frame', { ...card, title: 'Second', frameId })
    broadcast.length = 0
    expect(await ask({ type: 'step_canvas_frame', chatId, frameId, direction: 'undo', requestId: 'r1' })).toEqual([{ type: 'ack', requestId: 'r1' }])
    const stepped = [expect.objectContaining({ title: 'Card', undo: false, redo: true })]
    expect(broadcast).toEqual([{ type: 'canvas_frames', chatId, frames: stepped }, { type: 'canvas_overview', frames: stepped }])
    expect(await ask({ type: 'step_canvas_frame', chatId, frameId, direction: 'undo', requestId: 'r2' })).toEqual([{ type: 'ack', requestId: 'r2' }])
    expect(broadcast).toHaveLength(2)
  })

  it('answers an unknown chat or frame with nothing and no notice', async () => {
    const { chatId, ask } = await serviceHarness()
    expect(await ask({ type: 'get_canvas_frames', chatId: 'unknown' })).toEqual([{ type: 'canvas_frames', chatId: 'unknown', frames: [] }])
    expect(await ask({ type: 'get_canvas_frame', chatId, frameId: 'missing' })).toEqual([{ type: 'canvas_frame', chatId, frameId: 'missing', frame: null }])
  })
})
