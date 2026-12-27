import { randomInt } from 'node:crypto'
import {
  CANVAS_DESIGN_LIMITS, CANVAS_LIMITS, framePlaces, importHtml, nextFramePlace, outlineLayers, parseDesignBody, parseFramePlace, parseLayerTree,
  removeLayer, sanitizeStyle, sanitizeTree, setLayerStyle, setLayerText, type CanvasDesignBody, type CanvasDesignFrame, type CanvasFramePlace, type CanvasLayerTree,
} from '@manor/canvas'
import {
  CANVAS_NAME_CHARS, CANVAS_NEW_FRAME, HOME_PROJECT_ID,
  type CanvasDesign, type CanvasDesignSummary, type CanvasFolder, type CanvasFrame, type CanvasOverviewDesign,
} from '@manor/contracts'
import { z } from 'zod'
import { NO_CANVAS_WINDOW, type CanvasPicture } from './canvasPictures.js'
import type { CanvasDesignRow, Store } from './store.js'

export const CANVAS_TOOL_NAMES = ['read_canvas', 'write_frame', 'edit_layers', 'remove_frame', 'view_frame'] as const
export type CanvasToolName = (typeof CANVAS_TOOL_NAMES)[number]

const IdSchema = z.string().min(1).max(200)
const Coordinate = z.number().int().min(-CANVAS_DESIGN_LIMITS.reach).max(CANVAS_DESIGN_LIMITS.reach)

const CanvasReadInputSchema = z.object({
  folderId: IdSchema.optional(),
  designId: IdSchema.optional(),
  frameId: IdSchema.optional(),
  layerId: IdSchema.optional(),
}).strict()
  .refine((input) => input.frameId === undefined || input.designId !== undefined, 'read_canvas needs the designId of the frame')
  .refine((input) => input.layerId === undefined || input.frameId !== undefined, 'read_canvas needs the frameId of the layer')
  .refine((input) => input.folderId === undefined || input.designId === undefined, 'read_canvas takes a folderId or a designId, not both')

const CanvasWriteInputSchema = z.object({
  title: z.string().trim().min(1).max(CANVAS_NEW_FRAME.titleChars),
  width: z.number().int().min(1).max(CANVAS_NEW_FRAME.maxSide),
  height: z.number().int().min(1).max(CANVAS_NEW_FRAME.maxSide),
  html: z.string().max(CANVAS_LIMITS.sourceBytes),
  designId: IdSchema.optional(),
  frameId: IdSchema.optional(),
  x: Coordinate.optional(),
  y: Coordinate.optional(),
  design: z.string().trim().min(1).max(CANVAS_NAME_CHARS).optional(),
  folderId: IdSchema.optional(),
}).strict()
  .refine((input) => input.frameId === undefined || input.designId !== undefined, 'write_frame needs the designId of the frame')
  .refine((input) => input.designId === undefined || (input.design === undefined && input.folderId === undefined), 'design and folderId only name a new design')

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
  designId: IdSchema,
  frameId: IdSchema.optional(),
  edits: z.array(CanvasEditSchema).min(1).max(100),
}).strict()

const CanvasFrameInputSchema = z.object({ designId: IdSchema, frameId: IdSchema.optional() }).strict()

/** Which chat, persona and turn a call acts for; it comes from the capability, never the model. */
export type CanvasToolContext = { chatId: string; botId: string; turnId: string }

const ID_LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const ID_CHARACTERS = `${ID_LETTERS}0123456789`

/** A design or frame id in the style of a layer id: ten characters that start with a letter. */
function newCanvasId() {
  return Array.from({ length: 10 }, (_, index) => {
    const pool = index === 0 ? ID_LETTERS : ID_CHARACTERS
    return pool.charAt(randomInt(pool.length))
  }).join('')
}

/**
 * Whether a turn in `chatId` reaches a design: one made in its own chat, or any design that
 * sits in a folder. A design in no folder stays with the chat it was made in, so one made
 * from the Design door without a folder reaches no bot. A null `chatId` is the user, who
 * reaches every design.
 */
const reachable = (design: Pick<CanvasDesignRow, 'chatId' | 'folderId'>, chatId: string | null) =>
  chatId === null || design.chatId === chatId || design.folderId !== null

const notReached = (designId: string) => new Error(`Design ${designId} is not in this conversation or in a folder.`)

