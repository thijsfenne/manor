import { scrubCredentialText } from './store.js'
import { isNonArrayRecord } from './isRecord.js'

export const MAX_BROWSER_DIFF_CHARS = 2_400
const MAX_TEXT_ITEMS = 12
const MAX_CONTROL_ITEMS = 10
const MAX_ERROR_ITEMS = 5
const MAX_LINE_CHARS = 180
const MAX_ERROR_CHARS = 200
const MAX_SELECTOR_CHARS = 120
const MAX_CONTROL_FIELD_CHARS = 80
const MAX_URL_CHARS = 200
const MAX_TITLE_CHARS = 120
const TOO_LARGE_TEXT_LINES = 40
const TOO_LARGE_TEXT_CHARS = 3_500
const TOO_LARGE_CONTROLS = 30
/** Joins the parts of a signature; a unit separator never occurs in page text. */
const SEPARATOR = '\u001f'

export interface BrowserDiffControl {
  selector: string
  tag: string
  label?: string
  text?: string
  value?: string
}

export interface BrowserDiffError {
  level: string
  text: string
}

export interface BrowserChangeReport {
  status: 'changed' | 'unchanged' | 'too_large' | 'unavailable'
  summary: string
  url?: { from: string; to: string }
  title?: { from: string; to: string }
  textAdded?: string[]
  textRemoved?: string[]
  controlsAdded?: BrowserDiffControl[]
  controlsRemoved?: BrowserDiffControl[]
  newErrors?: BrowserDiffError[]
  counts?: {
    textAdded: number
    textRemoved: number
    controlsAdded: number
    controlsRemoved: number
  }
  truncated?: true
}

interface ParsedControl {
  signature: string
  summary: BrowserDiffControl
}

interface ParsedConsole {
  signature: string
  level: string
  text: string
}

export interface ParsedBrowserSnapshot {
  url: string
  title: string
  visibleText: string
  controls: ParsedControl[]
  console: ParsedConsole[]
}

