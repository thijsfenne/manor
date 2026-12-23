import type { ThreadEvent } from '@manor/contracts'
import type { Store } from './store.js'

/**
 * What a chat holds after `eventId`, or all of it when there is no such event. Reading a
 * long chat whole parses every event it ever had, on the server's only thread, so a read
 * that knows where its part starts asks for that part alone.
 */
export async function eventsAfter(
  store: Pick<Store, 'loadEvents' | 'loadEventsAfter'>, chatId: string, eventId: string | undefined,
): Promise<readonly ThreadEvent[]> {
  const tail = eventId === undefined ? undefined : await store.loadEventsAfter(chatId, eventId)
  return tail ?? store.loadEvents(chatId)
}

/** How much of a chat's end `newestEvents` reads first; every step further back doubles it. */
const NEWEST_EVENTS = 200

/**
 * The chat's newest events, read back until they are `enough` to answer from, or all of it.
 * `enough` may only say yes when no older event can change the answer.
 */
export async function newestEvents(
  store: Pick<Store, 'loadEvents' | 'loadNewestThread' | 'loadEventsBefore'>, chatId: string, enough: (events: readonly ThreadEvent[]) => boolean,
): Promise<readonly ThreadEvent[]> {
  let { events, more } = await store.loadNewestThread(chatId, NEWEST_EVENTS)
  for (let limit = NEWEST_EVENTS * 2; more && !enough(events); limit *= 2) {
    const oldest = events[0]
    const older = oldest === undefined ? undefined : await store.loadEventsBefore(chatId, oldest.id, limit)
    if (older === undefined) return store.loadEvents(chatId)
    events = [...older.events, ...events]
    more = older.more
  }
  return events
}
