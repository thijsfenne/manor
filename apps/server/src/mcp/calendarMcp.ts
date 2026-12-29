import { randomUUID } from 'node:crypto'
import { serveMcp, type JsonRecord } from './stdio.js'
import { CALENDAR_CREATE_TOOL, CALENDAR_TIME_ZONE, buildCalendarIcs, parseCalendarCreate, whenLabel, type CalendarCreate } from './calendarCreate.js'
import { calDav, calendarClient, calendarName, eventCalendars, fetchOccurrences, pickCalendars } from './calendarDav.js'
import { macCalendars, macCreate, macOccurrences } from './calendarMac.js'
import { freeSlots, parseRange, type Occurrence, type Range } from './calendarRead.js'
import { eventkitHelper } from './eventkit.js'

/**
 * Manor's own calendar connector, spoken over stdio MCP like the mail connector. It
 * serves two registry rows: `icloud-calendar`, CalDAV with an app-specific Apple
 * password, and `apple-calendar`, the Mac's own Calendar behind one macOS prompt, which
 * is started with the EventKit helper's path (`eventkit.ts`).
 *
 * Notion Calendar shows the iCloud calendar but has no API, Composio has no iCloud
 * integration, and the Google Calendar connector cannot see it, so the calendar is
 * reached at its source. Four tools: list calendars, list events, find free time,
 * create an event. No update or delete, deliberately.
 *
 * `create_event` is gated outside this process. The effect broker blocks it in unattended
 * turns and follows the effect mode in attended ones. When it asks, it renders the card
 * from the same arguments with the same parser (`calendarCreate.ts`), so what the user
 * approves is what gets written.
 */

const LIST_MAX_DAYS = 62
const FREE_MAX_DAYS = 31
const EVENTS_MAX = 300

const helper = eventkitHelper()
const CALENDARS = helper === undefined ? 'iCloud calendars' : 'calendars on this Mac'

const RESERVED_RULE =
  'Blocks titled "vrij houden" are reserved together-time: they are never free time, ' +
  'never propose them for anything and never schedule into them.'

function tools(): JsonRecord[] {
  // The reserved blocks are a habit of the iCloud calendar's owner, not of every Mac.
  const reserved = helper === undefined ? ` ${RESERVED_RULE}` : ''
  return [
    {
      name: 'list_calendars',
      description: `List the user’s ${CALENDARS} by name, including shared ones. Use these names in the other tools.`,
      annotations: { readOnlyHint: true },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'list_events',
      description:
        `Events in the user’s ${CALENDARS} for a day, week or date range, expanded (recurring events appear per occurrence). ` +
        `All times are ${CALENDAR_TIME_ZONE}. from and to take YYYY-MM-DD (to is inclusive) or YYYY-MM-DDTHH:MM; ` +
        `to defaults to the end of the from day, the range may cover ${LIST_MAX_DAYS} days. ` +
        `All-day events report start and end as their first and last day.${reserved === '' ? '' : ` Events marked reserved:true are "vrij houden" blocks.${reserved}`}`,
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'First day YYYY-MM-DD, or YYYY-MM-DDTHH:MM.' },
          to: { type: 'string', description: 'Last day YYYY-MM-DD (inclusive), or YYYY-MM-DDTHH:MM.' },
          calendars: { type: 'array', items: { type: 'string' }, description: 'Only these calendar names. Default: all.' },
        },
        required: ['from'],
        additionalProperties: false,
      },
    },
    {
      name: 'find_free_time',
      description:
        `Free slots in the user’s ${CALENDARS} between from and to, inside a daily window (default 08:00–22:00, ${CALENDAR_TIME_ZONE}). ` +
        'Timed events block unless marked free. All-day events do not block but come back in allDayEvents: mention a trip or ' +
        `holiday before proposing a slot on it.${reserved === '' ? '' : ` "vrij houden" blocks always block.${reserved}`} ` +
        `Range at most ${FREE_MAX_DAYS} days.`,
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'First day YYYY-MM-DD, or YYYY-MM-DDTHH:MM.' },
          to: { type: 'string', description: 'Last day YYYY-MM-DD (inclusive), or YYYY-MM-DDTHH:MM.' },
          minMinutes: { type: 'number', description: 'Shortest slot worth returning. Default 30.' },
          dayStart: { type: 'string', description: 'HH:MM. Default 08:00.' },
          dayEnd: { type: 'string', description: 'HH:MM. Default 22:00.' },
          calendars: { type: 'array', items: { type: 'string' }, description: 'Only these calendars block. Default: all.' },
        },
        required: ['from'],
        additionalProperties: false,
      },
    },
    {
      name: CALENDAR_CREATE_TOOL,
      description:
        `Create one event in one of the user’s ${CALENDARS}. Only after the user explicitly said yes to this exact event: ` +
        'first tell them the title, day, time and calendar and wait for their yes. Manor may then show them an approval card ' +
        'with the same details; a denial means do not retry. ' +
        `Times are ${CALENDAR_TIME_ZONE} wall-clock time, no offsets. ` +
        'Timed: start YYYY-MM-DDTHH:MM plus end (same format) or durationMinutes. All-day: start YYYY-MM-DD and ' +
        `optionally end as the last day.${reserved}`,
      annotations: { readOnlyHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          calendar: { type: 'string', description: 'Exact calendar name from list_calendars.' },
          start: { type: 'string', description: 'YYYY-MM-DDTHH:MM, or YYYY-MM-DD for all-day.' },
          end: { type: 'string', description: 'YYYY-MM-DDTHH:MM, or the last day YYYY-MM-DD for all-day.' },
          durationMinutes: { type: 'number', description: 'Instead of end, for a timed event.' },
          location: { type: 'string' },
          notes: { type: 'string' },
        },
        required: ['title', 'calendar', 'start'],
        additionalProperties: false,
      },
    },
  ]
}

