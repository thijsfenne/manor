import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'motion/react'
import { ArrowExpand01Icon, ArrowShrink01Icon, Cancel01Icon, CellsIcon, RefreshIcon, Search01Icon, SearchRemoveIcon, LayoutAlignRightIcon } from '@hugeicons/core-free-icons'
import { useSidebarTab, type ProjectSidebarTab } from '../../chatCollapsed'
import { groupedOverview, matchEntry, needsUser, sectionCount, type GroupName, type SessionEntry, type SessionOverview, type SessionOverviewRow, type WorkHandoffRow } from '../../state'
import { DISCLOSURE } from '../../motion'
import { useMinuteClock } from '../../useMinuteClock'
import { DeleteChatConfirm } from '../Confirm'
import { useTopBarSlot } from '../TopBar'
import { ResultRow, type SessionReadiness } from '../WorkDecisionDock'
import type { WorkResultActions } from '../WorkResultBody'
import { Button } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'
import { IconButton } from '../ui/IconButton'
import { SegmentedControl } from '../ui/SegmentedControl'
import { ProjectSessionsOverview, ProposalRow, SessionRow } from './ProjectSessionsOverview'
import { SessionGroup, type GroupActions } from './SessionGroup'

type OverviewProps = Parameters<typeof ProjectSessionsOverview>[0]

const TABS: { id: ProjectSidebarTab; label: string }[] = [
  { id: 'sessions', label: 'Sessions' },
  { id: 'files', label: 'Library' },
  { id: 'context', label: 'Context' },
]

/**
 * The project sidebar's door, at the far right of whichever header stands there: the
 * thread's while the sidebar is closed, the sidebar's own while it is open, the Session's
 * beside the thread. Closed, it counts the Sessions waiting on the user.
 */
export function ProjectSidebarToggle({ open, waiting, onToggle }: { open: boolean; waiting: number; onToggle: () => void }) {
  const count = open || waiting === 0 ? null : waiting > 9 ? '9+' : String(waiting)
  return (
    <span className="relative flex flex-none">
      <IconButton
        icon={LayoutAlignRightIcon}
        iconSize={17}
        selected={open}
        label={open ? 'Hide project sidebar' : count === null ? 'Show project sidebar' : `Show project sidebar, ${waiting} waiting on you`}
        aria-expanded={open}
        onClick={onToggle}
      />
      {count === null ? null : (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 right-0 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-warn-fill px-[3px] text-meta leading-none font-medium text-bg tabular-nums"
        >
          {count}
        </span>
      )}
    </span>
  )
}

const openSearches = new Map<string, string | null>()
// Threads whose sidebar the toggle just opened: only that mount slides in. Coming back
// from full screen or from a Session beside the thread stands there at once.
const opening = new Set<string>()
/** Called by the closed toggle just before it opens the sidebar of `threadId`. */
export function markSidebarOpening(threadId: string) {
  opening.add(threadId)
}

export interface ProjectSidebarProps {
  threadId: string
  /** Laid over the project thread, or beside it. */
  full: boolean
  onFull: (full: boolean) => void
  /** Full screen with a Session open on the right: the sidebar is the narrow list on the left. */
  detail: boolean
  onClose: () => void
  overview: SessionOverview
  overviewProps: Omit<OverviewProps, 'threadId' | 'overview' | 'query' | 'compact' | 'onAskDelete'>
  /** A waiting result's own Confirm row, built from its handoff the way a Session's dock builds it. */
  readyRowOf: (row: SessionOverviewRow) => WorkHandoffRow | undefined
  resultActions: WorkResultActions
  readiness: SessionReadiness
  /** Library is told whether it is full screen and what to search, Context when to reload. */
  files: (options: { grid: boolean; query: string }) => ReactNode
  context: (refresh: number) => ReactNode
}

/**
 * A project thread's sidebar (2026-11-30): Sessions, Library and Context behind one door,
 * the tabs in its header. All three go full screen over the thread; Sessions and Library
 * search, Context refreshes. A Session beside the thread enters full screen from its own
 * header. Its open state and last tab are kept per thread (`chatCollapsed`), full screen is not.
 */