/** A stored design this call reaches, with its body checked; a body that does not read back is a plain error, not a crash. */
async function loadDesign(store: Store, chatId: string | null, designId: string) {
  const design = await store.loadCanvasDesign(designId)
  if (design === undefined || !reachable(design, chatId)) throw notReached(designId)
  try {
    return { ...design, body: parseDesignBody(JSON.parse(design.body)) }
  } catch {
    throw new Error(`Design ${designId} could not be read.`)
  }
}

type LoadedDesign = Awaited<ReturnType<typeof loadDesign>>

/** The named frame of a design, or its only one when none is named. */
function frameOf(design: LoadedDesign, frameId: string | undefined): CanvasDesignFrame {
  const frames = design.body.frames
  if (frameId === undefined) {
    if (frames.length === 1 && frames[0] !== undefined) return frames[0]
    throw new Error(`Design ${design.id} holds ${frames.length} frames. Name one with its frameId.`)
  }
  const frame = frames.find((held) => held.id === frameId)
  if (frame === undefined) throw new Error(`Frame ${frameId} is not in design ${design.id}.`)
  return frame
}

/** The frames' places as a list carries them; a row whose places do not read lists none. */
function placesOf(row: Pick<CanvasDesignRow, 'frames'>): CanvasFramePlace[] {
  try {
    const value: unknown = JSON.parse(row.frames)
    return Array.isArray(value) ? value.map((place) => parseFramePlace(place)) : []
  } catch {
    return []
  }
}

/** The outline a bot reads ids from, with a note when it was cut. */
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

const summaryOf = ({ id, title, revision, undo, redo, ...row }: CanvasDesignRow): CanvasDesignSummary =>
  ({ id, title, revision, undo, redo, frames: placesOf(row) })

/** The designs made in a chat as the Design panel lists them, oldest first. */
export async function canvasDesignsFor(store: Store, chatId: string): Promise<CanvasDesignSummary[]> {
  return (await store.listCanvasDesigns(chatId)).map(summaryOf)
}

/** Every design and folder in the house as the Design door lists them, the design changed last first. */
export async function canvasOverviewFor(store: Store): Promise<{ designs: CanvasOverviewDesign[]; folders: CanvasFolder[] }> {
  const designs = (await store.listAllCanvasDesigns()).map((row) => ({ ...summaryOf(row), chatId: row.chatId, folderId: row.folderId, savedAt: row.savedAt }))
  return { designs, folders: await store.listCanvasFolders() }
}

/** One design with its frames' bodies for the Design door and panel; null when it is gone or does not read back. */
export async function canvasDesignFor(store: Store, designId: string): Promise<CanvasDesign | null> {
  try {
    const { id, title, revision, body } = await loadDesign(store, null, designId)
    return { id, title, revision, frames: body.frames.map((frame) => ({ ...frame })), ...(body.background === undefined ? {} : { background: body.background }) }
  } catch {
    return null
  }
}

/**
 * Told after each canvas change: the designs of the chat the changed design was made in, when
 * it has one, and every design and folder in the house. `first` when a new design is that
 * chat's only live one.
 */
export type CanvasAnnounce = (change: {
  chatId: string | null
  designs: CanvasDesignSummary[]
  first: boolean
  overview: Awaited<ReturnType<typeof canvasOverviewFor>>
}) => void

/** Draws a frame in an open web window for `view_frame`; rejects with the message the model reads. */
export type CanvasPictureOf = (frame: CanvasFrame) => Promise<CanvasPicture>

/** What a canvas call may reach beyond the store: the clients to tell, the window to draw in. */
export type CanvasToolReach = { announce?: CanvasAnnounce; picture?: CanvasPictureOf }

let canvasTail: Promise<unknown> = Promise.resolve()

/**
 * Runs after every earlier canvas change, whether those failed or not. One line for the
 * house rather than one per chat: a design in a folder is reached from many chats, and each
 * call reads a design before it saves it.
 */
async function inCanvasOrder<T>(run: () => Promise<T>): Promise<T> {
  const current = canvasTail.then(run)
  canvasTail = current.catch(() => undefined)
  return current
}

/** Tells the clients once a change has landed; a failed read or listener must not fail that change. */
async function announceChange(store: Store, chatId: string | null, announce: CanvasAnnounce | undefined, created = false) {
  if (announce === undefined) return
  try {
    const designs = chatId === null ? [] : await canvasDesignsFor(store, chatId)
    announce({ chatId, designs, first: created && designs.length === 1, overview: await canvasOverviewFor(store) })
  } catch {
    // The next write or the panel's own request brings the lists.
  }
}

