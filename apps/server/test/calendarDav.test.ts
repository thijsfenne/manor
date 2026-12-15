import { afterEach, expect, it, vi } from 'vitest'
import { CALENDAR_ENV_KEYS } from '../src/mcp/calendarCreate.js'
import { fetchOccurrences } from '../src/mcp/calendarDav.js'

const listing = vi.hoisted(() => ({
  createDAVClient: vi.fn(),
  fetchCalendars: vi.fn(),
  fetchCalendarObjects: vi.fn(),
}))
vi.mock('tsdav', () => ({ createDAVClient: listing.createDAVClient }))

const DAY = Date.UTC(2026, 11, 1)
const RANGE = { start: DAY, end: DAY + 86_400_000 }
const HOME = { url: 'https://caldav.icloud.com/home/', displayName: 'Home', components: ['VEVENT'] }

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const mock of Object.values(listing)) mock.mockReset()
})

it('ends a stalled sign-in with the caller and lets the next call sign in again', async () => {
  for (const key of CALENDAR_ENV_KEYS) vi.stubEnv(key, 'placeholder')
  let signInSignal: AbortSignal | undefined
  vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => new Promise((_resolve, reject) => {
    signInSignal = init?.signal ?? undefined
    signInSignal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  }))
  listing.createDAVClient.mockImplementationOnce(async (params: { fetch: typeof fetch }) => {
    await params.fetch('https://caldav.icloud.com/', {})
    return listing
  })

  const caller = new AbortController()
  const stalled = fetchOccurrences(RANGE, undefined, caller.signal)
  await vi.waitFor(() => expect(signInSignal).toBeDefined())
  caller.abort()
  await expect(stalled).rejects.toThrow('iCloud CalDAV could not sign in')
  expect(signInSignal?.aborted).toBe(true)

  listing.createDAVClient.mockResolvedValueOnce(listing)
  listing.fetchCalendars.mockResolvedValueOnce([HOME])
  listing.fetchCalendarObjects.mockResolvedValueOnce([])
  await expect(fetchOccurrences(RANGE)).resolves.toEqual([])
  expect(listing.createDAVClient).toHaveBeenCalledTimes(2)
})

it('refuses a listing without calendars instead of reading it as a free agenda', async () => {
  for (const key of CALENDAR_ENV_KEYS) vi.stubEnv(key, 'placeholder')
  listing.createDAVClient.mockResolvedValue(listing)
  listing.fetchCalendars.mockResolvedValue([])
  await expect(fetchOccurrences(RANGE)).rejects.toThrow('listed no calendars')
  expect(listing.fetchCalendarObjects).not.toHaveBeenCalled()
})

it('hands the caller\'s signal to every CalDAV request', async () => {
  for (const key of CALENDAR_ENV_KEYS) vi.stubEnv(key, 'placeholder')
  listing.createDAVClient.mockResolvedValue(listing)
  listing.fetchCalendars.mockResolvedValue([HOME])
  listing.fetchCalendarObjects.mockResolvedValue([])
  const { signal } = new AbortController()
  await fetchOccurrences(RANGE, undefined, signal)
  expect(listing.fetchCalendars).toHaveBeenCalledWith({ fetchOptions: { signal } })
  expect(listing.fetchCalendarObjects).toHaveBeenCalledWith(expect.objectContaining({ calendar: HOME, fetchOptions: { signal } }))
})
