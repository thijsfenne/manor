import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { projectIcon, projectLettersField } from '../../projectAppearance'
import { QUIET_PAGE_SIZE, SESSION_OVERVIEW_EMPTY, isQuietSection, projectSessionsEmpty, readSessionOverviewUI, subscribeSessionOverviewUI, toggleSessionOverviewSection, updateSessionOverviewUI, type SessionOverviewSection } from '@manor/client-runtime/session-overview-ui'
import { createPortal } from 'react-dom'
import type { IconSvgElement } from '@hugeicons/react'
import { AlertCircleIcon, Archive02Icon, CellsIcon, CancelCircleIcon, CheckListIcon, CheckmarkCircle02Icon, CircleCheckIcon, HourglassIcon, Progress03Icon, SearchRemoveIcon, Undo02Icon } from '@hugeicons/core-free-icons'
import { DEFAULT_PROJECT_COLOR, DEFAULT_PROJECT_ICON, type BotConfig, type Project } from '@manor/contracts'
import { SESSION_ROW_TEXT, groupedOverview, isArchiveExpired, matchEntry, needsUser, ownRowText, sectionCount, threadCardKey, type GroupName, type SessionEntry, type SessionOverview, type SessionOverviewRow } from '../../state'
import { FOLD_TRAVEL, INSTANT } from '../../motion'
import { useMinuteClock } from '../../useMinuteClock'
import { DeleteChatConfirm } from '../Confirm'
import { Icon } from '../Icon'
import { ProviderMark } from '../ProviderMark'
import { EmptyState } from '../ui/EmptyState'
import { Fold, FoldChevron } from '../ui/Fold'
import { IconButton } from '../ui/IconButton'
import { Popover } from '../ui/Popover'
import { useDismiss } from '../ui/useDismiss'
import { usePopupPlacement } from '../ui/usePopupPlacement'
import { Standing } from './Standing'
import { LiveRow, QuietRow } from './InboxView'
import { SessionGroup, type GroupActions } from './SessionGroup'
import { ShowMoreRow } from './ShowMoreRow'

interface ProjectSessionsOverviewProps {
  threadId: string
  overview: SessionOverview
  /** Resolves a Multiple session's faces, the way the sidebar card does. */
  bots: BotConfig[]
  /** Opens the session beside the thread, or on the stage where no split fits. */
  onOpen: (chatId: string) => void
  /** Brings a proposal's card into view in the thread, where its Accept is. */
  onRevealProposal: (rowKey: string) => void
  /** How an open row reads to a screen reader: "on the right" in the split. */
  openLabel: (title: string) => string
  /** The same settle the sidebar and the session header use; true when it went out. */
  onSetSettled: (chatId: string, settled: boolean) => boolean
  /** The sidebar's archive and delete, which its rows and hover card offer too. */
  onSetArchived: (chatId: string, archived: boolean) => boolean
  onDeleteChat: (chatId: string) => void
  /** The thread's project, which the rows' hover card names. */
  project: Pick<Project, 'name' | 'icon' | 'color' | 'repoIconSrc' | 'letters'> | undefined
  /** The popover's tighter gutters; the pane keeps the transcript's. */
  compact?: boolean
  /**
   * Asks about a delete outside the overview. The popover sets it: a modal cannot sit
   * above the popover, so the popover closes and its door asks instead.
   */
  onAskDelete?: (chat: { id: string; title: string }) => void
  /** The project sidebar's search: only rows whose title holds it, every fold that has one opened. */
  query?: string
  /** The Session open beside the list in full screen, which keeps its row lit. */
  selectedId?: string
}

// Each fold leads with its state's mark: only the two live states carry colour, and a fold
// with no rows drops to dim like the quiet ones.
const GROUPS: { id: SessionOverviewSection; label: string; icon: IconSvgElement; tone: string }[] = [
  { id: 'waiting', label: 'Needs you', icon: AlertCircleIcon, tone: 'text-warn' },
  { id: 'working', label: 'Working', icon: Progress03Icon, tone: 'text-busy' },
  { id: 'background', label: 'Waiting', icon: HourglassIcon, tone: 'text-muted' },
  { id: 'settled', label: 'Settled', icon: CircleCheckIcon, tone: 'text-dim' },
  { id: 'archived', label: 'Archived', icon: Archive02Icon, tone: 'text-dim' },
]

