import { randomInt } from 'node:crypto'
import { CANVAS_LIMITS, importHtml, outlineLayers, parseLayerTree, removeLayer, sanitizeStyle, sanitizeTree, setLayerStyle, setLayerText, type CanvasLayerTree } from '@manor/canvas'
import type { CanvasFrame, CanvasFrameSummary } from '@manor/contracts'
import { z } from 'zod'
import { NO_CANVAS_WINDOW, type CanvasPicture } from './canvasPictures.js'
import type { Store } from './store.js'

export const CANVAS_TOOL_NAMES = ['read_canvas', 'write_frame', 'edit_layers', 'remove_frame', 'view_frame'] as const
export type CanvasToolName = (typeof CANVAS_TOOL_NAMES)[number]

const IdSchema = z.string().min(1).max(200)

const CanvasReadInputSchema = z.object({
  frameId: IdSchema.optional(),
  layerId: IdSchema.optional(),
}).strict().refine((input) => input.layerId === undefined || input.frameId !== undefined, 'read_canvas needs the frameId of the layer')

const CanvasWriteInputSchema = z.object({
  title: z.string().trim().min(1).max(80),
  width: z.number().int().min(1).max(8000),
  height: z.number().int().min(1).max(8000),
  html: z.string().max(CANVAS_LIMITS.sourceBytes),
  frameId: IdSchema.optional(),
}).strict()

const CanvasEditSchema = z.object({
  layerId: IdSchema,
  text: z.string().optional(),
  style: z.record(z.string(), z.string().nullable()).optional(),
  remove: z.literal(true).optional(),
}).strict().refine(
  (edit) => [edit.text, edit.style, edit.remove].filter((field) => field !== undefined).length === 1,
  'each edit takes exactly one of text, style and remove: true',
)

const CanvasEditInputSchema = z.object({
  frameId: IdSchema,
  edits: z.array(CanvasEditSchema).min(1).max(100),
}).strict()

const CanvasFrameInputSchema = z.object({ frameId: IdSchema }).strict()

/** Which chat, persona and turn a call acts for; it comes from the capability, never the model. */
export type CanvasToolContext = { chatId: string; agentId: string; turnId: string }

const ID_LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const ID_CHARACTERS = `${ID_LETTERS}0123456789`

/** A frame id in the style of a layer id: ten characters that start with a letter. */
function newFrameId() {
  return Array.from({ length: 10 }, (_, index) => {
    const pool = index === 0 ? ID_LETTERS : ID_CHARACTERS
    return pool.charAt(randomInt(pool.length))
  }).join('')
}

const notOnCanvas = (frameId: string) => new Error(`Frame ${frameId} is not on this canvas.`)

/** A stored frame with its body checked; a body that does not read back is a plain error, not a crash. */
async function loadFrame(store: Store, chatId: string, frameId: string) {
  const frame = await store.loadCanvasFrame(chatId, frameId)
  if (frame === undefined) throw notOnCanvas(frameId)
  try {
    const body: unknown = JSON.parse(frame.body)
    if (typeof body !== 'object' || body === null || !('style' in body) || typeof body.style !== 'string' || !('tree' in body)) throw new Error('no body')
    return { ...frame, style: body.style, tree: parseLayerTree(body.tree) }
  } catch {
    throw new Error(`Frame ${frameId} could not be read.`)
  }
}

/** The outline an agent reads ids from, with a note when it was cut. */
function outlineOf(tree: CanvasLayerTree, root?: string) {
  const outline = outlineLayers(tree, root === undefined ? {} : { root })
  return {
    layers: outline.layers,
    outline: outline.text,
    ...(outline.shown < outline.layers
      ? { note: `The outline shows ${outline.shown} of ${outline.layers} layers. Read a part in full with read_canvas and its layerId.` }
      : {}),
  }
}

/** The arguments of one tool, or an error that names the field, which the model reads as the tool's answer. */
function fieldsOf<Schema extends z.ZodTypeAny>(tool: CanvasToolName, schema: Schema, input: unknown): z.output<Schema> {
  const parsed = schema.safeParse(input)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  const where = issue === undefined || issue.path.length === 0 ? '' : ` at ${issue.path.join('.')}`
  throw new Error(`${tool} received invalid fields${where}: ${issue?.message ?? 'check the arguments'}.`)
}

