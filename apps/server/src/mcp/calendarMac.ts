import { isNonArrayRecord } from '../isRecord.js'
import { wallInstant, addDays, parseDate, type CalendarCreate } from './calendarCreate.js'
import { localStamp, type Occurrence, type Range } from './calendarRead.js'
import { runEventkit } from './eventkit.js'

/** Calendars from the Calendar app through the EventKit helper: whatever accounts this Mac has. */

interface MacCalendar { id: string; title: string; writable: boolean }

const rows = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter(isNonArrayRecord) : []

export async function macCalendars(helper: string): Promise<MacCalendar[]> {
  return rows(await runEventkit(helper, ['calendars'])).flatMap(({ id, title, writable }) =>
    typeof id === 'string' && typeof title === 'string' ? [{ id, title, writable: writable === true }] : [])
}

function pick(calendars: readonly MacCalendar[], names: unknown): MacCalendar[] {
  if (names === undefined) return [...calendars]
  if (!Array.isArray(names) || names.some((name) => typeof name !== 'string')) throw new Error('calendars must be a list of names.')
  const wanted = new Set(names.map((name: string) => name.trim().toLowerCase()))
  const chosen = calendars.filter((calendar) => wanted.has(calendar.title.toLowerCase()))
  if (chosen.length === 0) throw new Error(`No calendar by that name. Known: ${calendars.map(({ title }) => title).join(', ')}.`)
  return chosen
}

export async function macOccurrences(helper: string, range: Range, names?: unknown): Promise<Occurrence[]> {
  const chosen = names === undefined ? [] : pick(await macCalendars(helper), names)
  const events = rows(await runEventkit(helper, [
    'events', '--from', String(range.start), '--to', String(range.end),
    ...chosen.flatMap(({ id }) => ['--calendar-id', id]),
  ]))
  return events.flatMap(macOccurrence).sort((a, b) => a.startsAt - b.startsAt || a.title.localeCompare(b.title))
}

export function macOccurrence(event: Record<string, unknown>): Occurrence[] {
  const { calendar, start, end, firstDay, lastDay, location } = event
  if (typeof calendar !== 'string' || typeof start !== 'number' || typeof end !== 'number') return []
  const base = {
    title: typeof event.title === 'string' && event.title !== '' ? event.title : '(no title)',
    calendar,
    ...(typeof location === 'string' ? { location } : {}),
    reserved: false,
    transparent: event.free === true,
  }
  if (event.allDay !== true) {
    return [{ ...base, allDay: false, startsAt: start, endsAt: end, start: localStamp(start), end: localStamp(end) }]
  }
  if (typeof firstDay !== 'string' || typeof lastDay !== 'string') return []
  return [{
    ...base,
    allDay: true,
    startsAt: wallInstant(parseDate(firstDay)!),
    endsAt: wallInstant(parseDate(addDays(lastDay, 1))!),
    start: firstDay,
    end: lastDay,
  }]
}

/** Creates the approved event. The card names the calendar, so two with that name are refused. */
export async function macCreate(helper: string, event: CalendarCreate): Promise<string> {
  const matches = pick(await macCalendars(helper), [event.calendar])
  if (matches.length !== 1) {
    throw new Error(`${matches.length} calendars are called "${event.calendar}". Nothing was created; ask the user to rename one.`)
  }
  const calendar = matches[0]!
  if (!calendar.writable) throw new Error(`The calendar "${calendar.title}" cannot be changed. Nothing was created.`)
  await runEventkit(helper, [
    'create-event', '--calendar-id', calendar.id, '--title', event.title,
    ...(event.allDay
      ? ['--first-day', event.firstDay, '--last-day', event.lastDay]
      : ['--start', String(event.start), '--end', String(event.end)]),
    ...(event.location === undefined ? [] : ['--location', event.location]),
    ...(event.notes === undefined ? [] : ['--notes', event.notes]),
  ])
  return calendar.title
}
