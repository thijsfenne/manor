import { useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowRight01Icon, CellsIcon, CircleCheckIcon, HourglassIcon } from '@hugeicons/core-free-icons'
import { isGroupFolded, keepGroupFolds, readGroupFolds, setGroupFolded, subscribeSessionOverviewUI, type SessionOverviewSection } from '@manor/client-runtime/session-overview-ui'
import type { WorkThread } from '@manor/contracts'
import { DISCLOSURE, INSTANT, ROW_FOLD, ROW_FOLD_INSTANT } from '../../motion'
import { projectIcon } from '../../projectAppearance'
import { relativeTime } from '../../relativeTime'
import { SESSION_ROW_TEXT, needsUser, threadCount, type SessionGroup as Group, type SessionOverviewRow } from '../../state'
import { useMinuteClock } from '../../useMinuteClock'
import { Icon } from '../Icon'
import { ProviderMark } from '../ProviderMark'
import { Branches } from '../ui/Branches'
import { ContextMenu } from '../ui/ContextMenu'
import { RowDisclosure } from '../ui/RowDisclosure'
import { inboxRowMenu } from './InboxView'

const FOLDS_KEY = 'manor:session-group-folds'

/** Chrome, like the pane folds in `chatCollapsed`: this browser's own, never the server's. */
const storedFolds = () => {
  try {
    return window.localStorage.getItem(FOLDS_KEY)
  } catch {
    return null
  }
}
keepGroupFolds(storedFolds(), (stored) => window.localStorage.setItem(FOLDS_KEY, stored))

/** A child row is 32px high under a 1px gap, which its own piece of the line has to cross. */
const ROW_CENTRE = 17

/** What the rows of a group do besides opening. */
export interface GroupActions {
  onOpen: (chatId: string) => void
  /** Shows the card in the thread for a row that has no Session yet. */
  onReveal: (rowKey: string) => void
  onSetSettled: (chatId: string, settled: boolean) => boolean
  onSetArchived: (chatId: string, archived: boolean) => boolean
  onAskDelete: (chat: { id: string; title: string }) => void
}

/**
 * Several Sessions under one head (2026-12-26): a work thread, or a Session that proposed the
 * others. The rows hang from the head on the line subagents hang from. A work thread's head
 * opens the thread and folds with the chevron its icon turns into; a Session's head is its own
 * normal row, drawn by the list through `sessionHead`, with the fold in it.
 */
export function SessionGroup({ group, section, searching, selectedId, actions, sessionHead, card }: {
  group: Group
  section: SessionOverviewSection
  /** A search shows every match, so no fold holds and none can be shut. */
  searching: boolean
  /** The Session open beside the list. */
  selectedId?: string | undefined
  actions: GroupActions
  sessionHead: (row: SessionOverviewRow, fold: ReactNode) => ReactNode
  /** Draws a row its list shows larger, such as a result to confirm in full screen; null leaves the normal row. */
  card?: (row: SessionOverviewRow) => ReactNode
}) {
  const folds = useSyncExternalStore(subscribeSessionOverviewUI, readGroupFolds, readGroupFolds)
  const motionProps = useReducedMotion() ? ROW_FOLD_INSTANT : ROW_FOLD
  const now = useMinuteClock()
  const { head, title, children } = group
  const folded = !searching && isGroupFolded(folds, group.key, section)
  const toggle = () => setGroupFolded(group.key, !folded)
  return (
    <>
      {head.kind === 'thread'
        ? <ThreadHead thread={head.thread} group={group} folded={folded} disabled={searching} onToggle={toggle} onOpen={() => actions.onOpen(head.chatId)} />
        : sessionHead(head.row, <RowDisclosure folded={folded} title={title} note={`${group.done} of ${group.total} done`} disabled={searching} onToggle={toggle} />)}
      {/* Takes back the list's gap, so a folded group stands as close to the next row as any other. */}
      <li className={`min-w-0 ${head.kind === 'thread' ? '-mt-0.5' : '-mt-1.5'}`}>
        <ul className="m-0 flex list-none flex-col p-0" aria-label={`Sessions in ${title}`}>
          <AnimatePresence initial={false}>
            {(folded ? [] : children).map((row, index, shown) => {
              const large = card?.(row) ?? null
              return (
                <motion.li key={row.key} className="relative m-0 min-w-0 overflow-hidden pl-8" {...motionProps}>
                  <Branches className="left-[13px]" rows={[ROW_CENTRE]} onward={index < shown.length - 1} />
                  {large === null ? (
                    <div className="pt-px">
                      <ChildRow row={row} now={now} selected={selectedId !== undefined && row.chat?.id === selectedId} actions={actions}
                        onOpen={() => row.chat !== null ? actions.onOpen(row.chat.id) : head.kind === 'thread' ? actions.onOpen(head.chatId) : actions.onReveal(row.key)} />
                    </div>
                  ) : <div className="py-1">{large}</div>}
                </motion.li>
              )
            })}
          </AnimatePresence>
        </ul>
      </li>
    </>
  )
}