/** The frames of a chat as the Canvas panel lists them, oldest first. */
export async function canvasFramesFor(store: Store, chatId: string): Promise<CanvasFrameSummary[]> {
  const frames = await store.listCanvasFrames(chatId)
  return frames.map(({ id, title, width, height, revision, undo, redo }) => ({ id, title, width, height, revision, undo, redo }))
}

/** One frame with its body for the Canvas panel; null when it is gone or does not read back. */
export async function canvasFrameFor(store: Store, chatId: string, frameId: string): Promise<CanvasFrame | null> {
  try {
    const { id, title, width, height, revision, style, tree } = await loadFrame(store, chatId, frameId)
    return { id, title, width, height, revision, style, tree }
  } catch {
    return null
  }
}

/** Told the chat's frames after each canvas write and each Undo or Redo; `first` when a new frame is the chat's only live one. */
export type CanvasAnnounce = (change: { frames: CanvasFrameSummary[]; first: boolean }) => void

/** Draws a frame in an open web window for `view_frame`; rejects with the message the model reads. */
export type CanvasPictureOf = (frame: CanvasFrame) => Promise<CanvasPicture>

/** What a canvas call may reach beyond the store: the clients to tell, the window to draw in. */
export type CanvasToolReach = { announce?: CanvasAnnounce; picture?: CanvasPictureOf }

const chatTails = new Map<string, Promise<unknown>>()

/** Runs after the chat's earlier canvas calls, whether those failed or not. */
async function inChatOrder<T>(chatId: string, run: () => Promise<T>): Promise<T> {
  const current = (chatTails.get(chatId) ?? Promise.resolve()).then(run)
  const settled = current.catch(() => undefined)
  chatTails.set(chatId, settled)
  try {
    return await current
  } finally {
    if (chatTails.get(chatId) === settled) chatTails.delete(chatId)
  }
}

/** Tells the clients the chat's frames once a change has landed; a failed read or listener must not fail that change. */
async function announceFrames(store: Store, chatId: string, announce: CanvasAnnounce | undefined, created: boolean) {
  if (announce === undefined) return
  try {
    const frames = await canvasFramesFor(store, chatId)
    announce({ frames, first: created && frames.length === 1 })
  } catch {
    // The next write or the panel's own request brings the list.
  }
}

/**
 * The author of a revision the user made by hand in the canvas editor. No persona has an
 * empty id, so a revision saved by an agent never reads as the user's.
 */
export const HAND_EDIT_AUTHOR = ''

/** A frame the agent must read before it changes it: the user took it back, or edited it by hand since an agent's last write. */
const guarded = (frame: { redo: boolean; agentId: string }) => frame.redo || frame.agentId === HAND_EDIT_AUTHOR

/**
 * The guarded frames a chat's turn has since read with read_canvas and a frameId. A write,
 * edit or removal of such a frame waits for that read, so an agent never silently brings
 * back what was undone or writes over what the user changed. Another turn's read starts the
 * set anew, and a step or a hand edit forgets its frame.
 */
const turnReads = new Map<string, { turnId: string; frames: Set<string> }>()

function noteRead({ chatId, turnId }: CanvasToolContext, frameId: string) {
  const held = turnReads.get(chatId)
  if (held?.turnId === turnId) held.frames.add(frameId)
  else turnReads.set(chatId, { turnId, frames: new Set([frameId]) })
}

function refuseUnread({ chatId, turnId }: CanvasToolContext, frame: { id: string; redo: boolean; agentId: string }) {
  if (!guarded(frame)) return
  const held = turnReads.get(chatId)
  if (held?.turnId === turnId && held.frames.has(frame.id)) return
  throw new Error(frame.redo
    ? `The user took frame ${frame.id} back to an earlier version. Read it with read_canvas before you change it.`
    : `The user changed frame ${frame.id} by hand. Read it with read_canvas before you change it.`)
}

