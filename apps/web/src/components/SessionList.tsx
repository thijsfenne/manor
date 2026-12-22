import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { CellsIcon } from '@hugeicons/core-free-icons'
import { sessionRuntimeLabel, subscribeOffModels, type SessionRuntime } from '@manor/client-runtime/runtime-choices'
import { SESSION_MARK_GLYPH, SESSION_MARK_TEXT, foldedSessions, sessionBranches, type SessionListEntry, type SessionListRow, type SessionMark } from '../state'
import { EASE_TRAVEL, LATE_MARK, TAB_REORDER, prefersReducedMotion } from '../motion'
import { Icon } from './Icon'
import { ProviderMark } from './ProviderMark'

const DOT: Record<SessionMark, string> = {
  waiting: 'bg-warn',
  working: 'bg-busy',
  started: 'bg-bg',
  failed: 'bg-danger',
  stopped: 'bg-dim',
  done: 'bg-ok',
}

const FOCUS = 'outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary'

/** A row is 38px high, 6px above the next; the line that opens the rest is 22px. */
const ROW_STEP = 44
const ROW_CENTRE = 19
const MORE_CENTRE = 11

/**
 * The Sessions of one stretch of a project thread, a row each (2026-12-21): the Sessions
 * mark with a dot for where it stands, the title, and under it what the Session runs on.
 * It has no frame, time or chevron, so it never reads as a subagent's card. A press opens
 * the Session. Several stand under the title "Sessions", tied to it by one branching line (2026-12-22). Above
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
  const more = open ? 0 : folded.more
  const several = row.sessions.length > 1
  const listRef = useMovingRows(shown)
  const list = (
    <div className={`relative flex w-full min-w-0 flex-col items-start gap-1.5 text-[13px]${several ? ' pl-5.5' : ''}`}>
      {several ? (
        <svg aria-hidden="true" fill="none" strokeWidth="1.25" className="pointer-events-none absolute top-0 left-0 h-full w-5.5 stroke-dim opacity-60">
          <path d={sessionBranches([...shown.map((_, index) => index * ROW_STEP + ROW_CENTRE), ...(more === 0 ? [] : [shown.length * ROW_STEP + MORE_CENTRE])])} />
        </svg>
      ) : null}
      <ul ref={listRef} aria-label="Sessions" className="relative m-0 flex w-full min-w-0 list-none flex-col items-start gap-1.5 p-0">
        {shown.map((session) => (
          <li key={session.chatId} data-session={session.chatId} className="flex max-w-full min-w-0">
            <SessionRow session={session} {...(onOpenChat === undefined ? {} : { onOpen: () => onOpenChat(session.chatId) })} />
          </li>
        ))}
      </ul>
      {more === 0 ? null : (
        <button
          type="button"
          onClick={onShowAll}
          className={`h-5.5 cursor-pointer rounded-sm border-0 bg-transparent p-0 text-left text-muted [font:inherit] hover:text-text ${FOCUS}`}
        >
          {more} more done
        </button>
      )}
    </div>
  )
  return several ? (
    <div className="flex w-full min-w-0 flex-col gap-1">
      <span aria-hidden="true" className="text-[13px] leading-[18px] text-muted">Sessions</span>
      {list}
    </div>
  ) : list
}

function SessionRow({ session, onOpen }: { session: SessionListEntry; onOpen?: () => void }) {
  const { mark, title, runtime } = session
  const label = useRuntimeLabel(runtime)
  const glyph = SESSION_MARK_GLYPH[mark]
  return (
    <button
      type="button"
      disabled={onOpen === undefined}
      onClick={onOpen}
      aria-label={`${title}, ${SESSION_MARK_TEXT[mark]}`}
      aria-description={label}
      data-session-cards={session.cardKeys.join(' ')}
      className={`grid h-9.5 max-w-full min-w-0 cursor-pointer grid-cols-[26px_minmax(0,1fr)] items-center gap-x-2.5 rounded-md border-0 bg-transparent p-0 text-left text-text [font:inherit] disabled:cursor-default ${FOCUS}`}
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
      <span className="flex min-w-0 flex-col gap-px">
        <span className="truncate leading-[17px] font-medium">{title}</span>
        {runtime === undefined ? null : (
          <span className="flex min-w-0 items-center gap-1.25 text-meta text-muted">
            <ProviderMark driver={runtime.driver} size={12} />
            <span className="truncate">{label}</span>
          </span>
        )}
      </span>
    </button>
  )
}

/** Redrawn when an account's own model names arrive after the thread. */
function useRuntimeLabel(runtime: SessionRuntime | undefined): string | undefined {
  const read = () => runtime === undefined ? undefined : sessionRuntimeLabel(runtime)
  return useSyncExternalStore(subscribeOffModels, read, read)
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
