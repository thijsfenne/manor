import type { Row } from '@manor/client-runtime/state'

/**
 * How a new DM row comes in. `send` flies up from the composer field, `fade` is laid out
 * in place and fades in at the end of the chat's slide.
 */
export type Arrival = 'send' | 'fade'

/**
 * The one spring every arrival moves on: critically damped (damping is twice the root of
 * stiffness times mass), so nothing overshoots, and nine tenths of the way in about 250ms.
 */
export const ARRIVAL_SPRING = { stiffness: 240, damping: 31, mass: 1 } as const

/**
 * The rows that came in at the end of the transcript since the last pass, by list key.
 * History loading into an empty transcript and older history paging in above bring no
 * arrivals, but a send into an empty chat does; only a user message and an agent turn
 * arrive, everything else just appears. `flight` names the one send the composer asked
 * to fly, so a message sent from another device fades in like a reply instead.
 */
export function tailArrivals(
  previous: readonly Row[],
  next: readonly Row[],
  keyOf: (row: Row) => string,
  flight: boolean,
): ReadonlyMap<string, Arrival> {
  if (previous.length === 0 && !flight) return NO_ARRIVALS
  const seen = new Set(previous.map(keyOf))
  let arrivals: Map<string, Arrival> | undefined
  let flying = flight
  for (let index = next.length - 1; index >= 0; index -= 1) {
    const row = next[index]!
    const key = keyOf(row)
    if (seen.has(key)) break
    const user = row.kind === 'pending' || (row.kind === 'event' && row.event.type === 'user_message')
    // Reply bubbles own their arrival, including the first one in a new row.
    if (!user && (row.kind !== 'turn' || row.tail.some((part) => part.kind === 'reply' && !part.interrupted))) continue
    arrivals ??= new Map()
    // Only the newest message he sent can be the one that left the field.
    arrivals.set(key, user && flying ? 'send' : 'fade')
    if (user) flying = false
  }
  return arrivals ?? NO_ARRIVALS
}

export const NO_ARRIVALS: ReadonlyMap<string, Arrival> = new Map()

export const DOTS_RETURN_MS = 500

/** A message key identifies the beat, so an earlier timer cannot bring the dots back. */
export type TypingDots = 'off' | 'shown' | { after: string }

export function nextDots(current: TypingDots, working: boolean, lastReply?: string, elapsed?: string): TypingDots {
  if (!working) return 'off'
  if (lastReply !== undefined) return { after: lastReply }
  if (typeof current === 'object' && current.after !== elapsed) return current
  return 'shown'
}

/** A turn keeps its row while each complete DM message gets a new segment key. */
export function replyArrivals(previous: readonly Row[], next: readonly Row[], keyOf: (row: Row) => string = (row) => row.key): string[] {
  if (previous.length === 0 || previous === next) return []
  const before = new Map(previous.map((row) => [keyOf(row), row]))
  const keys: string[] = []
  let reachedHistory = false
  for (const row of next) {
    const old = before.get(keyOf(row))
    if (old !== undefined) reachedHistory = true
    if (!reachedHistory || row === old || row.kind !== 'turn') continue
    const seen = new Set(old?.kind === 'turn' ? old.tail.map((part) => part.key) : [])
    for (const part of row.tail) {
      if (part.kind === 'reply' && !part.interrupted && !seen.has(part.key)) keys.push(part.key)
    }
  }
  return keys
}
