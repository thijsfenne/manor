import { randomUUID } from 'node:crypto'
import { DIRECTORY_LISTS, directoryPatch, type DirectoryList, type DirectoryMessage, type WorkHandoff } from '@manor/contracts'

/** Fast 64-bit string fingerprint (two independent 32-bit FNV/imul hashes plus length). */
function fastDigest(text: string): string {
  let h1 = 0xdeadbeef ^ text.length
  let h2 = 0x41c6ce57 ^ text.length
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `${text.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`
}

/**
 * How each socket receives the directory. A client that opened its socket with
 * `directory=patch` holds the last listing it was sent and gets every later one as a
 * `directory_patch` against it; any other client, such as an older phone build, gets
 * every listing whole. Every directory frame to a socket goes through `payload`, in
 * send order, so the listing recorded here is always the one that client holds.
 *
 * Each listing carries a name with its number. A patching client that comes back on a new
 * socket sends the name of the listing it holds as `since`, and its first frame is a patch
 * too, however many listings it missed. A name from before a restart gets the whole listing.
 *
 * Every socket gets settled Sessions lean (`leanHandoff`).
 */
export interface DirectoryChannel {
  /** Reads the opt-in from the upgrade request's URL, which also carries the token: never log it. */
  connect(socket: object, requestUrl: string | undefined): void
  /** The frame that brings this socket to `message`, which it then holds. */
  payload(socket: object, message: DirectoryMessage): string
}

/**
 * A settled Session whose commit landed, without what no client reads once it has: the
 * brief, the changed file list (the completion holds the files), screenshots, learnings
 * and the commit body. Its card is one line everywhere (`workCardLine`); its Confirm
 * cards still read the earlier rounds and the commit subject, so those stay.
 */
export function leanHandoff(handoff: WorkHandoff): WorkHandoff {
  if (handoff.state !== 'settled' || handoff.goalCompletion?.status !== 'complete') return handoff
  const { task: _task, kickoff: _kickoff, goalChangedFiles: _files, goalReport, ...rest } = handoff
  if (goalReport === undefined) return rest
  const { evidence: _evidence, learnings: _learnings, commit, ...report } = goalReport
  return { ...rest, goalReport: { ...report, ...(commit === undefined ? {} : { commit: { subject: commit.subject } }) } }
}

interface Named {
  number: number
  message: DirectoryMessage
  whole?: string
  /** Patch texts to this listing, by the number of the listing they start from. */
  patches: Map<number, string>
}

export function createDirectoryChannel(): DirectoryChannel {
  const boot = randomUUID()
  /** Listings are numbered from 1; `count` is the newest. */
  let count = 0
  // Per patching socket, the listing it holds: null until its first frame. A socket
  // with no entry asked for whole listings.
  const held = new WeakMap<object, number | null>()
  const named = new WeakMap<DirectoryMessage, Named>()
  // The newest listing alone says what any older one lacks: each item is stamped with the
  // listing it last changed in, and each list with the one its ids or their order last did.
  // An item that leaves loses its stamp, so one that returns reads as changed. The store
  // builds fresh objects for every listing, so an item is compared by a digest of its text.
  let items = new Map<string, { hash: string; changedIn: number }>()
  const orders = new Map<DirectoryList, { ids: string; changedIn: number }>()

  const name = (listed: DirectoryMessage): Named => {
    const known = named.get(listed)
    if (known?.number === count) return known
    count += 1
    const message = { ...listed, workHandoffs: listed.workHandoffs.map(leanHandoff), listing: `${boot}.${count}` }
    const seen: typeof items = new Map()
    for (const list of DIRECTORY_LISTS) {
      const listedItems = message[list]
      if (listedItems === undefined) {
        orders.delete(list)
        continue
      }
      for (const item of listedItems) {
        const key = `${list}\0${item.id}`
        const hash = fastDigest(JSON.stringify(item))
        const before = items.get(key)
        seen.set(key, before?.hash === hash ? before : { hash, changedIn: count })
      }
      const ids = fastDigest(listedItems.map((item) => item.id).join('\0'))
      if (orders.get(list)?.ids !== ids) orders.set(list, { ids, changedIn: count })
    }
    items = seen
    const entry: Named = { number: count, message, patches: new Map() }
    named.set(listed, entry)
    return entry
  }

  // A broadcast hands every socket the same listing, and sockets that heard the last
  // one share that base too, so each encoding is made once and reused by the rest.
  const encodeWhole = (entry: Named) => (entry.whole ??= JSON.stringify(entry.message))

  const encodePatch = (base: number, entry: Named) => {
    let text = entry.patches.get(base)
    if (text === undefined) {
      text = JSON.stringify(directoryPatch(entry.message, {
        item: (list, id) => items.get(`${list}\0${id}`)!.changedIn > base,
        order: (list) => orders.get(list)!.changedIn > base,
      }))
      entry.patches.set(base, text)
    }
    return text
  }

  return {
    connect(socket, requestUrl) {
      const params = new URL(requestUrl ?? '/', 'http://manor.invalid').searchParams
      if (params.get('directory') !== 'patch') return
      const since = params.get('since')
      const number = Number(since?.split('.')[1])
      held.set(socket, Number.isInteger(number) && number >= 1 && number <= count && since === `${boot}.${number}` ? number : null)
    },
    payload(socket, message) {
      const base = held.get(socket)
      const entry = name(message)
      if (base === undefined) return encodeWhole(entry)
      held.set(socket, count)
      return base === null ? encodeWhole(entry) : encodePatch(base, entry)
    },
  }
}