function eventLine(event: Occurrence): JsonRecord {
  return {
    title: event.title,
    calendar: event.calendar,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    ...(event.location === undefined ? {} : { location: event.location }),
    ...(event.reserved ? { reserved: true } : {}),
    ...(event.transparent ? { free: true } : {}),
  }
}

async function calendarNames(): Promise<string[]> {
  return helper === undefined ? (await eventCalendars()).map(calendarName) : (await macCalendars(helper)).map(({ title }) => title)
}

function occurrences(range: Range, names: unknown): Promise<Occurrence[]> {
  return helper === undefined ? fetchOccurrences(range, names) : macOccurrences(helper, range, names)
}

/** Writes the approved event over CalDAV and answers with the calendar's name. */
async function createInICloud(event: CalendarCreate): Promise<string> {
  const dav = await calendarClient()
  const matches = pickCalendars(await eventCalendars(), [event.calendar])
  // The approval card names the calendar; two with that name would make it ambiguous.
  if (matches.length !== 1) {
    throw new Error(`${matches.length} calendars are called "${event.calendar}". Nothing was created; ask the user to rename one.`)
  }
  const calendar = matches[0]!
  const uid = randomUUID()
  // A transport failure may still have written the event, so the bot checks before retrying.
  const response = await calDav(
    'confirm the event was created; check with list_events before trying again',
    () => dav.createCalendarObject({ calendar, iCalString: buildCalendarIcs(event, uid), filename: `${uid}.ics` }),
  )
  if (!response.ok) {
    throw new Error(`iCloud refused the event (HTTP ${response.status}). Nothing was created; tell the user rather than retrying.`)
  }
  return calendarName(calendar)
}

async function call(name: unknown, arguments_: JsonRecord): Promise<unknown> {
  if (name === 'list_calendars') {
    return { timeZone: CALENDAR_TIME_ZONE, calendars: await calendarNames() }
  }
  if (name === 'list_events') {
    const range = parseRange(arguments_.from, arguments_.to, LIST_MAX_DAYS)
    const events = await occurrences(range, arguments_.calendars)
    return {
      timeZone: CALENDAR_TIME_ZONE,
      count: events.length,
      ...(events.length > EVENTS_MAX ? { truncated: `first ${EVENTS_MAX} shown, narrow the range` } : {}),
      events: events.slice(0, EVENTS_MAX).map(eventLine),
    }
  }
  if (name === 'find_free_time') {
    const range = parseRange(arguments_.from, arguments_.to, FREE_MAX_DAYS)
    const minMinutes = arguments_.minMinutes === undefined ? 30 : arguments_.minMinutes
    if (typeof minMinutes !== 'number' || !Number.isFinite(minMinutes) || minMinutes < 1) {
      throw new Error('minMinutes must be a positive number.')
    }
    const events = await occurrences(range, arguments_.calendars)
    const slots = freeSlots(events, range, {
      dayStart: typeof arguments_.dayStart === 'string' ? arguments_.dayStart : '08:00',
      dayEnd: typeof arguments_.dayEnd === 'string' ? arguments_.dayEnd : '22:00',
      minMinutes,
    })
    return {
      timeZone: CALENDAR_TIME_ZONE,
      slots,
      reservedBlocks: events.filter((event) => event.reserved).map(eventLine),
      // Not blocking, but a slot on a holiday is worth mentioning before proposing it.
      allDayEvents: events.filter((event) => event.allDay && !event.reserved).map(eventLine),
    }
  }
  if (name === CALENDAR_CREATE_TOOL) {
    const event = parseCalendarCreate(arguments_)
    const calendar = await (helper === undefined ? createInICloud(event) : macCreate(helper, event))
    return {
      created: true,
      title: event.title,
      calendar,
      when: whenLabel(event),
      ...(event.location === undefined ? {} : { location: event.location }),
    }
  }
  throw new Error(`Unknown calendar tool ${String(name)}.`)
}

// Importable for tests without starting a server on their stdin.
if (process.argv[1] !== undefined && /calendarMcp\.(?:ts|mjs)$/.test(process.argv[1])) {
  void serveMcp({
    name: helper === undefined ? 'manor-icloud-calendar' : 'manor-apple-calendar',
    tools: tools(),
    failureMessage: 'The calendar action failed.',
    callTool: async (name, arguments_) => [{ type: 'text', text: JSON.stringify(await call(name, arguments_)) }],
  }, '').catch((error: unknown) => {
    process.stderr.write(`[manor-calendar] ${error instanceof Error ? error.message : 'startup failed'}\n`)
    process.exitCode = 1
  })
}
