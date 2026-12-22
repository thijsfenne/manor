import { useLayoutEffect, useRef } from 'react'
import { CellsIcon } from '@hugeicons/core-free-icons'
import { SESSION_MARK_GLYPH, SESSION_MARK_TEXT, foldedSessions, type SessionListEntry, type SessionListRow, type SessionMark } from '../state'
import { EASE_TRAVEL, LATE_MARK, TAB_REORDER, prefersReducedMotion } from '../motion'
import { Icon } from './Icon'

const DOT: Record<SessionMark, string> = {
  waiting: 'bg-warn',
  working: 'bg-busy',
  started: 'bg-bg',
  failed: 'bg-danger',
  stopped: 'bg-dim',
  done: 'bg-ok',
}

const FOCUS = 'outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary'

/**
 * The Sessions of one stretch of a project thread, a row each (2026-12-21): the Sessions
 * mark with a dot for where it stands, and the title. A press opens the Session. Above
 * three rows the oldest finished ones wait behind a quiet line that opens them.
 */
export function SessionList({ row, open, onShowAll, onOpenChat }: {
  row: SessionListRow
  /** Whether the finished rows it folds away show too. */
  open: boolean
  onShowAll: () => void
  onOpenChat?: (chatId: string) => void
}) {
  const folded = foldedSessions(row.sessions)
  const shown = open ? row.sessions : folded.shown
  const listRef = useMovingRows(shown)
  return (
    <div className="flex w-full min-w-0 flex-col items-start gap-0.5 text-[13px]">
      <ul ref={listRef} aria-label="Sessions" className="relative m-0 flex w-full min-w-0 list-none flex-col items-start gap-0.5 p-0">
        {shown.map((session) => (
          <li key={session.chatId} data-session={session.chatId} className="flex max-w-full min-w-0">
            <SessionRow session={session} {...(onOpenChat === undefined ? {} : { onOpen: () => onOpenChat(session.chatId) })} />
          </li>
        ))}
      </ul>
      {open || folded.more === 0 ? null : (
        <button
          type="button"
          onClick={onShowAll}
          // Under the titles: the face's 26px and the row's gap.
          className={`ml-9 h-5.5 cursor-pointer rounded-sm border-0 bg-transparent p-0 text-left text-muted [font:inherit] hover:text-text ${FOCUS}`}
        >
          {folded.more} more done
        </button>
      )}
    </div>
  )
}

function SessionRow({ session, onOpen }: { session: SessionListEntry; onOpen?: () => void }) {
  const { mark, title } = session
  const glyph = SESSION_MARK_GLYPH[mark]
  return (
    <button
      type="button"
      disabled={onOpen === undefined}
      onClick={onOpen}
      aria-label={`${title}, ${SESSION_MARK_TEXT[mark]}`}
      data-session-cards={session.cardKeys.join(' ')}
      className={`grid h-7.5 max-w-full min-w-0 cursor-pointer grid-cols-[26px_minmax(0,1fr)] items-center gap-x-2.5 rounded-md border-0 bg-transparent p-0 text-left text-text [font:inherit] disabled:cursor-default ${FOCUS}`}
    >
      <span aria-hidden="true" className="relative inline-flex size-6.5 items-center justify-center rounded-full border border-line bg-surface-2 text-muted">
        <Icon icon={CellsIcon} size={15} />
        <span className={`absolute -right-1 -bottom-0.75 inline-flex size-3.5 items-center justify-center rounded-full border-2 border-bg text-bg ${DOT[mark]}`}>
          {mark === 'working' ? <span className="session-pulse absolute inset-0 rounded-full bg-busy" /> : null}
          {mark === 'started' ? <span className="absolute inset-0 rounded-full border-[1.5px] border-muted" /> : null}
          {glyph === undefined ? null : (
            <svg width="10" height="10" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
              <path d={glyph} />
            </svg>
          )}
        </span>
      </span>
      <span className="truncate leading-[17px] font-medium">{title}</span>
    </button>
  )
}

/**
 * A row whose Session moved up or down the list travels there, and one that joins fades
 * in. Measured inside the list, so a thread that scrolls or grows moves nothing here.
 */
function useMovingRows(shown: readonly SessionListEntry[]) {
  const listRef = useRef<HTMLUListElement>(null)
  const places = useRef<ReadonlyMap<string, number> | null>(null)
  const order = shown.map(({ chatId }) => chatId).join('\0')
  useLayoutEffect(() => {
    const rows = [...listRef.current?.querySelectorAll<HTMLElement>('[data-session]') ?? []]
    const before = places.current
    places.current = new Map(rows.map((row) => [row.dataset.session!, row.offsetTop]))
    if (before === null || prefersReducedMotion()) return
    for (const row of rows) {
      const from = before.get(row.dataset.session!)
      const moved = from === undefined ? 0 : from - row.offsetTop
      if (from === undefined) row.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: LATE_MARK.duration! * 1000, easing: 'ease-out' })
      else if (moved !== 0) row.animate?.([{ transform: `translateY(${moved}px)` }, { transform: 'none' }], { duration: TAB_REORDER.duration! * 1000, easing: `cubic-bezier(${EASE_TRAVEL.join(', ')})` })
    }
  }, [order])
  return listRef
}