/** The clients hear the folders again after a project changed, since a project's folder follows it. */
export async function announceCanvasFolders(store: Store, announce: CanvasAnnounce | undefined) {
  await announceChange(store, null, announce)
}

/**
 * The author of a revision the user made by hand in the canvas editor. No persona has an
 * empty id, so a revision saved by a bot never reads as the user's.
 */
export const HAND_EDIT_AUTHOR = ''

/** A design the bot must read before it changes it: the user took it back, or edited it by hand since a bot's last write. */
const guarded = (design: { redo: boolean; botId: string }) => design.redo || design.botId === HAND_EDIT_AUTHOR

/**
 * The guarded designs a chat's turn has since read with read_canvas and a designId. A write,
 * edit or removal of such a design waits for that read, so a bot never silently brings
 * back what was undone or writes over what the user changed. Another turn's read starts the
 * set anew, and a step or a hand edit forgets its design in every chat.
 */
const turnReads = new Map<string, { turnId: string; designs: Set<string> }>()

function noteRead({ chatId, turnId }: CanvasToolContext, designId: string) {
  const held = turnReads.get(chatId)
  if (held?.turnId === turnId) held.designs.add(designId)
  else turnReads.set(chatId, { turnId, designs: new Set([designId]) })
}

function forgetReads(designId: string) {
  for (const held of turnReads.values()) held.designs.delete(designId)
}

function refuseUnread({ chatId, turnId }: CanvasToolContext, design: { id: string; redo: boolean; botId: string }) {
  if (!guarded(design)) return
  const held = turnReads.get(chatId)
  if (held?.turnId === turnId && held.designs.has(design.id)) return
  throw new Error(design.redo
    ? `The user took design ${design.id} back to an earlier version. Read it with read_canvas before you change it.`
    : `The user changed design ${design.id} by hand. Read it with read_canvas before you change it.`)
}

const TAKEN_BACK = 'The user took this design back to an earlier version.'
const HAND_EDITED = 'The user changed this design by hand since the last bot write.'

/** The notes a read carries about what the user did to a design. */
const userNotes = (design: { redo: boolean; botId: string }) => ({
  ...(design.redo ? { undone: TAKEN_BACK } : {}),
  ...(design.botId === HAND_EDIT_AUTHOR ? { edited: HAND_EDITED } : {}),
})

/** Stores a design as its newest revision, checked against the design limits first. */
async function saveDesign(store: Store, designId: string, design: CanvasDesignBody, by: { turnId: string; botId: string }, place?: { chatId: string | null; folderId: string | null; title: string }) {
  const body = parseDesignBody(design)
  await store.saveCanvasDesign({ id: designId, frames: JSON.stringify(framePlaces(body)), body: JSON.stringify(body) }, by, place)
}

/** The folder a design made in this chat starts in: its project's folder, else none. */
async function defaultFolder(store: Store, chatId: string | null) {
  if (chatId === null) return null
  const projectId = (await store.getChat(chatId))?.projectId
  if (projectId == null || projectId === HOME_PROJECT_ID) return null
  return (await store.canvasFolderOfProject(projectId))?.id ?? null
}

/** A folder named by a caller, checked to exist. */
async function knownFolder(store: Store, folderId: string) {
  const folders = await store.listCanvasFolders()
  if (!folders.some((folder) => folder.id === folderId)) throw new Error(`Folder ${folderId} does not exist.`)
  return folderId
}

/**
 * Undo and Redo of a design. In the canvas order, so a step never lands between a bot's
 * read and its save, and announced as a write is. False when nothing moved.
 */
export async function stepCanvasDesign(store: Store, designId: string, direction: 'undo' | 'redo', announce?: CanvasAnnounce): Promise<boolean> {
  return inCanvasOrder(async () => {
    const held = await store.loadCanvasDesign(designId)
    if (held === undefined || !await store.stepCanvasDesign(designId, direction)) return false
    forgetReads(designId)
    await announceChange(store, held.chatId, announce)
    return true
  })
}

/** A new id each call, for the one revision a design made by hand starts with. */
const newEditId = () => Array.from({ length: 12 }, () => ID_CHARACTERS.charAt(randomInt(ID_CHARACTERS.length))).join('')

/** What an empty frame starts as: white, with a plain sans face, since a frame inherits nothing from the app. */
const NEW_FRAME_STYLE = sanitizeStyle('background-color: white; color: black; font-family: system-ui, sans-serif').style