const clip = (value: string, max: number): string =>
  value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`

/** Everything that leaves in a report passes through here, so no credential shape does. */
const scrubbed = (value: string, max: number): string => clip(scrubCredentialText(value), max)

const count = (total: number, noun: string): string => `${total} ${noun}${total === 1 ? '' : 's'}`

const trimmed = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined

function parseControl(item: unknown): ParsedControl | undefined {
  if (!isNonArrayRecord(item) || typeof item.selector !== 'string' || typeof item.tag !== 'string') return undefined
  const type = typeof item.type === 'string' ? item.type.toLowerCase() : undefined
  const label = trimmed(item.label)
  const text = trimmed(item.text)
  // Never carry any value from a password input into a diff or signature.
  const value = type !== 'password' && typeof item.value === 'string' ? item.value : undefined
  const summary: BrowserDiffControl = {
    selector: clip(item.selector, MAX_SELECTOR_CHARS),
    tag: item.tag,
    ...(label === undefined ? {} : { label: clip(label, MAX_CONTROL_FIELD_CHARS) }),
    ...(text === undefined ? {} : { text: clip(text, MAX_CONTROL_FIELD_CHARS) }),
    ...(value === undefined ? {} : { value: clip(value, MAX_CONTROL_FIELD_CHARS) }),
  }
  const signature = [summary.selector, summary.tag, type ?? '', summary.label ?? '', summary.text ?? '', summary.value ?? '']
    .join(SEPARATOR)
  return { signature, summary }
}

function parseConsoleEntry(item: unknown): ParsedConsole | undefined {
  if (!isNonArrayRecord(item) || typeof item.text !== 'string') return undefined
  const level = typeof item.level === 'string' ? item.level : 'error'
  const timestamp = typeof item.timestamp === 'number' ? item.timestamp : 0
  return { signature: [level, item.text, timestamp].join(SEPARATOR), level, text: item.text }
}

function parseList<T>(raw: unknown, parse: (item: unknown) => T | undefined): T[] {
  if (!Array.isArray(raw)) return []
  const parsed: T[] = []
  for (const item of raw) {
    const entry = parse(item)
    if (entry !== undefined) parsed.push(entry)
  }
  return parsed
}

export function parseBrowserSnapshot(raw: unknown): ParsedBrowserSnapshot | undefined {
  if (!isNonArrayRecord(raw)) return undefined
  if (typeof raw.url !== 'string' || typeof raw.title !== 'string' || typeof raw.visibleText !== 'string') {
    return undefined
  }
  return {
    url: raw.url,
    title: raw.title,
    visibleText: raw.visibleText,
    controls: parseList(raw.interactiveElements, parseControl),
    console: parseList(raw.console, parseConsoleEntry),
  }
}

function visibleLines(text: string): string[] {
  const lines: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const clean = raw.replace(/\s+/g, ' ').trim()
    if (clean !== '') lines.push(clean)
  }
  return lines
}

/**
 * What one list holds more often than the other, in the order it appears. A key that
 * occurs twice before and three times after counts as one addition, never as three.
 */
function multisetDiff<T>(
  before: readonly T[],
  after: readonly T[],
  keyOf: (item: T) => string,
): { added: T[]; removed: T[] } {
  // Per key, how much more often it occurs after than before: positive is added, negative removed.
  const surplus = new Map<string, number>()
  for (const item of after) surplus.set(keyOf(item), (surplus.get(keyOf(item)) ?? 0) + 1)
  for (const item of before) surplus.set(keyOf(item), (surplus.get(keyOf(item)) ?? 0) - 1)
  const take = (items: readonly T[], sign: 1 | -1): T[] => items.filter((item) => {
    const key = keyOf(item)
    const left = (surplus.get(key) ?? 0) * sign
    if (left <= 0) return false
    surplus.set(key, (left - 1) * sign)
    return true
  })
  return { added: take(after, 1), removed: take(before, -1) }
}

/** Console entries the page logged since `before`. Warnings are noise and stay out. */
function newConsoleErrors(
  before: readonly ParsedConsole[],
  after: readonly ParsedConsole[],
): BrowserDiffError[] {
  const seen = new Map<string, number>()
  for (const entry of before) seen.set(entry.signature, (seen.get(entry.signature) ?? 0) + 1)
  const fresh: BrowserDiffError[] = []
  for (const entry of after) {
    const left = seen.get(entry.signature) ?? 0
    if (left > 0) seen.set(entry.signature, left - 1)
    else if (entry.level !== 'warning') fresh.push({ level: entry.level, text: scrubbed(entry.text, MAX_ERROR_CHARS) })
  }
  return fresh
}

function scrubControl({ selector, tag, label, text, value }: BrowserDiffControl): BrowserDiffControl {
  return {
    selector: scrubbed(selector, MAX_SELECTOR_CHARS),
    tag,
    ...(label === undefined ? {} : { label: scrubbed(label, MAX_CONTROL_FIELD_CHARS) }),
    ...(text === undefined ? {} : { text: scrubbed(text, MAX_CONTROL_FIELD_CHARS) }),
    ...(value === undefined ? {} : { value: scrubbed(value, MAX_CONTROL_FIELD_CHARS) }),
  }
}

/** The lists a report sheds first when it is too long: what left the page before what arrived. */
const TRIM_ORDER = ['controlsRemoved', 'textRemoved', 'controlsAdded', 'textAdded', 'newErrors'] as const

/** Drops list items from the end, one at a time, until the report fits `MAX_BROWSER_DIFF_CHARS`. */
function enforceSizeBound(report: BrowserChangeReport): BrowserChangeReport {
  const bounded: BrowserChangeReport = { ...report }
  while (JSON.stringify(bounded).length > MAX_BROWSER_DIFF_CHARS) {
    const field = TRIM_ORDER.find((name) => bounded[name] !== undefined)
    if (field === undefined) break
    const list: unknown[] = bounded[field]!
    if (list.length > 1) (bounded[field] as unknown[]) = list.slice(0, -1)
    else delete bounded[field]
    bounded.truncated = true
  }
  return bounded
}

interface Move {
  from: string
  to: string
}

/** A URL or title that moved, both sides scrubbed; undefined when it stayed the same. */
function moved(from: string, to: string): Move | undefined {
  const move = { from: scrubCredentialText(from), to: scrubCredentialText(to) }
  return move.from === move.to ? undefined : move
}

const clipMove = (move: Move, max: number): Move => ({ from: clip(move.from, max), to: clip(move.to, max) })

/**
 * Produces a short, strictly bounded summary of visible page changes between two
 * snapshots. All text passes through credential scrubbing before leaving the server.
 * `initialUrl` and `initialTitle` name where a run started when `rawBefore` is a later page.
 */
export function summarizeBrowserChanges(
  rawBefore: unknown,
  rawAfter: unknown,
  options: {
    initialUrl?: string
    initialTitle?: string
  } = {},
): BrowserChangeReport {
  const before = parseBrowserSnapshot(rawBefore)
  const after = parseBrowserSnapshot(rawAfter)
  if (before === undefined || after === undefined) {
    return { status: 'unavailable', summary: 'Change report unavailable on this page.' }
  }
  const url = moved(options.initialUrl ?? before.url, after.url)
  const title = moved(options.initialTitle ?? before.title, after.title)
  const text = multisetDiff(visibleLines(before.visibleText), visibleLines(after.visibleText), (line) => line)
  const controls = multisetDiff(before.controls, after.controls, (control) => control.signature)
  const errors = newConsoleErrors(before.console, after.console)

  const textLines = text.added.length + text.removed.length
  const controlCount = controls.added.length + controls.removed.length
  if (url === undefined && title === undefined && textLines === 0 && controlCount === 0 && errors.length === 0) {
    return { status: 'unchanged', summary: 'No visible page change.' }
  }

  const location = {
    ...(url === undefined ? {} : { url: clipMove(url, MAX_URL_CHARS) }),
    ...(title === undefined ? {} : { title: clipMove(title, MAX_TITLE_CHARS) }),
  }
  const newErrors = errors.length > 0 ? { newErrors: errors.slice(0, MAX_ERROR_ITEMS) } : {}
  const errorNote = `${errors.length} new page ${errors.length === 1 ? 'error' : 'errors'}`

  let textChars = 0
  for (const line of text.added) textChars += line.length
  for (const line of text.removed) textChars += line.length
  if (textLines > TOO_LARGE_TEXT_LINES || textChars > TOO_LARGE_TEXT_CHARS || controlCount > TOO_LARGE_CONTROLS) {
    const parts: string[] = []
    if (url !== undefined) parts.push(`URL changed to ${clip(url.to, 120)}`)
    if (textLines > 0) parts.push(`${count(textLines, 'text line')} changed`)
    if (controlCount > 0) parts.push(`${count(controlCount, 'control')} changed`)
    if (errors.length > 0) parts.push(errorNote)
    return enforceSizeBound({
      status: 'too_large',
      summary: `Page changed too much to summarise (${parts.join(', ')}). Call browser_snapshot to read it.`,
      ...location,
      ...newErrors,
      counts: {
        textAdded: text.added.length,
        textRemoved: text.removed.length,
        controlsAdded: controls.added.length,
        controlsRemoved: controls.removed.length,
      },
      truncated: true,
    })
  }

  const parts: string[] = []
  if (url !== undefined) parts.push(`navigated to ${clip(url.to, 100)}`)
  if (title !== undefined) parts.push(`title changed to "${clip(title.to, 60)}"`)
  if (text.added.length > 0) parts.push(`${count(text.added.length, 'text line')} appeared`)
  if (text.removed.length > 0) parts.push(`${count(text.removed.length, 'text line')} disappeared`)
  if (controlCount > 0) parts.push(`${count(controlCount, 'control')} changed`)
  if (errors.length > 0) parts.push(errorNote)
  const sentence = parts.join(', ')

  const lines = (list: readonly string[]) => list.slice(0, MAX_TEXT_ITEMS).map((line) => scrubbed(line, MAX_LINE_CHARS))
  const summaries = (list: readonly ParsedControl[]) => list.slice(0, MAX_CONTROL_ITEMS).map((item) => scrubControl(item.summary))
  const truncated =
    text.added.length > MAX_TEXT_ITEMS ||
    text.removed.length > MAX_TEXT_ITEMS ||
    controls.added.length > MAX_CONTROL_ITEMS ||
    controls.removed.length > MAX_CONTROL_ITEMS ||
    errors.length > MAX_ERROR_ITEMS

  return enforceSizeBound({
    status: 'changed',
    summary: `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`,
    ...location,
    ...(text.added.length > 0 ? { textAdded: lines(text.added) } : {}),
    ...(text.removed.length > 0 ? { textRemoved: lines(text.removed) } : {}),
    ...(controls.added.length > 0 ? { controlsAdded: summaries(controls.added) } : {}),
    ...(controls.removed.length > 0 ? { controlsRemoved: summaries(controls.removed) } : {}),
    ...newErrors,
    ...(truncated ? { truncated: true } : {}),
  })
}
