import type { ServerMessage } from './index.js'

/**
 * The directory is the whole sidebar, broadcast again on every message, turn end and
 * title change while usually one or two chats moved. The server sends each socket only what
 * its next listing changed on the one that client holds (`directoryPatch`), and the client
 * rebuilds the whole listing from its own copy (`applyDirectoryPatch`), so everything
 * past the socket keeps reading an ordinary `directory`. A client coming back
 * on a new socket names the listing it holds, so the server can patch that one too.
 */
export type DirectoryMessage = Extract<ServerMessage, { type: 'directory' }>
export type DirectoryPatchMessage = Extract<ServerMessage, { type: 'directory_patch' }>

interface ListPatch<T> {
  changed: T[]
  order?: string[]
}

type WholeFields = Pick<DirectoryMessage, 'listing' | 'awaitingInput' | 'runningTurns' | 'nativeSubagents' | 'backgroundChatIds' | 'backgroundWork'>

export const DIRECTORY_LISTS = ['projects', 'chats', 'workHandoffs', 'subagents', 'workThreads'] as const
export type DirectoryList = (typeof DIRECTORY_LISTS)[number]

/** What moved between the listing a client holds and the next one. */
export interface DirectoryChanges {
  /** Whether the client's listing lacks this item or holds an older one. */
  item: (list: DirectoryList, id: string) => boolean
  /** Whether the list's ids, or their order, differ from the client's. */
  order: (list: DirectoryList) => boolean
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

/** What turns the listing a client holds into `next`, given what `moved` between the two. */
export function directoryPatch(next: DirectoryMessage, moved: DirectoryChanges): DirectoryPatchMessage {
  const listPatch = <T extends { id: string }>(list: DirectoryList, items: readonly T[]): ListPatch<T> => ({
    changed: items.filter((item) => moved.item(list, item.id)),
    ...(moved.order(list) ? { order: items.map((item) => item.id) } : {}),
  })
  return {
    type: 'directory_patch',
    projects: listPatch('projects', next.projects),
    chats: listPatch('chats', next.chats),
    workHandoffs: listPatch('workHandoffs', next.workHandoffs),
    ...(next.subagents === undefined ? {} : { subagents: listPatch('subagents', next.subagents) }),
    ...(next.workThreads === undefined ? {} : { workThreads: listPatch('workThreads', next.workThreads) }),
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
    ...(patch.workThreads === undefined ? {} : { workThreads: applyList(base.workThreads ?? [], patch.workThreads) }),
    ...wholeFields(patch),
  }
}