/**
 * An empty design of one frame the user starts by hand, in a chat or, with a null `chatId`,
 * in none. It goes into `folderId` when that is given (null for none), else into the chat's
 * project folder. It is the user's revision from the start, so a bot reads it before it
 * changes it. `created` hears the id before the clients hear the lists.
 */
export async function createHandDesign(store: Store, chatId: string | null, folderId: string | null | undefined, { announce, created }: { announce?: CanvasAnnounce; created?: (designId: string) => void } = {}) {
  return inCanvasOrder(async () => {
    const designId = newCanvasId()
    const { title, width, height } = CANVAS_NEW_FRAME
    const folder = folderId === undefined ? await defaultFolder(store, chatId) : folderId === null ? null : await knownFolder(store, folderId)
    const frame = { id: newCanvasId(), title: 'Frame 1', x: 0, y: 0, width, height, style: NEW_FRAME_STYLE, tree: { roots: [], layers: {} } }
    await saveDesign(store, designId, { frames: [frame] }, { turnId: `edit:${newEditId()}`, botId: HAND_EDIT_AUTHOR }, { chatId, folderId: folder, title })
    created?.(designId)
    // Never `first`: the user made it where they already look, so no window owes them a reveal.
    await announceChange(store, chatId, announce)
    return designId
  })
}

/** The user removes a design, as `remove_frame` without a frame does for a bot. False when no live design had that id. */
export async function removeHandDesign(store: Store, designId: string, announce?: CanvasAnnounce): Promise<boolean> {
  return inCanvasOrder(async () => {
    const held = await store.loadCanvasDesign(designId)
    if (held === undefined || !await store.removeCanvasDesign(designId)) return false
    forgetReads(designId)
    await announceChange(store, held.chatId, announce)
    return true
  })
}

/** The user renames or moves a design, or changes a folder; the lists follow. Throws with what the user reads. */
export async function changeCanvasPlaces(
  store: Store,
  change:
    | { kind: 'rename_design'; designId: string; title: string }
    | { kind: 'move_design'; designId: string; folderId: string | null }
    | { kind: 'create_folder'; name: string }
    | { kind: 'rename_folder'; folderId: string; name: string }
    | { kind: 'remove_folder'; folderId: string },
  announce?: CanvasAnnounce,
) {
  return inCanvasOrder(async () => {
    let chatId: string | null = null
    if (change.kind === 'rename_design' || change.kind === 'move_design') {
      const held = await store.loadCanvasDesign(change.designId)
      if (held === undefined) throw new Error('This design no longer exists.')
      chatId = held.chatId
      if (change.kind === 'rename_design') await store.renameCanvasDesign(change.designId, change.title)
      else if (!await store.moveCanvasDesign(change.designId, change.folderId)) throw new Error('This design no longer exists.')
    } else if (change.kind === 'create_folder') {
      await store.createCanvasFolder(change.name)
    } else if (change.kind === 'rename_folder') {
      if (!await store.renameCanvasFolder(change.folderId, change.name)) throw new Error('This folder no longer exists.')
    } else if (!await store.removeCanvasFolder(change.folderId)) {
      throw new Error('This folder no longer exists.')
    }
    await announceChange(store, chatId, announce)
  })
}

/** One save from the canvas editor, as the client sent it: every frame with its place, style and layers. */
export type CanvasHandEdit = { designId: string; editId: string; baseRevision: number; frames: readonly unknown[]; background?: string | undefined }

/** A frame's typed name as stored, or the default when it is empty. */
const frameName = (title: string) => title.trim().slice(0, CANVAS_NEW_FRAME.titleChars).trim() || 'Frame'

/**
 * Stores a design the user edited by hand as a revision made by the user. Every save of one
 * editor opening carries the same `editId` and replaces the revision the one before made,
 * so a long editing stretch costs the design's history one revision, not one per drag.
 * Refused when the design no longer shows `baseRevision`, so a save never lands on a
 * bot's write the editor did not see. A revision this same opening made is its own save whose
 * answer got lost, so the retry replaces it. Every frame passes the same checks and allowlists
 * as a bot's HTML. `saved` hears the new revision before the clients hear the list.
 */