/** A fold's mark carries its colour only with rows, and Working only while one of them runs. */
const lit = (id: SessionOverviewSection, entries: readonly SessionEntry[]) =>
  id === 'working' ? entries.some((entry) => entry.kind === 'group' ? entry.group.running : entry.row.status === 'working') : entries.length > 0

/** A quiet row and its gap, and what a fold adds around its rows: the room an opened Settled asks for. */
const QUIET_ROW_PX = 34
const FOLD_PX = 56

/**
 * A project thread's sessions (decided 2026-10-10, grouped 2026-10-11): the right pane
 * beside the thread, or the header toggle's popover where the window is too narrow to
 * split. Only folds with live work stand at the top. Needs you and Working without rows sit
 * closed at the foot with Settled, as the sidebar docks its quiet sections (2026-12-19), and
 * one rises from there when its first Session arrives. With nothing live, the empty state
 * fills the room above them. Settled holds only settled Sessions; one gone quiet without
 * a result stays under Working with the circle check (2026-11-28). Waiting and Archived show
 * only with rows: Waiting while a Session waits on background work it started (2026-11-18),
 * Archived at the very foot, because the sidebar's list leaves a thread's sessions out, so
 * this is where one archived by mistake comes back. A Track and a Session that proposed
 * others stand as a group with their Sessions under them (`groupedOverview`, 2026-12-26).
 */
export function ProjectSessionsOverview(props: ProjectSessionsOverviewProps) {
  // Another thread or a search is another list, not a move: a new key lands it without motion.
  return <Overview key={`${props.threadId}:${(props.query ?? '').trim() === '' ? 'folds' : 'search'}`} {...props} />
}

