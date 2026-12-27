import { nextRunAfter } from '../routineSchedule.js'

/**
 * A turn the provider ended because the plan's usage limit is spent, read from the
 * provider's own words. Each CLI says it differently, so each driver asks the reader for
 * its own provider; the reset moment is whatever that text names, undefined when it
 * names none.
 */
export interface UsageLimitStop {
  resetsAt?: number
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/**
 * A clock reading this late still means today's moment, not tomorrow's. Longer than all
 * retries on one reset take together, or a repeated refusal would read as a new window.
 */
const LATE_READING_MS = 30 * 60_000

/** The Mac's own zone: Codex names its reset in local time without saying which zone. */
const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

/**
 * The next moment the wall clock in `zone` reads this time (and date, when named). A
 * cron of one minute does that in the zone's own calendar, daylight saving included.
 */
function nextWallTime(
  parts: { hour: number; minute: number; day?: number; month?: number },
  zone: string,
  now: number,
): number | undefined {
  const { hour, minute, day, month } = parts
  if (hour > 23 || minute > 59 || (day !== undefined && (day < 1 || day > 31))) return undefined
  const cron = `${minute} ${hour} ${day ?? '*'} ${month === undefined ? '*' : month + 1} *`
  try {
    return nextRunAfter(cron, zone, now - LATE_READING_MS)
  } catch {
    return undefined
  }
}

const to24 = (hour: number, meridiem: string | undefined): number => {
  if (meridiem === undefined) return hour
  const pm = meridiem.toLowerCase() === 'pm'
  if (hour === 12) return pm ? 12 : 0
  return pm ? hour + 12 : hour
}

const monthOf = (name: string | undefined): number | undefined => {
  if (name === undefined) return undefined
  const index = MONTHS.indexOf(name.slice(0, 3).toLowerCase())
  return index === -1 ? undefined : index
}

/**
 * Claude Code's limit lines, as its result text:
 * `You've hit your session limit · resets 12:20pm (Europe/Amsterdam)`, the same with
 * `5-hour` or `weekly`, a spend limit that adds `your session limit resets 5:40pm (…)`,
 * and the older `Claude AI usage limit reached|<epoch seconds>`.
 */
export function claudeUsageLimit(text: string, now = Date.now()): UsageLimitStop | undefined {
  const trimmed = text.trim()
  const legacy = /^Claude AI usage limit reached\|(\d{9,})/.exec(trimmed)
  if (legacy !== null) return { resetsAt: Number(legacy[1]) * 1000 }
  if (!/^(?:Claude AI usage limit reached|You['’]ve hit your [^\n]{0,80}?\blimit\b)/i.test(trimmed)) return undefined
  const reset = /\bresets (?:([A-Z][a-z]{2,8})\.? (\d{1,2})(?:,| at)? )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*\(([^)]+)\)/i.exec(trimmed)
  if (reset === null) return {}
  const [, monthName, day, hour, minute, meridiem, zone] = reset
  const month = monthOf(monthName)
  const resetsAt = nextWallTime({
    hour: to24(Number(hour), meridiem),
    minute: Number(minute ?? 0),
    ...(month === undefined || day === undefined ? {} : { month, day: Number(day) }),
  }, zone ?? localZone(), now)
  return resetsAt === undefined ? {} : { resetsAt }
}

/**
 * Codex's limit, from the turn's error: `codexErrorInfo` says `usageLimitExceeded`, and
 * the message names the moment in local time, `try again at 12:24 PM.` or
 * `try again at Sep 19th, 2026 10:20 AM.`
 */
export function codexUsageLimit(message: string, errorInfo: unknown, now = Date.now()): UsageLimitStop | undefined {
  const flagged = errorInfo === 'usageLimitExceeded'
  if (!flagged && !/\bYou['’]ve hit your usage limit\b/i.test(message)) return undefined
  const reset = /\btry again at (?:([A-Z][a-z]{2,8})\.? (\d{1,2})(?:st|nd|rd|th)?,? (?:\d{4} )?)?(\d{1,2}):(\d{2})\s*(AM|PM)?/i.exec(message)
  if (reset === null) return {}
  const [, monthName, day, hour, minute, meridiem] = reset
  const month = monthOf(monthName)
  const resetsAt = nextWallTime({
    hour: to24(Number(hour), meridiem),
    minute: Number(minute),
    ...(month === undefined || day === undefined ? {} : { month, day: Number(day) }),
  }, localZone(), now)
  return resetsAt === undefined ? {} : { resetsAt }
}