export async function saveHandEdit(store: Store, edit: CanvasHandEdit, { announce, saved }: { announce?: CanvasAnnounce; saved?: (revision: number) => void } = {}) {
  const { designId } = edit
  const turnId = `edit:${edit.editId}`
  return inCanvasOrder(async () => {
    const held = await store.loadCanvasDesign(designId)
    if (held === undefined) throw notReached(designId)
    if (held.revision !== edit.baseRevision && held.turnId !== turnId) throw new Error('This design changed since you opened it. Your latest edits were not saved.')
    let frames: CanvasDesignFrame[]
    try {
      // saveDesign checks the cleaned frames again: the allowlists can rewrite a style past what a stored tree may hold.
      const parsed = parseDesignBody({ frames: edit.frames, background: edit.background })
      frames = parsed.frames.map((frame) => ({
        ...frame,
        title: frameName(frame.title),
        style: sanitizeStyle(frame.style).style,
        tree: sanitizeTree(frame.tree).tree,
      }))
      await saveDesign(store, designId, { ...parsed, frames }, { turnId, botId: HAND_EDIT_AUTHOR })
    } catch (error) {
      throw new Error(`The edited design was not saved: ${error instanceof Error ? error.message : String(error)}`)
    }
    // A read from before this edit no longer covers it.
    forgetReads(designId)
    const revision = (await store.loadCanvasDesign(designId))?.revision
    if (revision === undefined) throw notReached(designId)
    saved?.(revision)
    await announceChange(store, held.chatId, announce)
    return revision
  })
}

/** The design a successful tool call wrote or changed; null for a read, a picture or a removed design. */
export function changedDesignId(tool: CanvasToolName, result: unknown): string | null {
  if (tool !== 'write_frame' && tool !== 'edit_layers' && tool !== 'remove_frame') return null
  if (typeof result !== 'object' || result === null || !('designId' in result) || typeof result.designId !== 'string') return null
  return 'removed' in result && result.removed === 'design' ? null : result.designId
}

/**
 * The one seam behind the canvas tools. A call reaches the designs of its own chat and every
 * design in a folder, and the calls run one after another: a model sends edits side by side,
 * and each reads the design before it saves it. A write announces inside that order, so two
 * fast writes reach the clients in the order they landed.
 */
export async function useCanvasTool(store: Store, context: CanvasToolContext, tool: CanvasToolName, input: unknown, { announce, picture }: CanvasToolReach = {}) {
  const { chatId } = context
  if (tool === 'view_frame') {
    const { designId, frameId } = fieldsOf(tool, CanvasFrameInputSchema, input)
    // Read in the canvas order, so the picture shows the writes sent before it. Drawn
    // outside it: a window that is slow to answer must not hold up the edits.
    const { design, frame } = await inCanvasOrder(async () => {
      const design = await loadDesign(store, chatId, designId)
      return { design, frame: frameOf(design, frameId) }
    })
    if (picture === undefined) throw new Error(NO_CANVAS_WINDOW)
    const { title, width, height, style, tree } = frame
    const drawn = await picture({ id: frame.id, title, width, height, revision: design.revision, style, tree })
    return { designId, frameId: frame.id, title, width, height, scale: drawn.scale, picture: drawn.picture }
  }
  return inCanvasOrder(async () => {
    const { result, changed } = await runCanvasTool(store, context, tool, input)
    if (changed !== undefined) await announceChange(store, changed.chatId, announce, changed.created)
    return result
  })
}

/** What a design reads as in a list a bot gets. */
const listedDesign = (row: CanvasDesignRow, folders: ReadonlyMap<string, string>) => ({
  designId: row.id,
  title: row.title,
  ...(row.folderId === null ? {} : { folder: folders.get(row.folderId) ?? row.folderId }),
  frames: placesOf(row).map(({ id, title, width, height }) => ({ frameId: id, title, width, height })),
  ...userNotes(row),
})

