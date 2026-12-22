import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { CellsIcon } from '@hugeicons/core-free-icons'
import { sessionRuntimeLabel, subscribeOffModels, type SessionRuntime } from '@manor/client-runtime/runtime-choices'
import { SESSION_MARK_GLYPH, SESSION_MARK_TEXT, foldedSessions, sessionBranches, sessionEntryKey, type SessionListEntry, type SessionListRow, type SessionMark } from '../state'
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
  rejected: 'bg-dim',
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
 * the Session. A proposal the user rejected stands there too, struck through and muted, with
 * nothing to press. Several stand under the title "Sessions", tied to it by one branching line
 * (2026-12-22). Above three rows the oldest finished ones wait behind a quiet line that opens them.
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
  const more = open ? null : folded.more
  const several = row.sessions.length > 1
  const listRef = useMovingRows(shown)
  const list = (
    <div className={`relative flex w-full min-w-0 flex-col items-start gap-1.5 text-[13px]${several ? ' pl-5.5' : ''}`}>
      {several ? (
        <svg aria-hidden="true" fill="none" strokeWidth="1.25" className="pointer-events-none absolute top-0 left-0 h-full w-5.5 stroke-dim opacity-60">
          <path d={sessionBranches([...shown.map((_, index) => index * ROW_STEP + ROW_CENTRE), ...(more === null ? [] : [shown.length * ROW_STEP + MORE_CENTRE])])} />
        </svg>
      ) : null}
      <ul ref={listRef} aria-label="Sessions" className="relative m-0 flex w-full min-w-0 list-none flex-col items-start gap-1.5 p-0">
        {shown.map((session) => (
          <li key={sessionEntryKey(session)} data-session={sessionEntryKey(session)} className="flex max-w-full min-w-0">
            <SessionRow session={session} {...(onOpenChat === undefined ? {} : { onOpenChat })} />
          </li>
        ))}
      </ul>
      {more === null ? null : (
        <button
          type="button"
          onClick={onShowAll}
          className={`h-5.5 cursor-pointer rounded-sm border-0 bg-transparent p-0 text-left text-muted [font:inherit] hover:text-text ${FOCUS}`}
        >
          {more}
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

const ROW = 'grid h-9.5 max-w-full min-w-0 grid-cols-[26px_minmax(0,1fr)] items-center gap-x-2.5 rounded-md text-text'

function SessionRow({ session, onOpenChat }: { session: SessionListEntry; onOpenChat?: (chatId: string) => void }) {
  const { chatId, mark, title, runtime } = session
  const rejected = mark === 'rejected'
  const onOpen = chatId === null || onOpenChat === undefined ? undefined : () => onOpenChat(chatId)
  const label = useRuntimeLabel(runtime)
  const glyph = SESSION_MARK_GLYPH[mark]
  const cards = session.cardKeys.join(' ')
  const content = (
    <>
      <span aria-hidden="true" className={`relative inline-flex size-6.5 items-center justify-center rounded-full border border-line ${rejected ? 'text-dim' : 'bg-surface-2 text-muted'}`}>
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
        <span className={`truncate leading-[17px] ${rejected ? 'text-muted line-through decoration-dim' : 'font-medium'}`}>{title}</span>
        {rejected ? <span className="text-meta text-muted">{SESSION_MARK_TEXT[mark]}</span> : null}
        {runtime === undefined ? null : (
          <span className="flex min-w-0 items-center gap-1.25 text-meta text-muted">
            <ProviderMark driver={runtime.driver} size={12} />
            <span className="truncate">{label}</span>
          </span>
        )}
      </span>
    </>
  )
  // No Session came of it, so there is nothing to press.
  if (rejected) return <div data-session-cards={cards} className={ROW}>{content}</div>
  return (
    <button
      type="button"
      disabled={onOpen === undefined}
      onClick={onOpen}
      aria-label={`${title}, ${SESSION_MARK_TEXT[mark]}`}
      aria-description={label}
      data-session-cards={cards}
      className={`${ROW} cursor-pointer border-0 bg-transparent p-0 text-left [font:inherit] disabled:cursor-default ${FOCUS}`}
    >
      {content}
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
  const order = shown.map(sessionEntryKey).join('\0')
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
