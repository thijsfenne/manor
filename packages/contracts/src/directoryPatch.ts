import type { ServerMessage } from './index.js'

/**
 * The directory is the whole sidebar, broadcast again on every message, turn end and
 * title change while usually one or two chats moved. The server diffs each socket's
 * next listing against the marks of the one that client holds (`diffDirectory`), and the
 * client rebuilds the whole listing from its own copy (`applyDirectoryPatch`), so
 * everything past the socket keeps reading an ordinary `directory`. A client coming back
 * on a new socket names the listing it holds, so the server can patch that one too.
 */
export type DirectoryMessage = Extract<ServerMessage, { type: 'directory' }>
export type DirectoryPatchMessage = Extract<ServerMessage, { type: 'directory_patch' }>

interface ListPatch<T> {
  changed: T[]
  order?: string[]
}

type WholeFields = Pick<DirectoryMessage, 'listing' | 'awaitingInput' | 'runningTurns' | 'nativeSubagents' | 'backgroundChatIds' | 'backgroundWork'>

type DirectoryList = 'projects' | 'chats' | 'workHandoffs' | 'subagents'

/** One list of a listing as a diff reads it: the ids in order, and a stamp per id. */
interface ListMarks {
  ids: string[]
  stamps: unknown[]
}

/**
 * A listing as a later patch needs it: each list's ids in order and, per item, a stamp
 * that differs whenever the item does. Far smaller than the listing, so the server can
 * keep the marks of every listing a client that is away may still hold.
 */
export interface DirectoryMarks {
  projects: ListMarks
  chats: ListMarks
  workHandoffs: ListMarks
  subagents?: ListMarks
}

/** How a listing's items are stamped; the default stamp is the item's own encoding. */
export type DirectoryStamp = (item: { id: string }, list: DirectoryList) => unknown

const NO_MARKS: ListMarks = { ids: [], stamps: [] }

// Directory items are never mutated once built, so an encoding holds for as long as
// its item lives, and a base diffed for every socket in a broadcast is encoded once.
const encodings = new WeakMap<object, string>()

function encoded(item: object): string {
  let text = encodings.get(item)
  if (text === undefined) {
    text = JSON.stringify(item)
    encodings.set(item, text)
  }
  return text
}

function listMarks(items: readonly { id: string }[], list: DirectoryList, stamp: DirectoryStamp): ListMarks {
  return { ids: items.map((item) => item.id), stamps: items.map((item) => stamp(item, list)) }
}

export function directoryMarks(listing: DirectoryMessage, stamp: DirectoryStamp = encoded): DirectoryMarks {
  return {
    projects: listMarks(listing.projects, 'projects', stamp),
    chats: listMarks(listing.chats, 'chats', stamp),
    workHandoffs: listMarks(listing.workHandoffs, 'workHandoffs', stamp),
    ...(listing.subagents === undefined ? {} : { subagents: listMarks(listing.subagents, 'subagents', stamp) }),
  }
}

function diffList<T extends { id: string }>(base: ListMarks, next: readonly T[], marks: ListMarks): ListPatch<T> {
  const before = new Map(base.ids.map((id, index) => [id, base.stamps[index]]))
  const changed = next.filter((item, index) => !before.has(item.id) || before.get(item.id) !== marks.stamps[index])
  const moved = base.ids.length !== next.length || next.some((item, index) => base.ids[index] !== item.id)
  return moved ? { changed, order: marks.ids } : { changed }
}

function applyList<T extends { id: string }>(base: T[], patch: ListPatch<T>): T[] {
  if (patch.changed.length === 0 && patch.order === undefined) return base
  const changed = new Map(patch.changed.map((item) => [item.id, item]))
  if (patch.order === undefined) return base.map((item) => changed.get(item.id) ?? item)
  const before = new Map(base.map((item) => [item.id, item]))
  return patch.order.flatMap((id) => {
    const item = changed.get(id) ?? before.get(id)
    return item === undefined ? [] : [item]
  })
}

/** The small fields travel whole on both messages, and one a listing left out stays out. */
function wholeFields(message: WholeFields): WholeFields {
  const fields: WholeFields = {}
  if (message.listing !== undefined) fields.listing = message.listing
  if (message.awaitingInput !== undefined) fields.awaitingInput = message.awaitingInput
  if (message.runningTurns !== undefined) fields.runningTurns = message.runningTurns
  if (message.nativeSubagents !== undefined) fields.nativeSubagents = message.nativeSubagents
  if (message.backgroundChatIds !== undefined) fields.backgroundChatIds = message.backgroundChatIds
  if (message.backgroundWork !== undefined) fields.backgroundWork = message.backgroundWork
  return fields
}

/**
 * What turns the listing `base` marks into `next` for a client that holds it. `marks`
 * must be `next`'s own, stamped the way `base` was.
 */
export function diffDirectory(base: DirectoryMarks, next: DirectoryMessage, marks: DirectoryMarks = directoryMarks(next)): DirectoryPatchMessage {
  return {
    type: 'directory_patch',
    projects: diffList(base.projects, next.projects, marks.projects),
    chats: diffList(base.chats, next.chats, marks.chats),
    workHandoffs: diffList(base.workHandoffs, next.workHandoffs, marks.workHandoffs),
    ...(next.subagents === undefined ? {} : { subagents: diffList(base.subagents ?? NO_MARKS, next.subagents, marks.subagents ?? NO_MARKS) }),
    ...wholeFields(next),
  }
}

/**
 * The whole listing a patch stands for. Unchanged items are the base's own objects,
 * and a list with nothing changed is the base's own array, so a renderer keyed on
 * identity redraws only what moved.
 */
export function applyDirectoryPatch(base: DirectoryMessage, patch: DirectoryPatchMessage): DirectoryMessage {
  return {
    type: 'directory',
    projects: applyList(base.projects, patch.projects),
    chats: applyList(base.chats, patch.chats),
    workHandoffs: applyList(base.workHandoffs, patch.workHandoffs),
    ...(patch.subagents === undefined ? {} : { subagents: applyList(base.subagents ?? [], patch.subagents) }),
    ...wholeFields(patch),
  }
}
