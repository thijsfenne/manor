import { diffDirectory, type DirectoryMessage, type WorkHandoff } from '@manor/contracts'

/**
 * How each socket receives the directory. A client that opened its socket with
 * `directory=patch` holds the last listing it was sent and gets every later one as a
 * `directory_patch` against it; any other client, such as an older phone build, gets
 * every listing whole. Every directory frame to a socket goes through `payload`, in
 * send order, so the listing recorded here is always the one that client holds.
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

export function createDirectoryChannel(): DirectoryChannel {
  const patching = new WeakSet<object>()
  const held = new WeakMap<object, DirectoryMessage>()
  // A broadcast hands every socket the same listing, and sockets that heard the last
  // one share that base too, so each encoding is made once and reused by the rest.
  const whole = new WeakMap<DirectoryMessage, string>()
  const patches = new WeakMap<DirectoryMessage, WeakMap<DirectoryMessage, string>>()
  const leanListings = new WeakMap<DirectoryMessage, DirectoryMessage>()

  const leanListing = (message: DirectoryMessage) => {
    let lean = leanListings.get(message)
    if (lean === undefined) {
      lean = { ...message, workHandoffs: message.workHandoffs.map(leanHandoff) }
      leanListings.set(message, lean)
    }
    return lean
  }

  const encodeWhole = (message: DirectoryMessage) => {
    let text = whole.get(message)
    if (text === undefined) {
      text = JSON.stringify(message)
      whole.set(message, text)
    }
    return text
  }

  const encodePatch = (base: DirectoryMessage, next: DirectoryMessage) => {
    let fromBase = patches.get(base)
    if (fromBase === undefined) {
      fromBase = new WeakMap()
      patches.set(base, fromBase)
    }
    let text = fromBase.get(next)
    if (text === undefined) {
      text = JSON.stringify(diffDirectory(base, next))
      fromBase.set(next, text)
    }
    return text
  }

  return {
    connect(socket, requestUrl) {
      if (new URL(requestUrl ?? '/', 'http://manor.invalid').searchParams.get('directory') === 'patch') patching.add(socket)
    },
    payload(socket, listing) {
      const message = leanListing(listing)
      if (!patching.has(socket)) return encodeWhole(message)
      const base = held.get(socket)
      held.set(socket, message)
      return base === undefined ? encodeWhole(message) : encodePatch(base, message)
    },
  }
}