function Overview({ threadId, overview, bots, onOpen, onRevealProposal, openLabel, onSetSettled, onSetArchived, onDeleteChat, project, compact = false, onAskDelete, query = '', selectedId }: ProjectSessionsOverviewProps) {
  const read = () => readSessionOverviewUI(threadId)
  const { open, visibleSettled, visibleArchived } = useSyncExternalStore(subscribeSessionOverviewUI, read, read)
  const now = useMinuteClock()
  const still = useReducedMotion() ?? false
  const layoutGroup = useId()
  // The chat whose delete question is up, as in the sidebar.
  const [armed, setArmed] = useState<{ id: string; title: string } | null>(null)
  const askDelete = onAskDelete ?? setArmed
  // The pane's sides match its top, beside the thread and in full screen alike.
  const gutter = compact ? 'px-1.5' : 'px-2'
  // Past its restore window a row is as good as gone, and the hourly sweep deletes it.
  const archived = overview.archived.filter((row) => row.chat?.archivedAt != null && !isArchiveExpired(row.chat.archivedAt, now, overview.archiveKeepMs))
  const needle = query.trim().toLowerCase()
  const searching = needle !== ''
  const grouped = useMemo(() => groupedOverview(overview), [overview])
  const rowsOf = (id: SessionOverviewSection): SessionEntry[] => {
    const entries = id === 'archived' ? archived.map((row): SessionEntry => ({ kind: 'session', key: row.key, row })) : grouped[id]
    return searching ? entries.flatMap((entry) => matchEntry(entry, needle) ?? []) : entries
  }
  const filled = GROUPS.filter(({ id }) => rowsOf(id).length > 0)
  // A search lists every fold that holds a match, so nothing stays at the foot.
  const top = searching ? filled : filled.filter(({ id }) => !isQuietSection(id))
  const foot = searching ? [] : GROUPS.filter((group) => !top.includes(group) && (SESSION_OVERVIEW_EMPTY[group.id] !== undefined || rowsOf(group.id).length > 0))
  const started = overview.settled.length + overview.tracks.length + archived.length > 0
  const actions: GroupActions = { onOpen, onReveal: onRevealProposal, onSetSettled, onSetArchived, onAskDelete: askDelete }
  const sessionOf = (row: SessionOverviewRow, id: SessionOverviewSection, extra: { fold?: ReactNode; from?: GroupName | undefined; key?: string } = {}) => {
    const { key = row.key, from, fold } = extra
    return row.chat === null
      ? <ProposalRow key={key} row={row} now={now} {...(from === undefined ? {} : { from })} onReveal={from?.chatId === undefined ? onRevealProposal : () => onOpen(from.chatId!)} />
      : <SessionRow key={key} row={{ ...row, chat: row.chat }} group={id} selected={row.chat.id === selectedId} fold={fold} {...(from === undefined ? {} : { from })} {...{ bots, now, project, onOpen, onSetSettled, onSetArchived }} openLabel={openLabel(row.title)} onAskDelete={askDelete} />
  }

  const section = ({ id, label, icon, tone }: (typeof GROUPS)[number], docked: boolean) => {
    const rows = rowsOf(id)
    const emptyTitle = SESSION_OVERVIEW_EMPTY[id]
    const shown = searching ? rows : id === 'settled' ? rows.slice(0, visibleSettled) : id === 'archived' ? rows.slice(0, visibleArchived) : rows
    const unfolded = searching || open[id]
    // In the pane an opened quiet fold scrolls on its own, so the live ones stay in view.
    const scrolls = docked && !compact && unfolded && rows.length > 0
    return (
      <motion.section
        key={id}
        aria-label={label}
        layout="position"
        layoutId={`${layoutGroup}-${id}`}
        // Only a fold changing places moves; opening one or a row arriving does not.
        layoutDependency={top.map((group) => group.id).join()}
        transition={still || searching ? INSTANT : FOLD_TRAVEL}
        className={`flex flex-col ${docked ? `${compact ? '' : gutter} ${scrolls ? 'shrink-[999]' : 'shrink-0'} min-h-10 pb-2 motion-safe:transition-[min-height] motion-safe:duration-200 motion-safe:ease-arrive` : 'flex-none pb-2'}`}
        style={scrolls ? { minHeight: `min(40%, ${shown.length * QUIET_ROW_PX + FOLD_PX}px)` } : undefined}
      >
        {rows.length === 0 && emptyTitle !== undefined && id !== 'settled' ? (
          <EmptyFold label={label} icon={icon} title={emptyTitle} />
        ) : (
          <>
            <FoldHeader
              label={label}
              icon={icon}
              tone={lit(id, rows) ? tone : 'text-dim'}
              count={id === 'archived' ? rows.length : sectionCount(id, rows)}
              open={unfolded}
              // A search opens every fold for the moment; the saved folds wait until it is cleared.
              disabled={searching}
              onToggle={() => updateSessionOverviewUI(threadId, (current) => toggleSessionOverviewSection(current, id))}
            />
            {/* The fold's own clip gives way to a scroll, unlayered CSS and all. */}
            <Fold open={unfolded} className={scrolls ? 'min-h-0 [&>div]:overflow-y-auto!' : ''}>
              {rows.length === 0 ? (
                emptyTitle === undefined ? null : <EmptyState compact icon={icon} title={emptyTitle} />
              ) : (
                <ul className="m-0 flex list-none flex-col gap-0.5 p-0 pt-1.5">
                  {shown.map((entry) => entry.kind === 'session' ? sessionOf(entry.row, id, { from: entry.from, key: entry.key }) : (
                    <SessionGroup key={entry.key} group={entry.group} section={id} searching={searching} selectedId={selectedId} actions={actions}
                      sessionHead={(row, fold) => sessionOf(row, id, { fold, from: entry.from })} />
                  ))}
                  {searching || (id !== 'settled' && id !== 'archived') ? null : (
                    <ShowMoreRow
                      mode={id}
                      remaining={rows.length - shown.length}
                      onClick={() => updateSessionOverviewUI(threadId, (current) => id === 'settled'
                        ? { ...current, visibleSettled: current.visibleSettled + QUIET_PAGE_SIZE }
                        : { ...current, visibleArchived: current.visibleArchived + QUIET_PAGE_SIZE })}
                    />
                  )}
                </ul>
              )}
            </Fold>
          </>
        )}
      </motion.section>
    )
  }

  return (
    <div className={`flex min-h-0 min-w-0 flex-col ${compact ? `max-h-[min(520px,70vh)] overflow-y-auto py-1.5 ${gutter}` : 'h-full overflow-x-hidden overflow-y-auto pt-2'}`}>
      <motion.div layoutScroll className={compact ? 'flex flex-none flex-col' : `flex min-h-0 grow flex-col overflow-x-hidden overflow-y-auto ${gutter}`}>
        {top.length > 0 ? top.map((group) => section(group, false)) : searching ? (
          <EmptyState icon={SearchRemoveIcon} title="No Sessions match" />
        ) : (
          <EmptyState icon={CellsIcon} {...projectSessionsEmpty(started)} />
        )}
      </motion.div>
      {foot.map((group) => section(group, true))}
      {armed === null ? null : (
        <DeleteChatConfirm
          title={armed.title}
          onConfirm={() => {
            setArmed(null)
            onDeleteChat(armed.id)
          }}
          onCancel={() => setArmed(null)}
        />
      )}
    </div>
  )
}

