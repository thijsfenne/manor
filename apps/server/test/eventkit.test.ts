import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { macCreate, macOccurrences } from '../src/mcp/calendarMac.js'
import { eventkitArgs, eventkitHelper, runEventkit } from '../src/mcp/eventkit.js'
import { appleCalendarMcpDraft, calendarMcpDraft } from '../src/mcp/calendarRegistration.js'
import { remindersMcpDraft } from '../src/mcp/remindersRegistration.js'
import { RemindersSource } from '../src/reminders.js'
import { liveAppConnectionPorts } from '../src/appConnectionPorts.js'

/** A stand-in for the signed helper: answers by its first word and writes down how it was called. */
function helper(answers: Record<string, unknown>, failure?: string) {
  const dir = mkdtempSync(path.join(tmpdir(), 'manor-eventkit-'))
  const file = path.join(dir, 'helper')
  const log = path.join(dir, 'calls')
  writeFileSync(log, '')
  writeFileSync(file, `#!${process.execPath}
const args = process.argv.slice(2)
require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n')
${failure === undefined ? '' : `console.error(${JSON.stringify(`Error: ${failure}`)}); process.exit(1)`}
console.log(JSON.stringify((${JSON.stringify(answers)})[args[0]] ?? null))
`)
  chmodSync(file, 0o755)
  return { file, calls: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as string[]) }
}

const CALENDARS = [
  { id: 'c1', title: 'Work', writable: true },
  { id: 'c2', title: 'Holidays', writable: false },
  { id: 'c3', title: 'Home', writable: true },
  { id: 'c4', title: 'Home', writable: true },
]

describe('the EventKit helper', () => {
  it('reaches a connector as an argument and never as an env key', () => {
    const draft = appleCalendarMcpDraft('/app/helper')!
    expect(eventkitHelper(draft.args)).toBe('/app/helper')
    expect(draft.envKeys.some((key) => key.includes('EVENTKIT'))).toBe(false)
    expect(eventkitHelper(calendarMcpDraft().args)).toBeUndefined()
    expect(appleCalendarMcpDraft(undefined)).toBeUndefined()
    expect(eventkitArgs('/x')).toEqual(['--eventkit', '/x'])
  })

  it('passes on the helper’s own words when macOS refuses', async () => {
    const { file } = helper({}, 'Manor has no access to Calendars.')
    await expect(runEventkit(file, ['calendars'])).rejects.toThrow('Manor has no access to Calendars.')
  })

  it.each(['granted', 'denied', 'restricted', 'undetermined'] as const)('reads the permission %s', async (access) => {
    const { file, calls } = helper({ access: { access } })
    const ports = liveAppConnectionPorts(vi.fn())
    expect(await ports.appleAccess(file, 'calendar', 'status')).toBe(access)
    expect(calls()).toEqual([['access', 'status', 'calendar']])
  })
})

describe('Apple Calendar on this Mac', () => {
  const range = { start: Date.UTC(2027, 0, 4), end: Date.UTC(2027, 0, 9) }

  it('reads timed and all-day events in order, narrowed to the calendars asked for', async () => {
    const { file, calls } = helper({
      calendars: CALENDARS,
      events: [
        { calendar: 'Work', title: 'Review', start: Date.UTC(2027, 0, 5, 9), end: Date.UTC(2027, 0, 5, 10), allDay: false, free: false },
        { calendar: 'Work', title: 'Trip', start: Date.UTC(2027, 0, 4), end: Date.UTC(2027, 0, 6), allDay: true, firstDay: '2027-01-04', lastDay: '2027-01-05', free: true },
      ],
    })
    const found = await macOccurrences(file, range, ['work'])
    expect(found.map(({ title, allDay, transparent }) => ({ title, allDay, transparent }))).toEqual([
      { title: 'Trip', allDay: true, transparent: true },
      { title: 'Review', allDay: false, transparent: false },
    ])
    expect(calls().at(-1)).toEqual(['events', '--from', String(range.start), '--to', String(range.end), '--calendar-id', 'c1'])
    await expect(macOccurrences(file, range, ['Nope'])).rejects.toThrow(/No calendar by that name/)
  })

  const event = { calendar: 'Work', title: 'Lunch', allDay: false as const, start: range.start, end: range.start + 3_600_000 }

  it('creates in the calendar the card named', async () => {
    const { file, calls } = helper({ calendars: CALENDARS, 'create-event': { id: 'e1' } })
    expect(await macCreate(file, event as never)).toBe('Work')
    expect(calls().at(-1)).toEqual(['create-event', '--calendar-id', 'c1', '--title', 'Lunch', '--start', String(event.start), '--end', String(event.end)])
  })

  it.each([['Holidays', /cannot be changed/], ['Home', /2 calendars are called/]])('creates nothing in %s', async (calendar, reason) => {
    const { file, calls } = helper({ calendars: CALENDARS })
    await expect(macCreate(file, { ...event, calendar } as never)).rejects.toThrow(reason)
    expect(calls().map(([command]) => command)).toEqual(['calendars'])
  })
})

describe('Apple Reminders through the helper', () => {
  it('is only used on a Mac without a Reminders CLI', () => {
    expect(eventkitHelper(remindersMcpDraft({}, undefined).args)).toBe(eventkitHelper(remindersMcpDraft().args))
    expect(eventkitHelper(remindersMcpDraft({}, '/app/helper').args)).toBe('/app/helper')
  })

  it('lists what is open, and keeps a shared list marked', async () => {
    const { file, calls } = helper({
      list: [{ id: 'l1', title: 'Groceries', overdueCount: 0, reminderCount: 1, shared: true }],
      show: [{ id: 'r1', title: 'Milk', isCompleted: false, listID: 'l1', listName: 'Groceries', priority: 'none' }],
    })
    const source = new RemindersSource({ eventkit: file, log: () => undefined })
    const state = await source.load()
    expect(state).toMatchObject({ status: 'ready', reminders: [{ id: 'r1', title: 'Milk' }] })
    expect(calls().map(([command]) => command)).toEqual(expect.arrayContaining(['list', 'show']))
  })
})