/** Icon, title and count. A press opens the thread; the icon turns into the fold under the pointer. */
function ThreadHead({ thread, group, folded, disabled, onToggle, onOpen }: {
  thread: WorkThread
  group: Group
  folded: boolean
  disabled: boolean
  onToggle: () => void
  onOpen: () => void
}) {
  const reduce = useReducedMotion() ?? false
  const count = threadCount(group)
  const swap = disabled ? '' : 'group-hover/head:opacity-0 group-focus-within/head:opacity-0 [@media(hover:none)]:opacity-0'
  return (
    <li className="group/head relative m-0 flex h-9 min-w-0 items-center gap-2 rounded-lg px-3 text-muted hover:bg-surface-2 hover:text-text">
      <button
        type="button"
        className="absolute inset-0 cursor-pointer rounded-lg border-0 bg-transparent [font:inherit]"
        aria-label={`Open work thread ${thread.title}, ${group.done} of ${group.total} Sessions done`}
        onClick={onOpen}
      />
      <span className="relative grid size-4 flex-none place-items-center">
        <Icon icon={projectIcon(thread.icon)} size={16} className={`pointer-events-none motion-safe:transition-opacity motion-safe:duration-150 ${swap}`} />
        {disabled ? null : (
          <button
            type="button"
            className="absolute -inset-1.5 grid cursor-pointer place-items-center rounded-md border-0 bg-transparent text-inherit opacity-0 [font:inherit] group-hover/head:opacity-100 group-focus-within/head:opacity-100 focus-visible:outline-2 focus-visible:outline-primary [@media(hover:none)]:opacity-100 motion-safe:transition-opacity motion-safe:duration-150"
            aria-expanded={!folded}
            aria-label={`${folded ? 'Expand' : 'Collapse'} ${thread.title}`}
            onClick={onToggle}
          >
            <motion.span className="grid place-items-center" initial={false} animate={{ rotate: folded ? 0 : 90 }} transition={reduce ? INSTANT : DISCLOSURE}>
              <Icon icon={ArrowRight01Icon} size={14} />
            </motion.span>
          </button>
        )}
      </span>
      <Shimmer text={thread.title} on={folded && group.running} className="pointer-events-none flex-1 text-[14px]" />
      <span aria-hidden="true" className="pointer-events-none flex-none text-[12px] text-dim tabular-nums">{count}</span>
    </li>
  )
}

/** A title that shimmers while its Session works, cut where the title is cut. */
export function Shimmer({ text, on, className }: { text: string; on: boolean; className: string }) {
  return (
    <span
      className={`min-w-0 truncate ${className} ${on ? 'shimmer-text motion-safe:before:overflow-hidden motion-safe:before:text-ellipsis' : ''}`}
      {...(on ? { 'data-text': text } : {})}
    >
      {text}
    </span>
  )
}

/** One Session under a head: icon, title, where it stands, and who runs it in the same column as on a normal row. */
function ChildRow({ row, now, selected, actions, onOpen }: {
  row: SessionOverviewRow
  now: number
  selected: boolean
  actions: GroupActions
  onOpen: () => void
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const { chat, state } = row
  const asks = needsUser(row.status)
  const working = state === 'working'
  const quiet = state === 'done' || state === 'merged' || state === 'dropped' || state === 'waiting' || state === 'planned'
  const text = SESSION_ROW_TEXT[state]
  const since = chat === null ? null : relativeTime(working ? chat.createdAt : row.at, now)
  const standing = text !== undefined ? <span className={`text-[12px] ${asks ? 'font-medium text-warn' : 'text-dim'}`}>{text}</span>
    : state === 'done' ? <Icon icon={CircleCheckIcon} size={13} className="text-dim" />
      : state === 'waiting' ? <Icon icon={HourglassIcon} size={13} className="text-dim" />
        : since === null ? null : <span className="text-[12px] text-dim tabular-nums">{since}</span>
  const settled = state === 'done' || state === 'merged' || state === 'dropped'
  return (
    <div onContextMenu={chat === null ? undefined : (event: MouseEvent) => {
      event.preventDefault()
      setMenu({ x: event.clientX, y: event.clientY })
    }}>
      <button
        type="button"
        className={`flex h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border-0 pr-3 pl-1.5 text-left [font:inherit] ${
          selected ? 'bg-user-bg text-text' : `bg-transparent hover:bg-surface-2 hover:text-text ${asks ? 'text-text' : working ? 'text-muted' : 'text-dim'}`
        }`}
        aria-label={`${chat === null ? 'Show' : 'Open'} ${row.title}, ${text ?? STATE_WORD[state] ?? 'Done'}`}
        aria-current={selected ? 'page' : undefined}
        onClick={onOpen}
      >
        <span className="relative grid flex-none place-items-center">
          <Icon icon={CellsIcon} size={15} />
          {working ? <span className="absolute -right-0.5 -bottom-px size-[7px] rounded-full border-[1.5px] border-bg bg-busy" /> : null}
        </span>
        <Shimmer text={row.title} on={working} className="flex-1 text-[13px]" />
        <span className="flex flex-none items-center">{standing}</span>
        <span className={`grid w-4 flex-none place-items-center ${quiet ? 'opacity-60' : ''}`}>
          {row.driver === undefined ? null : <ProviderMark driver={row.driver} size={14} />}
        </span>
      </button>
      {menu === null || chat === null ? null : (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={inboxRowMenu(
            settled ? 'Unsettle' : 'Settle',
            () => actions.onSetSettled(chat.id, !settled),
            () => actions.onSetArchived(chat.id, true),
            () => actions.onAskDelete({ id: chat.id, title: chat.title }),
          )}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}

/** The states a row shows with a mark, read out in words. */
const STATE_WORD: Partial<Record<SessionOverviewRow['state'], string>> = { working: 'Working', waiting: 'Waiting', done: 'Done' }