/** A fold's header, filled at the top and at the foot alike. */
function FoldHeader({ label, icon, tone, count, open, disabled = false, onToggle }: {
  label: string
  icon: IconSvgElement
  tone: string
  count: number
  open: boolean
  disabled?: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      className="flex h-8 w-full flex-none cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-surface-2/50 px-2 text-left text-dim [font:inherit] hover:bg-surface-2 hover:text-text disabled:cursor-default"
      aria-expanded={open}
      disabled={disabled}
      onClick={onToggle}
    >
      <Icon icon={icon} size={14} className={`flex-none ${tone}`} />
      {/* Sized on the spans: `[font:inherit]` on the button outranks a text-size utility there. */}
      <span className="min-w-0 truncate text-[12px] font-medium">{label}</span>
      <span className="flex-1 text-[12px] text-dim tabular-nums">{count}</span>
      <FoldChevron open={open} />
    </button>
  )
}

/** A live fold without rows, closed at the foot. Its own state, so it starts closed each time it empties. */
function EmptyFold({ label, icon, title }: { label: string; icon: IconSvgElement; title: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <FoldHeader label={label} icon={icon} tone="text-dim" count={0} open={open} onToggle={() => setOpen(!open)} />
      <Fold open={open}><EmptyState compact icon={icon} title={title} /></Fold>
    </>
  )
}

const noHold = () => undefined

/**
 * One Session row: the sidebar's own rows, live ones with Archive and Settle, settled and
 * archived ones as a quiet line whose card opens to the left, away from the right pane's edge.
 * The group's header already says running or waiting, so the row keeps only unread and age,
 * and a Working row's age ("now", always) gives way to its tasks progress, with no unread dot.
 * A Waiting row's detail is what it waits on (`SessionOverviewRow.line`). The full-screen
 * sidebar's timeline draws the same rows.
 */
export function SessionRow({ row, group, fold, from, selected = false, bots, now, project, onOpen, onSetSettled, onSetArchived, openLabel, onAskDelete }: {
  row: SessionOverviewRow & { chat: NonNullable<SessionOverviewRow['chat']> }
  group: SessionOverviewSection
  /** Set on a head: the control that folds the Sessions under it. */
  fold?: ReactNode
  /** Set on a row that stands apart from its running group or its settled source: what it names. */
  from?: GroupName
  selected?: boolean
  bots: BotConfig[]
  now: number
  project: ProjectSessionsOverviewProps['project']
  onOpen: (chatId: string) => void
  onSetSettled: (chatId: string, settled: boolean) => boolean
  onSetArchived: (chatId: string, archived: boolean) => boolean
  openLabel: string
  onAskDelete: (chat: { id: string; title: string }) => void
}) {
  const { chat } = row
  const asks = from === undefined || !needsUser(row.status) ? undefined : ownRowText(row.state)
  const entry = {
    chat, selected, unread: row.unread, running: false, waiting: false,
    projectName: project?.name ?? '', projectIcon: project?.icon ?? DEFAULT_PROJECT_ICON,
    ...(project?.repoIconSrc === undefined ? {} : { projectIconSrc: project.repoIconSrc }), ...projectLettersField(project), projectColor: project?.color ?? DEFAULT_PROJECT_COLOR,
  }
  const shared = {
    entry, bots, selected, now, onArm: () => onAskDelete({ id: chat.id, title: chat.title }), onOpen,
    onSetSettled, onSetArchived, openLabel,
  }
  return group === 'archived' || group === 'settled'
    ? <QuietRow {...shared} fold={fold} cardSide="left" mode={group} onHoldPeek={noHold} />
    : <LiveRow {...shared} fold={fold} motionClass="" detail={from === undefined ? row.line : <GroupLine name={from} />}
        {...(asks === undefined ? {} : { asks })} {...(row.status === 'done' ? { done: true } : group === 'working' ? { plan: chat.planProgress ?? null } : {})} />
}

/** The group or the source a row belongs to, under its title. */
function GroupLine({ name }: { name: GroupName }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Icon icon={name.icon === undefined ? CellsIcon : projectIcon(name.icon)} size={14} className="flex-none" />
      <span className="min-w-0 truncate">{name.title}</span>
    </span>
  )
}

