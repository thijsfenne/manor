import type { ThreadEvent } from '@manor/contracts'

/**
 * How a long thread travels to a client that takes it newest first (`open_chat.newestFirst`):
 * the snapshot holds its newest stretch, and the client asks for the stretches before it
 * (`load_older`) until it holds the thread whole. The first paint then waits on a small
 * stretch instead of the whole thread, and no single message comes near the socket's
 * backlog cap, so a live frame sent while one drains never trips it.
 */

/** About what the newest stretch may weigh on the wire: a few screens of turns, small enough to parse at once on a busy Mac or a phone. */
export const NEWEST_BYTES = 64 * 1024
/** About the most an older stretch may weigh; few of them make a long thread whole, and each one a client gets redraws the thread. */
export const OLDER_BYTES = 2 * 1024 * 1024
/** About what the first older stretch may weigh, and every one on a slow link, where all else waits behind it and one too large never lands. */
export const OLDER_START_BYTES = 256 * 1024
/** How long an older stretch may about take, from its sending until the client asks for the next. */
export const OLDER_PACE_MS = 1_000
/** How many events the read for an older stretch starts with; it reads further back when they fall short. */
export const OLDER_WINDOW = 1_000
/** No stretch goes past this, however its turns fall: half the socket's backlog cap. */
export const MAX_STRETCH_BYTES = 4 * 1024 * 1024

/** What the stretch after one of about `bytes` may weigh, when the client asked for it `ms` after that one was sent. */
export function nextOlderBytes(bytes: number, ms: number): number {
  return Math.min(OLDER_BYTES, Math.max(OLDER_START_BYTES, Math.round(bytes * OLDER_PACE_MS / Math.max(1, ms))))
}

/** A picture travels as a signed link in its place; this is more than one weighs. */
const LINK_BYTES = 256

/** Sizes by event object: an event is never changed in place, and every open of a chat sizes the same ones. */
const wireSizes = new WeakMap<ThreadEvent, number>()

/** An event's size on the wire in bytes, where each picture is a link rather than its data. */
export function wireSize(event: ThreadEvent): number {
  const known = wireSizes.get(event)
  if (known !== undefined) return known
  let size = Buffer.byteLength(JSON.stringify(event))
  // A data URL is ASCII, so its length is its size in bytes.
  if (event.type === 'user_message' || event.type === 'agent_message') {
    for (const image of event.images ?? []) if (image.dataUrl !== undefined) size += LINK_BYTES - image.dataUrl.length
  }
  wireSizes.set(event, size)
  return size
}

/** The wire size of `events[start, end)`, or MAX_STRETCH_BYTES + 1 once it is over that. */
export function stretchSize(events: readonly ThreadEvent[], start: number, end: number): number {
  let size = 0
  for (let at = start; at < end && size <= MAX_STRETCH_BYTES; at += 1) size += wireSize(events[at]!)
  return size
}

/**
 * Where the stretch that ends before `end` starts. It reaches back about `budget` bytes and
 * at least to `from` (the running turn, which the client rebuilds from these events), then
 * on to the user message that opened its first turn, so no turn arrives cut in two. None
 * of that goes past MAX_STRETCH_BYTES; a stretch holds at least one event.
 */
export function stretchStart(events: readonly ThreadEvent[], end: number, budget: number, from = end, maxBytes = MAX_STRETCH_BYTES): number {
  let start = end
  let size = 0
  const take = () => {
    const next = size + wireSize(events[start - 1]!)
    if (next > maxBytes && start < end) return false
    size = next
    start -= 1
    return true
  }
  while (start > 0 && (size < budget || start > from) && take()) { /* reaching back */ }
  while (start > 0 && events[start]?.type !== 'user_message' && take()) { /* to the turn's start */ }
  return start
}
