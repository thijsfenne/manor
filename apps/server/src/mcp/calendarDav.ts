import type { createDAVClient, DAVCalendar } from 'tsdav'
import { CALENDAR_ENV_KEYS } from './calendarCreate.js'
import { occurrencesInRange, type Occurrence, type Range } from './calendarRead.js'

/**
 * The iCloud CalDAV fetch, shared by the calendar connector's stdio process and the
 * server, which reads the user's calendar as text for a Mail reply draft. Bundled into
 * the connector on its own, so it imports nothing from the server.
 */

const SERVER_URL = 'https://caldav.icloud.com'
const SIGN_IN = 'sign in (check the Apple ID and app-specific password)'
/** How long signing in and finding the account may take before the next call starts over. */
const SIGN_IN_TIMEOUT_MS = 15_000

type Client = Awaited<ReturnType<typeof createDAVClient>>
let clientPromise: Promise<Client> | undefined

/** The signed-in client, shared by every call. `signal` ends this caller's wait for it. */
export function calendarClient(signal?: AbortSignal): Promise<Client> {
  if (signal?.aborted) return Promise.reject(safeCalDavError(SIGN_IN, signal.reason))
  const [userKey, passwordKey] = CALENDAR_ENV_KEYS
  const username = process.env[userKey]
  const password = process.env[passwordKey]
  if (!username || !password) {
    throw new Error(`The iCloud calendar is not configured: ${userKey} and ${passwordKey} must be set in apps/server/.env.`)
  }
  clientPromise ??= signIn(username, password, signal)
  const client = clientPromise
  if (signal === undefined) return client
  return new Promise((resolve, reject) => {
    const abort = (): void => reject(safeCalDavError(SIGN_IN, signal.reason))
    signal.addEventListener('abort', abort, { once: true })
    void client.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/**
 * Signs in, bounded by its own deadline and by the signal of the call that started it.
 * A failed sign-in is forgotten, so the next call tries again.
 */
function signIn(username: string, password: string, signal?: AbortSignal): Promise<Client> {
  const deadline = AbortSignal.timeout(SIGN_IN_TIMEOUT_MS)
  const cancelled = signal === undefined ? deadline : AbortSignal.any([signal, deadline])
  let signingIn = true
  return import('tsdav')
    .then(({ createDAVClient }) => createDAVClient({
      serverUrl: SERVER_URL,
      credentials: { username, password },
      authMethod: 'Basic',
      defaultAccountType: 'caldav',
      // The client keeps this fetch for every later call, and those must not inherit a signal that has since fired.
      fetch: (input, init) => fetch(input, signingIn && init?.signal === undefined ? { ...init, signal: cancelled } : init),
    }))
    .finally(() => { signingIn = false })
    .catch((error: unknown) => {
      clientPromise = undefined
      throw safeCalDavError(SIGN_IN, error)
    })
}

/** tsdav's per-call options that carry a caller's abort signal, when there is one. */
const aborting = (signal?: AbortSignal): { fetchOptions?: RequestInit } => signal === undefined ? {} : { fetchOptions: { signal } }

/**
 * tsdav errors can quote raw requests and responses, so none of their text reaches
 * the agent: only which step failed and, at most, a three-digit HTTP status.
 */
export function safeCalDavError(step: string, error: unknown): Error {
  const text = error instanceof Error ? error.message : ''
  const status = /\b([45]\d\d)\b/.exec(text)?.[1]
  return new Error(`iCloud CalDAV could not ${step} (${status === undefined ? 'no usable response' : `HTTP ${status}`}).`)
}

export async function calDav<T>(step: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error: unknown) {
    throw safeCalDavError(step, error)
  }
}

/** Fetched on every call: a calendar added or shared mid-turn must be visible to the next call. */
export async function eventCalendars(signal?: AbortSignal): Promise<DAVCalendar[]> {
  const dav = await calendarClient(signal)
  const all = await calDav('list calendars', () => dav.fetchCalendars(aborting(signal)))
  return all.filter((calendar) => calendar.components === undefined || calendar.components.includes('VEVENT'))
}

export function calendarName(calendar: DAVCalendar): string {
  const name = calendar.displayName
  if (typeof name === 'string' && name.trim() !== '') return name.trim()
  return decodeURIComponent(calendar.url.replace(/\/$/, '').split('/').pop() ?? 'calendar')
}

/** The calendars named in a tool's `calendars` argument; all of them when it is absent. */
export function pickCalendars(calendars: DAVCalendar[], names: unknown): DAVCalendar[] {
  if (names === undefined) return calendars
  if (!Array.isArray(names) || names.some((name) => typeof name !== 'string')) throw new Error('calendars must be a list of names.')
  const wanted = new Set(names.map((name: string) => name.trim().toLowerCase()))
  const chosen = calendars.filter((calendar) => wanted.has(calendarName(calendar).toLowerCase()))
  if (chosen.length === 0) {
    throw new Error(`No calendar by that name. Known: ${calendars.map(calendarName).join(', ')}.`)
  }
  return chosen
}

/** Occurrences in the range across the named calendars, or all of them; errors are already `safeCalDavError`s. */
export async function fetchOccurrences(range: Range, names?: unknown, signal?: AbortSignal): Promise<Occurrence[]> {
  const dav = await calendarClient(signal)
  const known = await eventCalendars(signal)
  // The library turns a refused listing into an empty one, and no calendars would read as a free agenda.
  if (known.length === 0) throw new Error('iCloud CalDAV listed no calendars.')
  const calendars = pickCalendars(known, names)
  const timeRange = {
    start: new Date(range.start).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    end: new Date(range.end).toISOString().replace(/\.\d{3}Z$/, 'Z'),
  }
  const resources = await Promise.all(calendars.map(async (calendar) => {
    const objects = await calDav('read events', () => dav.fetchCalendarObjects({ calendar, timeRange, ...aborting(signal) }))
    return objects
      .filter((object): object is typeof object & { data: string } => typeof object.data === 'string')
      .map((object) => ({ calendar: calendarName(calendar), data: object.data }))
  }))
  return occurrencesInRange(resources.flat(), range)
}