/**
 * A row without a Session: a proposal, or a Track's goal or planned Session. It leads
 * to the card in the thread. A Session its Track dropped keeps one quiet line.
 */
export function ProposalRow({ row, now, from, onReveal }: { row: SessionOverviewRow; now: number; from?: GroupName; onReveal: (rowKey: string) => void }) {
  const planned = row.state === 'planned' || row.state === 'waiting' || row.state === 'dropped'
  const asks = from !== undefined || row.state === 'failed' ? ownRowText(row.state) : undefined
  if (row.state === 'dropped') {
    return (
      <li className="m-0 flex h-8 min-w-0 items-center gap-2 rounded-lg px-3 text-dim" title={row.line}>
        <Icon icon={CancelCircleIcon} size={13} className="flex-none" />
        <span className="min-w-0 flex-1 truncate text-[14px]">{row.title}</span>
        <span className="flex-none text-[12px]">{SESSION_ROW_TEXT.dropped}</span>
      </li>
    )
  }
  return (
    <li className="relative m-0 min-w-0 rounded-lg text-muted hover:bg-surface-2 hover:text-text focus-within:bg-surface-2">
      <button
        type="button"
        className="absolute inset-0 z-0 w-full cursor-pointer rounded-lg border-0 bg-transparent [font:inherit] outline-none"
        aria-label={row.state === 'proposed' ? `Show proposal ${row.title}` : `Show ${row.title} in the thread`}
        onClick={() => onReveal(threadCardKey(row))}
      />
      <div className="pointer-events-none relative z-[1] flex min-w-0 flex-col gap-1 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-[14px] text-text">{row.title}</span>
          <span className="flex h-5 flex-none items-center">
            {asks !== undefined ? <span className="text-[12px] font-medium text-warn">{asks}</span>
              : planned ? null : <Standing waiting={false} unread={false} running={row.running} lastMessageAt={row.at} now={now} />}
          </span>
        </div>
        {from === undefined && row.line === '' ? null : (
          <span className="flex min-w-0 items-center gap-1.5 text-[13px] text-dim">
            <span className="min-w-0 flex-1 truncate">{from === undefined ? row.line : <GroupLine name={from} />}</span>
            {row.driver === undefined ? null : <ProviderMark driver={row.driver} size={16} />}
          </span>
        )}
      </div>
    </li>
  )
}

/**
 * Settle and its way back from one control, wearing the sidebar's two glyphs: the
 * check circle settles a live session, the undo arrow puts a settled one back in its
 * live group. The session header uses it; the overview rows wear the sidebar's own.
 */
export function SettleButton({ settled, size, onToggle }: {
  settled: boolean
  size?: number
  onToggle: () => void
}) {
  return (
    <IconButton
      icon={settled ? Undo02Icon : CheckmarkCircle02Icon}
      iconSize={16}
      {...(size === undefined ? {} : { size })}
      swapKey={settled ? 'settled' : 'live'}
      label={settled ? 'Unsettle' : 'Settle'}
      onClick={onToggle}
    />
  )
}

/** How long the pointer rests on the door before the overview peeks, and how long it may stray before it leaves. */
const PEEK_OPEN_MS = 200
const PEEK_CLOSE_MS = 160
const ROW_OVERLAY = '[data-hover-card], [role="menu"]'

/**
 * The project thread's Sessions door where no project sidebar fits (a narrow window, the
 * phone): it opens the overview as a popover, and a pick there opens the session on the
 * stage. Resting the pointer on the door peeks the popover (2026-10-12); a click pins
 * it open, and the pointer leaving the door, the popover and a row's hover card closes
 * an unpinned one.
 */
