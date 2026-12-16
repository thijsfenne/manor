/**
 * How a thread at its end keeps its last message in place when the footer floating over
 * it changes height.
 *
 * - `freeze`: the footer shrank. The scroll view holds still while the list goes to its
 *   end, or closing a docked card sinks a short chat below the composer.
 * - `follow`: the footer grew, or was measured for the first time and stands in for its
 *   estimate. The list goes to its end once it has the new inset; freezing here would
 *   hold the thread where the taller footer covers its last message.
 * - `null`: the reader is elsewhere, the thread is empty or the height stayed.
 */
export function footerPin({ previous, next, measured, atEnd, hasRows }: {
  previous: number
  next: number
  /** False for the footer's first layout, when `previous` is only the estimate. */
  measured: boolean
  atEnd: boolean
  hasRows: boolean
}): 'freeze' | 'follow' | null {
  if (!atEnd || !hasRows) return null
  if (!measured) return 'follow'
  return next < previous ? 'freeze' : next > previous ? 'follow' : null
}