export function ProjectSidebar({ threadId, full, onFull, detail, onClose, overview, overviewProps, readyRowOf, resultActions, readiness, files, context }: ProjectSidebarProps) {
  const [tab, setTab] = useSidebarTab(threadId)
  const searchLabel = tab === 'sessions' ? 'Search Sessions' : 'Search library'
  // The pane remounts as it moves between beside, full screen and the list beside a
  // Session, so a search outlives those moves here, for the app session only.
  const [query, setQueryState] = useState(() => openSearches.get(threadId) ?? null)
  const setQuery = (next: string | null) => {
    openSearches.set(threadId, next)
    setQueryState(next)
  }
  const [refresh, setRefresh] = useState(0)
  // Only the Search button puts the caret in the field; a search restored on remount leaves focus alone.
  const [focusSearch, setFocusSearch] = useState(false)
  const pick = (next: ProjectSidebarTab) => {
    setTab(next)
    setQuery(null)
  }
  // The narrow list beside a Session has no room for Search; its full screen exit sits in the Session's header.
  const searching = query !== null && tab !== 'context' && !detail
  const needle = searching ? query : ''
  const wide = full && !detail
  const panelId = useId()
  const [slide] = useState(() => opening.has(threadId) && !full)
  useEffect(() => { opening.delete(threadId) }, [threadId])

  const header = (
    <>
      {/* A crumb, so the bar draws its line after the window's controls when the sidebar stands
          left. The pull lines the pill's edge up with the folds below where the bar has room. */}
      <div data-top-bar-crumb="" className="order-1 ml-[calc(-1*var(--top-bar-pull,0px))] flex min-w-0 flex-1 items-center">
        <SegmentedControl
          label="Project sidebar"
          value={tab}
          onChange={pick}
          options={TABS.map((entry) => ({ value: entry.id, label: entry.label, tabId: `${panelId}-${entry.id}`, panelId }))}
        />
      </div>
      {detail ? null : (
      <div className="order-3 flex flex-none items-center gap-0.5">
        {tab === 'context' ? (
          <IconButton icon={RefreshIcon} label="Refresh context" onClick={() => setRefresh((value) => value + 1)} />
        ) : (
          <IconButton icon={Search01Icon} label={searchLabel} selected={searching} onClick={() => {
            setFocusSearch(!searching)
            setQuery(searching ? null : '')
          }} />
        )}
        <IconButton icon={full ? ArrowShrink01Icon : ArrowExpand01Icon} label={full ? 'Exit full screen' : 'Full screen'} onClick={() => onFull(!full)} />
        <span aria-hidden="true" className="mx-1.5 h-4 w-px flex-none bg-line" />
        <ProjectSidebarToggle open waiting={0} onToggle={onClose} />
      </div>
      )}
    </>
  )

  return (
    <motion.div
      className="relative flex h-full min-h-0 min-w-0 flex-col bg-bg"
      // Opening slides the pane in from the edge; closing and full screen are instant.
      initial={slide ? { opacity: 0, x: 16 } : false}
      animate={{ opacity: 1, x: 0 }}
      transition={DISCLOSURE}
    >
      <SidebarHeader>{header}</SidebarHeader>
      {searching ? (
        <div className={`flex-none px-3 pt-2 ${wide ? 'mx-auto w-full max-w-[720px]' : ''}`}>
          <label className="flex h-8 items-center gap-2 rounded-lg border border-line bg-surface-2 px-2.5 text-muted focus-within:border-muted">
            <input
              autoFocus={focusSearch}
              value={query}
              placeholder={searchLabel}
              aria-label={searchLabel}
              className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-text outline-none placeholder:text-dim"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return
                // The search goes first; full screen and the detail wait for the next Escape.
                event.preventDefault()
                setQuery(null)
              }}
            />
            {query === '' ? null : <IconButton icon={Cancel01Icon} size={22} iconSize={13} label="Clear search" onClick={() => setQuery('')} />}
          </label>
        </div>
      ) : null}
      <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${tab}`} className="min-h-0 min-w-0 flex-1">
        {tab === 'sessions' ? (
          wide
            ? <SessionsTimeline overview={overview} query={needle} props={overviewProps} readyRowOf={readyRowOf} resultActions={resultActions} readiness={readiness} />
            : <ProjectSessionsOverview threadId={threadId} overview={overview} query={needle} {...overviewProps} />
        ) : tab === 'files' ? (
          <div className={`flex h-full min-h-0 flex-col ${wide ? 'mx-auto w-full max-w-[960px]' : ''}`}>{files({ grid: wide, query: needle })}</div>
        ) : (
          <div className={`h-full min-h-0 ${wide ? 'mx-auto w-full max-w-[720px]' : ''}`}>{context(refresh)}</div>
        )}
      </div>
    </motion.div>
  )
}

/** The sidebar's header row: in the top bar group above it on the desktop, in place elsewhere. */
function SidebarHeader({ children }: { children: ReactNode }) {
  const slot = useTopBarSlot()
  if (slot === null) return <div className="flex h-11 flex-none items-center gap-2 border-b border-line px-3">{children}</div>
  return slot.element === null ? null : createPortal(children, slot.element)
}

const DAY_MS = 24 * 60 * 60 * 1000

/** A settled Session's day in the timeline: Today, Yesterday, a weekday this week, else a date. */
export function timelineDay(at: number, now: number): string {
  const day = new Date(at)
  const today = new Date(now)
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((start(today) - start(day)) / DAY_MS)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return day.toLocaleDateString('en-GB', { weekday: 'long' })
  return day.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(day.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) })
}

const KIND: Partial<Record<SessionOverviewRow['status'], string>> = {
  waiting: 'Asks a question',
  ready: 'Result to confirm',
  blocked: 'Commit blocked',
}

/**
 * Sessions in full screen: what waits on the user first, each with its action inline (a
 * result's own Confirm, Open for a question), then what works, then one timeline per day
 * of settled Sessions. A proposal keeps the overview's own row, which shows its card in the thread.
 * Groups stand here as in the narrow list, with the rows that need the user as those cards.
 */
function SessionsTimeline({ overview, query, props, readyRowOf, resultActions, readiness }: {
  overview: SessionOverview
  query: string
  props: ProjectSidebarProps['overviewProps']
  readyRowOf: ProjectSidebarProps['readyRowOf']
  resultActions: WorkResultActions
  readiness: SessionReadiness
}) {
  const now = useMinuteClock()
  const [armed, setArmed] = useState<{ id: string; title: string } | null>(null)
  const needle = query.trim().toLowerCase()
  const grouped = useMemo(() => groupedOverview(overview), [overview])
  const matches = (entries: readonly SessionEntry[]) => needle === '' ? entries : entries.flatMap((entry) => matchEntry(entry, needle) ?? [])
  const waiting = matches(grouped.waiting)
  const working = matches([...grouped.working, ...grouped.background])
  const days = new Map<string, SessionEntry[]>()
  for (const entry of matches(grouped.settled)) {
    const label = timelineDay(entry.kind === 'group' ? entry.group.at : entry.row.at, now)
    days.set(label, [...days.get(label) ?? [], entry])
  }
  const actions: GroupActions = {
    onOpen: props.onOpen, onReveal: props.onRevealProposal, onSetSettled: props.onSetSettled, onSetArchived: props.onSetArchived, onAskDelete: setArmed,
  }
  const row = (entry: SessionOverviewRow, group: 'waiting' | 'working' | 'background' | 'settled', { from, fold }: { from?: GroupName | undefined; fold?: ReactNode } = {}) => entry.chat === null
    ? <ProposalRow key={entry.key} row={entry} now={now} {...(from === undefined ? {} : { from })} onReveal={from?.chatId === undefined ? props.onRevealProposal : () => props.onOpen(from.chatId!)} />
    : (
    <SessionRow
      key={entry.key}
      row={{ ...entry, chat: entry.chat }}
      fold={fold}
      {...(from === undefined ? {} : { from })}
      group={group}
      bots={props.bots}
      now={now}
      project={props.project}
      onOpen={props.onOpen}
      onSetSettled={props.onSetSettled}
      onSetArchived={props.onSetArchived}
      openLabel={`Open ${entry.title}`}
      onAskDelete={setArmed}
    />
  )
  // What the user owes a step, with that step in it.
  const card = (entry: SessionOverviewRow, from?: string): ReactNode => {
    const chat = entry.chat
    if (chat === null || !needsUser(entry.status)) return null
    const ready = entry.status === 'ready' ? readyRowOf(entry) : undefined
    return (
      <div className="rounded-xl border border-line bg-surface-2 shadow-[inset_2px_0_0_var(--color-warn-fill)]">
        {ready?.report !== undefined ? (
          <div className="p-1">
            <ResultRow row={ready} result={ready.report} actions={resultActions} readiness={readiness} onReveal={() => props.onOpen(chat.id)} />
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-3 py-2.5 pr-2.5 pl-3.5">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-[12px] font-medium text-warn">{KIND[entry.status] ?? 'Needs you'}</span>
              <span className="min-w-0 truncate text-[14px] text-text">{entry.title}</span>
              {from === undefined && entry.line === '' ? null : <span className="min-w-0 truncate text-[13px] text-dim">{from ?? entry.line}</span>}
            </div>
            <Button size="compact" variant="primary" aria-label={`Open ${entry.title}`} onClick={() => props.onOpen(chat.id)}>Open</Button>
          </div>
        )}
      </div>
    )
  }
  const place = (entry: SessionEntry, section: 'waiting' | 'working' | 'settled') => {
    const sectionFor = (one: SessionOverviewRow) => section === 'working' && one.status === 'background' ? 'background' : section
    if (entry.kind === 'group') {
      return (
        <SessionGroup key={entry.key} group={entry.group} section={section} searching={needle !== ''} actions={actions}
          sessionHead={(one, fold) => row(one, sectionFor(one), { fold, from: entry.from })} {...(section === 'waiting' ? { card } : {})} />
      )
    }
    const { from } = entry
    const large = section === 'waiting' ? card(entry.row, from?.title) : null
    if (large !== null) return <li key={entry.key} className="m-0 min-w-0">{large}</li>
    return row(entry.row, sectionFor(entry.row), { from })
  }
  const empty = waiting.length + working.length + days.size === 0

  return (
    <div className="h-full min-h-0 overflow-y-auto px-4 pt-3 pb-8">
      {!empty ? null : needle === '' ? (
        <EmptyState icon={CellsIcon} title="No Sessions yet" description="A proposal you accept in the thread starts one." />
      ) : (
        <EmptyState icon={SearchRemoveIcon} title="No Sessions match" />
      )}
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-5">

        {waiting.length === 0 ? null : (
          <TimelineGroup label="Waiting on you" count={sectionCount('waiting', waiting)}>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {waiting.map((entry) => place(entry, 'waiting'))}
            </ul>
          </TimelineGroup>
        )}
        {working.length === 0 ? null : (
          <TimelineGroup label="Working" count={working.length}>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              {working.map((entry) => place(entry, 'working'))}
            </ul>
          </TimelineGroup>
        )}
        {[...days].map(([label, rows]) => (
          <TimelineGroup key={label} label={label}>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">{rows.map((entry) => place(entry, 'settled'))}</ul>
          </TimelineGroup>
        ))}
      </div>
      {armed === null ? null : (
        <DeleteChatConfirm
          title={armed.title}
          onConfirm={() => {
            setArmed(null)
            props.onDeleteChat(armed.id)
          }}
          onCancel={() => setArmed(null)}
        />
      )}
    </div>
  )
}

function TimelineGroup({ label, count, children }: { label: string; count?: number; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-1.5">
      <h3 className="m-0 flex items-center gap-1.5 px-1 text-[12px] font-medium text-dim">
        <span>{label}</span>
        {count === undefined ? null : <span className="tabular-nums">{count}</span>}
      </h3>
      {children}
    </section>
  )
}