export function SessionsOverviewDoor({
  threadId,
  overview,
  bots,
  onOpen,
  onRevealProposal,
  onSetSettled,
  onSetArchived,
  onDeleteChat,
  project,
  size,
}: {
  threadId: string
  overview: SessionOverview
  bots: BotConfig[]
  onOpen: (chatId: string) => void
  onRevealProposal: (rowKey: string) => void
  onSetSettled: (chatId: string, settled: boolean) => boolean
  onSetArchived: (chatId: string, archived: boolean) => boolean
  onDeleteChat: (chatId: string) => void
  project: Pick<Project, 'name' | 'icon' | 'color' | 'repoIconSrc' | 'letters'> | undefined
  /** The phone header's 44px touch target. */
  size?: number
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState<{ id: string; title: string } | null>(null)
  // A peek follows the pointer; a pin (a click in popover mode) stays until dismissed.
  const [pinned, setPinned] = useState(false)
  const peekTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const close = useCallback((refocus = true) => {
    clearTimeout(peekTimer.current)
    setOpen(false)
    setPinned(false)
    if (refocus) trigger.current?.focus()
  }, [])
  const placement = usePopupPlacement({ open, triggerRef: trigger, maxHeight: 520, minHeight: 160, minWidth: 340, align: 'end' })
  // A row's hover card and right-click menu portal to the body, outside `popup`, but a press on
  // their actions is still a press inside the overview. One of them is up at a time.
  const rowOverlay = { get current() { return document.querySelector<HTMLElement>(ROW_OVERLAY) } }
  // Escape returns focus to the door only when it was inside the overview; a peek must not steal the composer's.
  const escape = () => close(popup.current?.contains(document.activeElement) === true || document.activeElement === trigger.current)
  useDismiss(open, () => close(false), { within: [trigger, popup, rowOverlay], onEscape: escape, layoutMoved: true })
  const lit = open

  // An unpinned peek leaves once the pointer is off the door, the popover and the card.
  useEffect(() => {
    if (!open || pinned) return
    let leave: ReturnType<typeof setTimeout> | undefined
    const onMove = (event: PointerEvent) => {
      const inside = [trigger.current, popup.current, document.querySelector(ROW_OVERLAY)]
        .some((node) => node?.contains(event.target as Node) === true)
      if (inside) {
        clearTimeout(leave)
        leave = undefined
      } else leave ??= setTimeout(() => close(false), PEEK_CLOSE_MS)
    }
    document.addEventListener('pointermove', onMove)
    return () => {
      clearTimeout(leave)
      document.removeEventListener('pointermove', onMove)
    }
  }, [open, pinned, close])

  return (
    <>
      {/* Named by its word, at the far right of the header (2026-10-11): bare at
          rest, lit like a panel door while hovered or while the sessions side is open. */}
      <button
        ref={trigger}
        type="button"
        className={`flex h-8 flex-none cursor-pointer items-center gap-1.5 rounded-button border-0 px-2.5 [font:inherit] hover:bg-icon-fill hover:text-text ${
          lit ? 'bg-icon-fill text-text' : 'bg-transparent text-muted'
        }`}
        {...(size === undefined ? {} : { style: { height: size } })}
        title={lit ? 'Hide overview' : 'Show overview'}
        aria-expanded={lit}
        aria-haspopup="dialog"
        onPointerEnter={(event) => {
          // Touch has no hover, so only a mouse peeks.
          if (event.pointerType !== 'mouse' || open) return
          clearTimeout(peekTimer.current)
          peekTimer.current = setTimeout(() => setOpen(true), PEEK_OPEN_MS)
        }}
        onPointerLeave={() => clearTimeout(peekTimer.current)}
        onClick={() => {
          clearTimeout(peekTimer.current)
          if (open && pinned) close(false)
          else {
            setOpen(true)
            setPinned(true)
          }
        }}
      >
        <Icon icon={CheckListIcon} size={16} className="flex-none" />
        {/* Sized on the span: `[font:inherit]` on the button outranks a text-size utility there. */}
        <span className="text-[13px] font-medium">Sessions</span>
      </button>
      {typeof document === 'undefined' ? null : createPortal(
        <Popover
          open={open && placement !== null}
          ref={popup}
          origin="top-right"
          role="dialog"
          aria-label="Sessions overview"
          className="fixed z-40 overflow-hidden rounded-xl border border-line surface-floating shadow-menu"
          style={placement ?? undefined}
        >
          <ProjectSessionsOverview
            threadId={threadId}
            overview={overview}
            bots={bots}
            compact
            openLabel={(title) => `Open ${title}`}
            onSetSettled={onSetSettled}
            onSetArchived={onSetArchived}
            onDeleteChat={onDeleteChat}
            project={project}
            onOpen={(chatId) => {
              close(false)
              onOpen(chatId)
            }}
            onRevealProposal={(rowKey) => {
              close(false)
              onRevealProposal(rowKey)
            }}
            onAskDelete={(chat) => {
              close()
              setAsking(chat)
            }}
          />
        </Popover>,
        document.body,
      )}
      {asking === null ? null : (
        <DeleteChatConfirm
          title={asking.title}
          onConfirm={() => {
            setAsking(null)
            onDeleteChat(asking.id)
          }}
          onCancel={() => setAsking(null)}
        />
      )}
    </>
  )
}