async function runCanvasTool(store: Store, context: CanvasToolContext, tool: Exclude<CanvasToolName, 'view_frame'>, input: unknown): Promise<{ result: unknown; changed?: { chatId: string | null; created: boolean } }> {
  const { chatId } = context
  const by = { turnId: context.turnId, botId: context.botId }

  if (tool === 'read_canvas') {
    const { folderId, designId, frameId, layerId } = fieldsOf(tool, CanvasReadInputSchema, input)
    if (designId === undefined) {
      const folders = await store.listCanvasFolders()
      const names = new Map(folders.map((folder) => [folder.id, folder.name]))
      const all = await store.listAllCanvasDesigns()
      if (folderId !== undefined) {
        const folder = folders.find((held) => held.id === folderId)
        if (folder === undefined) throw new Error(`Folder ${folderId} does not exist.`)
        return { result: { folderId, name: folder.name, designs: all.filter((row) => row.folderId === folderId).map((row) => listedDesign(row, names)) } }
      }
      const counts = new Map<string, number>()
      for (const row of all) if (row.folderId !== null) counts.set(row.folderId, (counts.get(row.folderId) ?? 0) + 1)
      return {
        result: {
          designs: (await store.listCanvasDesigns(chatId)).map((row) => listedDesign(row, names)),
          folders: folders.map((folder) => ({ folderId: folder.id, name: folder.name, designs: counts.get(folder.id) ?? 0 })),
        },
      }
    }
    const design = await loadDesign(store, chatId, designId)
    const notes = userNotes(design)
    const read = frameId === undefined
      ? {
        designId, title: design.title, ...notes,
        frames: design.body.frames.map((frame) => ({ frameId: frame.id, title: frame.title, x: frame.x, y: frame.y, width: frame.width, height: frame.height, style: frame.style, ...outlineOf(frame.tree) })),
      }
      : (() => {
        const frame = frameOf(design, frameId)
        return { designId, frameId, title: frame.title, x: frame.x, y: frame.y, width: frame.width, height: frame.height, ...notes, style: frame.style, ...outlineOf(frame.tree, layerId) }
      })()
    // Noted only once the answer is built: a read that failed told the bot nothing.
    if (guarded(design)) noteRead(context, designId)
    return { result: read }
  }

  if (tool === 'write_frame') {
    const fields = fieldsOf(tool, CanvasWriteInputSchema, input)
    const { title, width, height, html, designId: named, frameId: replaced } = fields
    const imported = importHtml(html)
    if (imported.tree.roots.length === 0) throw new Error('The HTML has nothing to draw.')
    // Checked as a stored tree too, so what is saved always reads back within the byte budget.
    const tree = parseLayerTree(imported.tree)
    const drawn = { title, width, height, style: imported.frameStyle, tree }
    if (named === undefined) {
      const designId = newCanvasId()
      const frame = { ...drawn, id: newCanvasId(), x: fields.x ?? 0, y: fields.y ?? 0 }
      const folderId = fields.folderId === undefined ? await defaultFolder(store, chatId) : await knownFolder(store, fields.folderId)
      await saveDesign(store, designId, { frames: [frame] }, by, { chatId, folderId, title: fields.design ?? title })
      return {
        result: { designId, frameId: frame.id, title, width, height, x: frame.x, y: frame.y, ...outlineOf(tree), dropped: imported.dropped },
        changed: { chatId, created: true },
      }
    }
    const design = await loadDesign(store, chatId, named)
    refuseUnread(context, design)
    const frames = design.body.frames
    const old = replaced === undefined ? undefined : frameOf(design, replaced)
    const place = old ?? nextFramePlace(frames)
    const frame = { ...drawn, id: old?.id ?? newCanvasId(), x: fields.x ?? place.x, y: fields.y ?? place.y }
    await saveDesign(store, named, { ...design.body, frames: old === undefined ? [...frames, frame] : frames.map((held) => (held.id === old.id ? frame : held)) }, by)
    return {
      result: { designId: named, frameId: frame.id, title, width, height, x: frame.x, y: frame.y, ...outlineOf(tree), dropped: imported.dropped },
      changed: { chatId: design.chatId, created: false },
    }
  }

  if (tool === 'edit_layers') {
    const { designId, frameId, edits } = fieldsOf(tool, CanvasEditInputSchema, input)
    const design = await loadDesign(store, chatId, designId)
    refuseUnread(context, design)
    const frame = frameOf(design, frameId)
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
    const next = design.body.frames.map((held) => (held.id === frame.id ? { ...held, tree } : held))
    await saveDesign(store, designId, { ...design.body, frames: next }, by)
    return { result: { designId, frameId: frame.id, layers: Object.keys(tree.layers).length, dropped }, changed: { chatId: design.chatId, created: false } }
  }

  const { designId, frameId } = fieldsOf(tool, CanvasFrameInputSchema, input)
  const design = await loadDesign(store, chatId, designId)
  refuseUnread(context, design)
  const changed = { chatId: design.chatId, created: false }
  if (frameId !== undefined && design.body.frames.length > 1) {
    const frame = frameOf(design, frameId)
    await saveDesign(store, designId, { ...design.body, frames: design.body.frames.filter((held) => held.id !== frame.id) }, by)
    return { result: { removed: 'frame', designId, frameId }, changed }
  }
  if (frameId !== undefined) frameOf(design, frameId)
  if (!await store.removeCanvasDesign(designId)) throw notReached(designId)
  forgetReads(designId)
  return { result: { removed: 'design', designId }, changed }
}
