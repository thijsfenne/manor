import { workCardInView, workDecisionOpen, type Row, type ScreenSpan } from '@manor/client-runtime/state'

/**
 * The open Session cards the thread counts as shown, so while all of them are,
 * the pill above the composer stays away. Only a card measured out of view brings it up.
 * A card that has just arrived is not measured yet; showing the pill at once would flash
 * it, since the card is then measured in view and the pill goes again.
 */
export function cardsShownInThread(openKeys: readonly string[], measuredOut: ReadonlySet<string>): ReadonlySet<string> {
  return new Set(openKeys.filter((key) => !measuredOut.has(key)))
}

/**
 * Whether a measured card is out of view, so the pill stands. A card the list has not
 * rendered sits in history and is out. `settlingAtEnd` marks the measurement in the frame
 * after the rows changed while the list keeps its end in view: the list lays a new or grown
 * row out first and pins its end a frame later, so a card reaching below the visible part
 * is on its way in and must not bring up a pill the next measurement drops. Any later
 * measurement, after a scroll or a new footer height, takes the card where it is.
 */
export function workCardOut(card: ScreenSpan | undefined, view: ScreenSpan, settlingAtEnd: boolean): boolean {
  if (card === undefined) return true
  if (settlingAtEnd && card.bottom > view.bottom) return false
  return !workCardInView(card, view)
}

/**
 * Whether a row holds a card that waits on the user, or a Session that can still become one.
 * The thread's end keeps the pill's room for both: made only when the result lands, that room
 * would push the text up under the reader. A sent follow-up and a brief its project thread
 * took over get their card elsewhere.
 */
export function holdsWorkCard(row: Row): boolean {
  if (row.kind === 'session_list') return row.sessions.some(({ mark }) => mark !== 'done' && mark !== 'rejected')
  const cards = row.kind === 'card_stack' ? row.cards : row.kind === 'work_handoff' ? [row] : []
  return cards.some((card) => workDecisionOpen(card) ||
    card.status === 'Working' && card.report === undefined && card.followUp === undefined && card.forwarded === undefined)
}

/**
 * Whether a card waits above the thread's last row, or can still come there. A last row that
 * is itself the card needs no pill at the end, but a list of Sessions does: it stays last
 * when the card of one of its Sessions comes in above it.
 */
export const cardAboveThreadEnd = (rows: readonly Row[]): boolean =>
  rows.some((row, index) => (index < rows.length - 1 || row.kind === 'session_list') && holdsWorkCard(row))
