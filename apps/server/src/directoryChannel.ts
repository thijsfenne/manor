import { randomUUID } from 'node:crypto'
import { diffDirectory, directoryMarks, type DirectoryMarks, type DirectoryMessage, type WorkHandoff } from '@manor/contracts'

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
 * Each listing carries a name. A patching client that comes back on a new socket sends
 * the name of the listing it holds as `since`, and while the server still keeps that
 * listing's marks its first frame is a patch too. A name from before a restart, or one
 * too old to keep, gets the whole listing.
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

/** How many past listings a returning client can still be patched from. */
export const KEPT_LISTINGS = 16

interface Named {
  listing: string
  message: DirectoryMessage
  marks: DirectoryMarks
  whole?: string
  /** Patch texts to this listing, by the name of the listing they start from. */
  patches: Map<string, string>
}

export function createDirectoryChannel(): DirectoryChannel {
  const boot = randomUUID()
  let count = 0
  // Per patching socket, the listing it holds: null until its first frame. A socket
  // with no entry asked for whole listings.
  const held = new WeakMap<object, string | null>()
  const named = new WeakMap<DirectoryMessage, Named>()
  const kept = new Map<string, DirectoryMarks>()
  // The store builds fresh item objects for every listing, so an item is stamped with a
  // revision that changes only when its encoding does. Marks hold numbers, and revisions
  // hold a compact digest rather than every item's full JSON string.
  let revisions = new Map<string, { hash: string; revision: number }>()
  let revision = 0

  const name = (listed: DirectoryMessage): Named => {
    let entry = named.get(listed)
    if (entry !== undefined) return entry
    const message = { ...listed, workHandoffs: listed.workHandoffs.map(leanHandoff) }
    const seen = new Map<string, { hash: string; revision: number }>()
    const marks = directoryMarks(message, (item, list) => {
      const key = `${list}\0${item.id}`
      const hash = fastDigest(JSON.stringify(item))
      const before = revisions.get(key)
      const stamp = before?.hash === hash ? before : { hash, revision: ++revision }
      seen.set(key, stamp)
      return stamp.revision
    })
    revisions = seen
    const listing = `${boot}.${++count}`
    entry = { listing, message: { ...message, listing }, marks, patches: new Map() }
    named.set(listed, entry)
    kept.set(listing, marks)
    if (kept.size > KEPT_LISTINGS) kept.delete(kept.keys().next().value!)
    return entry
  }

  // A broadcast hands every socket the same listing, and sockets that heard the last
  // one share that base too, so each encoding is made once and reused by the rest.
  const encodeWhole = (entry: Named) => (entry.whole ??= JSON.stringify(entry.message))

  const encodePatch = (base: string, marks: DirectoryMarks, entry: Named) => {
    let text = entry.patches.get(base)
    if (text === undefined) {
      text = JSON.stringify(diffDirectory(marks, entry.message, entry.marks))
      entry.patches.set(base, text)
    }
    return text
  }

  return {
    connect(socket, requestUrl) {
      const params = new URL(requestUrl ?? '/', 'http://manor.invalid').searchParams
      if (params.get('directory') !== 'patch') return
      const since = params.get('since')
      held.set(socket, since !== null && kept.has(since) ? since : null)
    },
    payload(socket, message) {
      const base = held.get(socket)
      // Read before naming `message`, which may push the base's marks out.
      const marks = base == null ? undefined : kept.get(base)
      const entry = name(message)
      if (base === undefined) return encodeWhole(entry)
      held.set(socket, entry.listing)
      return base === null || marks === undefined ? encodeWhole(entry) : encodePatch(base, marks, entry)
    },
  }
}