const TAKEN_BACK = 'The user took this frame back to an earlier version.'
const HAND_EDITED = 'The user changed this frame by hand since the last agent write.'

/** The notes a read carries about what the user did to a frame. */
const userNotes = (frame: { redo: boolean; agentId: string }) => ({
  ...(frame.redo ? { undone: TAKEN_BACK } : {}),
  ...(frame.agentId === HAND_EDIT_AUTHOR ? { edited: HAND_EDITED } : {}),
})

/**
 * Undo and Redo of the Canvas panel. In the chat's order, so a step never lands between an
 * agent's read and its save, and announced as a write is. False when nothing moved.
 */
export async function stepCanvasFrame(store: Store, chatId: string, frameId: string, direction: 'undo' | 'redo', announce?: CanvasAnnounce): Promise<boolean> {
  return inChatOrder(chatId, async () => {
    if (!await store.stepCanvasFrame(chatId, frameId, direction)) return false
    turnReads.get(chatId)?.frames.delete(frameId)
    await announceFrames(store, chatId, announce, false)
    return true
  })
}

/** One save from the canvas editor, as the client sent it. */
export type CanvasHandEdit = { chatId: string; frameId: string; editId: string; baseRevision: number; style: string; tree: unknown }

/**
 * Stores a frame the user edited by hand as a revision made by the user. Every save of one
 * editor opening carries the same `editId` and replaces the revision the one before made,
 * so a long editing stretch costs the frame's history one revision, not one per drag.
 * Refused when the frame no longer shows `baseRevision`, so a save never lands on an
 * agent's write the editor did not see. The tree passes the same checks and allowlists as
 * an agent's HTML. `saved` hears the new revision before the clients hear the list.
 */
export async function saveHandEdit(store: Store, edit: CanvasHandEdit, { announce, saved }: { announce?: CanvasAnnounce; saved?: (revision: number) => void } = {}) {
  const { chatId, frameId } = edit
  return inChatOrder(chatId, async () => {
    const held = await store.loadCanvasFrame(chatId, frameId)
    if (held === undefined) throw notOnCanvas(frameId)
    if (held.revision !== edit.baseRevision) throw new Error('This frame changed since you opened it. Your latest edits were not saved.')
    let tree: CanvasLayerTree
    try {
      // Checked again once cleaned: the allowlists can rewrite a style past what a stored tree may hold.
      tree = parseLayerTree(sanitizeTree(parseLayerTree(edit.tree)).tree)
    } catch (error) {
      throw new Error(`The edited frame was not saved: ${error instanceof Error ? error.message : String(error)}`)
    }
    const style = sanitizeStyle(edit.style).style
    const body = JSON.stringify({ style, tree })
    await store.saveCanvasFrame(chatId, { id: frameId, title: held.title, width: held.width, height: held.height, body }, { turnId: `edit:${edit.editId}`, agentId: HAND_EDIT_AUTHOR })
    // A read from before this edit no longer covers it.
    turnReads.get(chatId)?.frames.delete(frameId)
    const revision = (await store.loadCanvasFrame(chatId, frameId))?.revision
    if (revision === undefined) throw notOnCanvas(frameId)
    saved?.(revision)
    await announceFrames(store, chatId, announce, false)
    return revision
  })
}

/**
 * The one seam behind the canvas tools. Every call stays inside the context's own chat, and
 * the calls of one chat run one after another: a model sends edits side by side, and each
 * reads the frame before it saves it. A write announces inside that order, so two fast
 * writes reach the clients in the order they landed.
 */
export async function useCanvasTool(store: Store, context: CanvasToolContext, tool: CanvasToolName, input: unknown, { announce, picture }: CanvasToolReach = {}) {
  const { chatId } = context
  if (tool === 'view_frame') {
    const { frameId } = fieldsOf(tool, CanvasFrameInputSchema, input)
    // Read in the chat's order, so the picture shows the writes sent before it. Drawn
    // outside it: a window that is slow to answer must not hold up the chat's edits.
    const { title, width, height, revision, style, tree } = await inChatOrder(chatId, () => loadFrame(store, chatId, frameId))
    if (picture === undefined) throw new Error(NO_CANVAS_WINDOW)
    const drawn = await picture({ id: frameId, title, width, height, revision, style, tree })
    return { frameId, title, width, height, scale: drawn.scale, picture: drawn.picture }
  }
  return inChatOrder(chatId, async () => {
    const result = await runCanvasTool(store, context, tool, input)
    if (tool !== 'read_canvas') {
      const created = tool === 'write_frame' && !(typeof input === 'object' && input !== null && 'frameId' in input && input.frameId !== undefined)
      await announceFrames(store, chatId, announce, created)
    }
    return result
  })
}

