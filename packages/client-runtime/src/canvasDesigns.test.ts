import { describe, expect, it } from 'vitest'
import type { Chat, ServerMessage } from '@manor/contracts'
import { emptyWorkspace, reduce, type WorkspaceState } from './workspaceState'

const place = (id: string, x = 0) => ({ id, title: `Frame ${id}`, x, y: 0, width: 400, height: 300 })
const summary = (id: string, revision = 1, redo = false, frames = [place(`${id}1`)]) =>
  ({ id, title: `Design ${id}`, revision, undo: false, redo, frames })
const overviewOf = (id: string, chatId: string | null, folderId: string | null = null) =>
  ({ ...summary(id), chatId, folderId, savedAt: '2026-12-01T10:00:00.000Z' })
const body = (id: string, revision = 1): ServerMessage => ({
  type: 'canvas_design', designId: id,
  design: { id, title: `Design ${id}`, revision, frames: [{ ...place(`${id}1`), style: '', tree: { roots: [] } }] },
})
const apply = (state: WorkspaceState, ...messages: ServerMessage[]) =>
  messages.reduce((next, message) => reduce(next, message, 5), state)

const chat = (id: string): Chat => ({
  id, projectId: null, kind: 'dm', routineId: null, parentChatId: null, sideModel: null, sideEffort: null,
  memberIds: [], agentIds: [], title: id, createdAt: 1, lastMessageAt: 1, lastMessagePreview: null,
  settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null },
})

describe('canvas designs in the workspace', () => {
  it('keeps the list per chat and the same state for an unchanged list', () => {
    const listed = apply(emptyWorkspace, { type: 'canvas_designs', chatId: 'dm', designs: [summary('a')] })
    expect(listed.canvasDesigns).toEqual({ dm: [summary('a')] })
    expect(apply(listed, { type: 'canvas_designs', chatId: 'dm', designs: [summary('a')], first: true })).toBe(listed)
    expect(apply(listed, { type: 'canvas_designs', chatId: 'dm', designs: [summary('a', 2)] }).canvasDesigns.dm).toEqual([summary('a', 2)])
    expect(apply(listed, { type: 'canvas_designs', chatId: 'dm', designs: [summary('a', 1, true)] }).canvasDesigns.dm).toEqual([summary('a', 1, true)])
    // A frame moved on the design's canvas is a change too.
    const moved = summary('a', 1, false, [place('a1', 50)])
    expect(apply(listed, { type: 'canvas_designs', chatId: 'dm', designs: [moved] }).canvasDesigns.dm).toEqual([moved])
  })

  it('holds a body, and drops the bodies of designs no list names', () => {
    const held = apply(emptyWorkspace,
      { type: 'canvas_designs', chatId: 'dm', designs: [summary('a'), summary('b')] },
      { type: 'canvas_designs', chatId: 'other', designs: [summary('c')] },
      body('a'), body('b'), body('c'))
    expect(Object.keys(held.canvasBodies)).toEqual(['a', 'b', 'c'])
    expect(held.canvasBodies.a?.frames[0]?.id).toBe('a1')
    const removed = apply(held, { type: 'canvas_designs', chatId: 'dm', designs: [summary('b')] })
    expect(Object.keys(removed.canvasBodies)).toEqual(['b', 'c'])
  })

  it('keeps a null answer for a listed design and ignores an answer for one no list names', () => {
    const listed = apply(emptyWorkspace, { type: 'canvas_designs', chatId: 'dm', designs: [summary('a')] })
    expect(apply(listed, { type: 'canvas_design', designId: 'a', design: null }).canvasBodies).toEqual({ a: null })
    expect(apply(listed, body('gone'))).toBe(listed)
  })

  it('keeps the overview with its folders and the same state when nothing changed', () => {
    const folders = [{ id: 'f1', name: 'Manor', projectId: 'p1' }]
    const designs = [overviewOf('free', null), overviewOf('a', 'dm', 'f1')]
    const held = apply(emptyWorkspace, { type: 'canvas_overview', designs, folders }, body('free'))
    expect(held.canvasOverview).toEqual({ designs, folders })
    expect(Object.keys(held.canvasBodies)).toEqual(['free'])
    expect(apply(held, { type: 'canvas_overview', designs, folders })).toBe(held)
    const renamed = apply(held, { type: 'canvas_overview', designs, folders: [{ ...folders[0]!, name: 'Manor app' }] })
    expect(renamed.canvasOverview?.folders[0]?.name).toBe('Manor app')
    expect(renamed.canvasOverview?.designs).toBe(held.canvasOverview?.designs)
    const moved = apply(held, { type: 'canvas_overview', designs: [overviewOf('free', null, 'f1'), designs[1]!], folders })
    expect(moved.canvasOverview?.designs[0]?.folderId).toBe('f1')
    expect(apply(held, { type: 'canvas_overview', designs: [], folders }).canvasBodies).toEqual({})
  })

  it('drops a deleted chat\'s designs outside a folder and keeps those in a folder', () => {
    const designs = [overviewOf('loose', 'dm'), overviewOf('kept', 'dm', 'f1'), overviewOf('free', null)]
    const held = apply(emptyWorkspace,
      { type: 'canvas_overview', designs, folders: [{ id: 'f1', name: 'Mine', projectId: null }] },
      { type: 'canvas_designs', chatId: 'dm', designs: [summary('loose'), summary('kept')] },
      { type: 'canvas_designs', chatId: 'other', designs: [summary('c')] },
      body('loose'), body('kept'), body('free'), body('c'))
    const after = apply(held, { type: 'directory', projects: [], chats: [chat('other')], workHandoffs: [] })
    expect(Object.keys(after.canvasDesigns)).toEqual(['other'])
    expect(after.canvasOverview?.designs.map((design) => design.id)).toEqual(['kept', 'free'])
    expect(Object.keys(after.canvasBodies).sort()).toEqual(['c', 'free', 'kept'])
  })
})
