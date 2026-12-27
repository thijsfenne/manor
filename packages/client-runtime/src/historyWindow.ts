/** Page whole transcript rows so a turn's messages, tools and actions stay together. */
export const HISTORY_PAGE_SIZE = 30

export function historyStart(rows: readonly { key: string }[], firstKey: string | undefined): number {
  const index = firstKey === undefined ? -1 : rows.findIndex((row) => row.key === firstKey)
  return index < 0 ? Math.max(0, rows.length - HISTORY_PAGE_SIZE) : index
}

/**
 * What the first-frame estimate reads of a transcript row. Structural, so the rows of the
 * web and of the phone transcript both fit without this module knowing either.
 */
interface SizedRow {
  readonly key: string
  readonly kind?: string
  readonly event?: { readonly type?: string; readonly text?: string; readonly images?: readonly unknown[] }
  readonly answer?: readonly { readonly text?: string; readonly images?: readonly unknown[] }[]
  readonly activities?: readonly unknown[]
  readonly files?: readonly unknown[]
  readonly asks?: readonly unknown[]
  readonly sessions?: readonly unknown[]
  readonly drafts?: readonly unknown[]
  /** A quiet live message has no text, only `written`. */
  readonly live?: { readonly messages?: readonly { readonly text?: string; readonly written?: boolean }[] }
}

const LINE_PX = 18
/** What a row takes besides its text: padding and the gap to the next row. */
const ROW_CHROME_PX = 32
const PICTURES_PX = 140
const FILE_CARD_PX = 180
/** A reply wraps wider than the user's own bubble. */
const REPLY_COLUMNS = 96
const BUBBLE_COLUMNS = 84
/** A live message whose text the quiet view left out counts as one line. */
const QUIET_MESSAGE_CHARS = 80

const wrappedLines = (chars: number, columns: number) => Math.max(1, Math.ceil(chars / columns))
const lineBreaks = (text: string) => text.split('\n').length - 1
/** The height of a text, capped: past the cap it has filled its share of the screen anyway. */
const textPx = (text: string, columns: number, capPx: number) =>
  Math.min(capPx, (wrappedLines(text.length, columns) + lineBreaks(text)) * LINE_PX)

/**
 * The least height in pixels a transcript row can take. It only decides how many of the
 * newest rows mount on the first frame, so it must never come out taller than the row
 * draws: an estimate too high leaves a gap above the first rows.
 */
function minRowHeightPx(row: SizedRow): number {
  if (row.kind === 'session_list') return Math.min(row.sessions?.length ?? 0, 3) * 38
  if (row.kind === 'work_handoff' || row.kind === 'card_stack' || row.kind === 'work_thread_door') return 52
  if (row.kind === 'goal_card') return 160
  if (row.kind === 'work_thread_step') return 28
  if (row.kind === 'turn') {
    let height = ROW_CHROME_PX
    for (const reply of row.answer ?? []) {
      height += textPx(reply.text ?? '', REPLY_COLUMNS, 360)
      if ((reply.images?.length ?? 0) > 0) height += PICTURES_PX
    }
    for (const message of row.live?.messages ?? []) {
      height += Math.min(280, wrappedLines(message.text?.length ?? QUIET_MESSAGE_CHARS, REPLY_COLUMNS) * LINE_PX)
    }
    if ((row.activities?.length ?? 0) > 0) height += 24
    if ((row.files?.length ?? 0) > 0) height += FILE_CARD_PX
    if ((row.asks?.length ?? 0) > 0 || (row.drafts?.length ?? 0) > 0) height += 100
    return height
  }
  if (row.kind === 'event' && row.event !== undefined) {
    if (row.event.type === 'file_delivery') return FILE_CARD_PX
    const pictures = (row.event.images?.length ?? 0) > 0 ? PICTURES_PX : 0
    return ROW_CHROME_PX + textPx(row.event.text ?? '', BUBBLE_COLUMNS, 240) + pictures
  }
  return 36
}

/** Taller than any Mac window or phone screen the transcript is drawn in. */
const FIRST_FRAME_PX = 1400
const FIRST_FRAME_MIN_ROWS = 10

/**
 * Where the first frame of a thread starts: the fewest newest rows that surely fill the
 * screen, at least `FIRST_FRAME_MIN_ROWS` and at most a page. The rest of the page goes
 * in above them once that frame has been drawn.
 */
function initialHistoryStart(rows: readonly SizedRow[]): number {
  const pageStart = Math.max(0, rows.length - HISTORY_PAGE_SIZE)
  let start = rows.length
  let height = 0
  while (start > pageStart && (rows.length - start < FIRST_FRAME_MIN_ROWS || height < FIRST_FRAME_PX)) {
    start -= 1
    height += minRowHeightPx(rows[start]!)
  }
  return start
}

/**
 * Where the page starts: at `firstKey` once it has one, on the short first frame before.
 * Never later than the first frame would start: a thread that opened on a short newest
 * stretch pins `firstKey` to its first row, and the older rows that fill in behind it
 * would otherwise leave that short page standing.
 */
export function pageStart(rows: readonly SizedRow[], firstKey: string | undefined): number {
  const first = initialHistoryStart(rows)
  return firstKey === undefined ? first : Math.min(historyStart(rows, firstKey), first)
}

export function olderHistoryKey(rows: readonly { key: string }[], start: number, count = HISTORY_PAGE_SIZE): string | undefined {
  return rows[Math.max(0, start - count)]?.key
}

/**
 * Where the rendered page ends: just after `lastKey`, or at the newest row when there is
 * no `lastKey` (the page follows the thread) or its row has gone.
 */
export function historyEnd(rows: readonly { key: string }[], lastKey: string | undefined): number {
  const index = lastKey === undefined ? -1 : rows.findIndex((row) => row.key === lastKey)
  return index < 0 ? rows.length : index + 1
}

/** The next page down from a page that ends at `end`; undefined once that page reaches the newest row. */
export function newerHistoryKey(rows: readonly { key: string }[], end: number): string | undefined {
  const next = end + HISTORY_PAGE_SIZE
  return next >= rows.length ? undefined : rows[next - 1]?.key
}

/**
 * A page around row `index`, for a jump to an old row: a page before it and a page after
 * it, so it can centre and neither edge loads more at once, and nothing in between the
 * row and the newest page is rendered. `lastKey` is undefined when the page reaches the end.
 */
export function historyAround(rows: readonly { key: string }[], index: number): { firstKey: string | undefined; lastKey: string | undefined } {
  return {
    firstKey: rows[Math.max(0, index - HISTORY_PAGE_SIZE)]?.key,
    lastKey: index + HISTORY_PAGE_SIZE + 1 >= rows.length ? undefined : rows[index + HISTORY_PAGE_SIZE]?.key,
  }
}