async function runCanvasTool(store: Store, context: CanvasToolContext, tool: Exclude<CanvasToolName, 'view_frame'>, input: unknown) {
  const { chatId } = context
  const by = { turnId: context.turnId, agentId: context.agentId }

  if (tool === 'read_canvas') {
    const { frameId, layerId } = fieldsOf(tool, CanvasReadInputSchema, input)
    if (frameId === undefined) {
      const frames = await store.listCanvasFrames(chatId)
      return { frames: frames.map((frame) => ({ frameId: frame.id, title: frame.title, width: frame.width, height: frame.height, ...userNotes(frame) })) }
    }
    const frame = await loadFrame(store, chatId, frameId)
    const read = { frameId, title: frame.title, width: frame.width, height: frame.height, ...userNotes(frame), style: frame.style, ...outlineOf(frame.tree, layerId) }
    // Noted only once the answer is built: a read that failed told the agent nothing.
    if (guarded(frame)) noteRead(context, frameId)
    return read
  }

  if (tool === 'write_frame') {
    const { title, width, height, html, frameId: replaced } = fieldsOf(tool, CanvasWriteInputSchema, input)
    if (replaced !== undefined) {
      const held = await store.loadCanvasFrame(chatId, replaced)
      if (held === undefined) throw notOnCanvas(replaced)
      refuseUnread(context, held)
    }
    const imported = importHtml(html)
    if (imported.tree.roots.length === 0) throw new Error('The HTML has nothing to draw.')
    // Checked as a stored tree too, so what is saved always reads back within the byte budget.
    const tree = parseLayerTree(imported.tree)
    const frameId = replaced ?? newFrameId()
    await store.saveCanvasFrame(chatId, { id: frameId, title, width, height, body: JSON.stringify({ style: imported.frameStyle, tree }) }, by)
    return { frameId, title, width, height, ...outlineOf(tree), dropped: imported.dropped }
  }

  if (tool === 'edit_layers') {
    const { frameId, edits } = fieldsOf(tool, CanvasEditInputSchema, input)
    const frame = await loadFrame(store, chatId, frameId)
    refuseUnread(context, frame)
    let tree = frame.tree
    const dropped: string[] = []
    for (const [index, edit] of edits.entries()) {
      try {
        if (edit.text !== undefined) {
          tree = setLayerText(tree, edit.layerId, edit.text)
        } else if (edit.style !== undefined) {
          const result = setLayerStyle(tree, edit.layerId, edit.style)
          tree = result.tree
          dropped.push(...result.dropped)
        } else {
          tree = removeLayer(tree, edit.layerId)
        }
      } catch (error) {
        throw new Error(`Edit ${index + 1} failed, nothing was saved: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    try {
      tree = parseLayerTree(tree)
    } catch (error) {
      throw new Error(`The edited frame was not saved: ${error instanceof Error ? error.message : String(error)}`)
    }
    await store.saveCanvasFrame(chatId, { id: frameId, title: frame.title, width: frame.width, height: frame.height, body: JSON.stringify({ style: frame.style, tree }) }, by)
    return { frameId, layers: Object.keys(tree.layers).length, dropped }
  }

  const { frameId } = fieldsOf(tool, CanvasFrameInputSchema, input)
  const held = await store.loadCanvasFrame(chatId, frameId)
  if (held === undefined) throw notOnCanvas(frameId)
  refuseUnread(context, held)
  if (!await store.removeCanvasFrame(chatId, frameId)) throw notOnCanvas(frameId)
  return { removed: true }
}
