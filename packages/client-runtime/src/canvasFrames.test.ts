import { describe, expect, it } from 'vitest'
import type { Chat, ServerMessage } from '@manor/contracts'
import { emptyWorkspace, reduce, type WorkspaceState } from './workspaceState'

const summary = (id: string, revision = 1, redo = false) => ({ id, title: `Frame ${id}`, width: 400, height: 300, revision, undo: false, redo })
const body = (chatId: string, id: string, revision = 1): ServerMessage =>
  ({ type: 'canvas_frame', chatId, frameId: id, frame: { id, title: `Frame ${id}`, width: 400, height: 300, revision, style: '', tree: { roots: [] } } })
const apply = (state: WorkspaceState, ...messages: ServerMessage[]) =>
  messages.reduce((next, message) => reduce(next, message, 5), state)

const chat = (id: string): Chat => ({
  id, projectId: null, kind: 'dm', routineId: null, parentChatId: null, sideModel: null, sideEffort: null,
  memberIds: [], agentIds: [], title: id, createdAt: 1, lastMessageAt: 1, lastMessagePreview: null,
  settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null },
})

describe('canvas frames in the workspace', () => {
  it('keeps the list per chat and the same state for an unchanged list', () => {
    const listed = apply(emptyWorkspace, { type: 'canvas_frames', chatId: 'dm', frames: [summary('a')] })
    expect(listed.canvasFrames).toEqual({ dm: [summary('a')] })
    expect(apply(listed, { type: 'canvas_frames', chatId: 'dm', frames: [summary('a')], first: true })).toBe(listed)
    expect(apply(listed, { type: 'canvas_frames', chatId: 'dm', frames: [summary('a', 2)] }).canvasFrames.dm).toEqual([summary('a', 2)])
    expect(apply(listed, { type: 'canvas_frames', chatId: 'dm', frames: [summary('a', 1, true)] }).canvasFrames.dm).toEqual([summary('a', 1, true)])
  })

  it('holds a body, and drops the bodies of frames that left the list', () => {
    const held = apply(emptyWorkspace,
      { type: 'canvas_frames', chatId: 'dm', frames: [summary('a'), summary('b')] },
      { type: 'canvas_frames', chatId: 'other', frames: [summary('c')] },
      body('dm', 'a'), body('dm', 'b'), body('other', 'c'))
    expect(Object.keys(held.canvasBodies)).toEqual(['a', 'b', 'c'])
    expect(held.canvasBodies.a).toEqual({ chatId: 'dm', frame: { id: 'a', title: 'Frame a', width: 400, height: 300, revision: 1, style: '', tree: { roots: [] } } })
    const removed = apply(held, { type: 'canvas_frames', chatId: 'dm', frames: [summary('b')] })
    expect(Object.keys(removed.canvasBodies)).toEqual(['b', 'c'])
  })

  it('keeps a null answer for a listed frame and ignores an answer for a frame that left the list', () => {
    const listed = apply(emptyWorkspace, { type: 'canvas_frames', chatId: 'dm', frames: [summary('a')] })
    const unreadable = apply(listed, { type: 'canvas_frame', chatId: 'dm', frameId: 'a', frame: null })
    expect(unreadable.canvasBodies).toEqual({ a: { chatId: 'dm', frame: null } })
    expect(apply(listed, body('dm', 'gone'))).toBe(listed)
  })

  it('drops the canvas of a chat that left the directory and keeps the others', () => {
    const held = apply(emptyWorkspace,
      { type: 'canvas_frames', chatId: 'dm', frames: [summary('a')] },
      { type: 'canvas_frames', chatId: 'other', frames: [summary('c')] },
      body('dm', 'a'), body('other', 'c'))
    const after = apply(held, { type: 'directory', projects: [], chats: [chat('other')], workHandoffs: [] })
    expect(Object.keys(after.canvasFrames)).toEqual(['other'])
    expect(Object.keys(after.canvasBodies)).toEqual(['c'])
  })

  it('holds the body of a frame without a chat once the overview lists it, across a directory', () => {
    const loose = { ...summary('free'), chatId: null }
    const before = apply(emptyWorkspace, { type: 'canvas_frame', chatId: null, frameId: 'free', frame: null })
    expect(before).toBe(emptyWorkspace)
    const held = apply(emptyWorkspace,
      { type: 'canvas_overview', frames: [loose, { ...summary('a'), chatId: 'dm' }] },
      { type: 'canvas_frame', chatId: null, frameId: 'free', frame: null },
      body('dm', 'a'),
      { type: 'directory', projects: [], chats: [chat('dm')], workHandoffs: [] })
    expect(held.canvasOverview).toEqual([loose, { ...summary('a'), chatId: 'dm' }])
    expect(held.canvasBodies).toEqual({ free: { chatId: null, frame: null }, a: { chatId: 'dm', frame: expect.anything() } })
    expect(apply(held, { type: 'canvas_overview', frames: [loose, { ...summary('a'), chatId: 'dm' }] })).toBe(held)
    expect(apply(held, { type: 'canvas_overview', frames: [loose, { ...summary('a'), chatId: null }] }).canvasOverview?.[1]?.chatId).toBeNull()
    // A deleted chat takes its frames out of the list of every frame; the one without a chat stays.
    const without = apply(held, { type: 'directory', projects: [], chats: [], workHandoffs: [] })
    expect(without.canvasOverview).toEqual([loose])
    expect(without.canvasBodies).toEqual({ free: { chatId: null, frame: null } })
    expect(apply(held, { type: 'canvas_overview', frames: [] }).canvasBodies).toEqual({})
  })
})
