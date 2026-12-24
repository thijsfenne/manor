import { useEffect, useMemo, type ReactNode } from 'react'
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react'
import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import type { SubagentState, SubagentSummary } from '@manor/contracts'
import type { SidebarSubagent, SubagentGroup } from '../state'
import { EFFORTS, PROVIDERS, modelLabel } from '../runtimes'
import { DISCLOSURE, DISCLOSURE_OUT, INSTANT } from '../motion'
import {
  expandSubagentRows,
  litSubagentId,
  rowsHidingActive,
  subagentLines,
  subagentSiblings,
  toggleSubagentRow,
  useCollapsedSubagentRows,
  visibleSubagentLines,
  type SubagentLine,
} from '../subagentCollapse'
import { Icon } from './Icon'
import { ProviderMark } from './ProviderMark'
import { Branches } from './ui/Branches'
import { SelectionMarker, SIDEBAR_ROW_MARKER } from './ui/SelectionMarker'

/**
 * Every level hangs the same way: a row starts 24px in, 12px past the line, and its
 * provider mark 5px further. The line of a child's own children therefore drops from the
 * middle of that child's mark. The first level starts 10px in, so its line drops from
 * just inside the Session's title. A lone row keeps its branch: it stands as far in as
 * several do, and without the line it would hang loose.
 */
const FIRST_LEVEL = 'ml-2.5'
const BRANCHES_LEFT = 'left-[5px]'
/** A row is 28px high under a 1px gap, which its own piece of the line has to cross. */
const ROW_CENTRE = 15

const STATE_WORD: Record<SubagentState, string> = {
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

/** What one child runs on, the way its row, its bar and the Agents list all say it. */
export const subagentRuntimeLine = (child: Pick<SubagentSummary, 'driver' | 'model' | 'effort'>): string =>
  `${modelLabel(child.driver, child.model)}, ${EFFORTS.find((option) => option.value === child.effort)?.label ?? child.effort}`

export const subagentStateWord = (state: SubagentState): string => STATE_WORD[state]

/** The provider's own name, for a helper that ran on it without Manor choosing a model. */
export const providerName = (driver: SubagentSummary['driver']): string =>
  PROVIDERS.find((option) => option.value === driver)?.label ?? driver

/**
 * The children one sidebar row has working, hanging from a branching line under
 * it, however many there are. One line each: provider mark and title, which shimmers while
 * it runs; model and effort live on the turn's card and in its view. A child leaves
 * once it and its own children are finished; the parent's Agents list keeps the full
 * record. A child's own children branch from that child, one step further in. A click
 * opens the parent with that child's conversation on the stage.
 *
 * The row it hangs off and any child with children of its own fold away with a
 * `SubagentDisclosure`; the child whose view is open lights instead of that row and
 * opens every fold above it.
 */
export function SubagentChildRows({ group, rowKey, activeId, marked = false, onOpen }: {
  group: SubagentGroup | undefined
  /** The key the row it hangs off folds under: that row's chat id. */
  rowKey: string
  /** The child whose view is open, which takes the sidebar's selected fill instead of the row above. */
  activeId?: string | undefined
  /** The lit child carries the list's travelling fill rather than a fill of its own. */
  marked?: boolean
  /** Opens the parent with this child's view, by its launch call id. */
  onOpen: (toolCallId: string) => void
}) {
  const collapsed = useCollapsedSubagentRows()
  const lines = useMemo(() => group === undefined ? [] : subagentLines(group), [group])
  // Opening a child unfolds what hides it once; folding it away again afterwards is the
  // user's call, and the light then rests on the fold that hides it.
  const hiding = rowsHidingActive(rowKey, lines, activeId).join('\0')
  useEffect(() => {
    if (hiding !== '') expandSubagentRows(hiding.split('\0'))
  }, [hiding])
  const litId = litSubagentId(rowKey, group, collapsed, activeId)
  const fold = useReducedMotion() ? FOLD_INSTANT : FOLD
  const shown = collapsed.has(rowKey) ? [] : visibleSubagentLines(lines, collapsed)
  const row = ({ child, descendants }: SubagentLine) => (
    <ChildBody
      child={child}
      active={child.id === litId}
      marked={marked}
      hidden={descendants}
      onOpen={() => onOpen(child.toolCallId)}
    />
  )
  return <Level lines={shown} className={`mb-1 ${FIRST_LEVEL}`} label="Subagents" fold={fold} row={row} />
}

/**
 * One level of rows, each with the level below it inside. A row draws its own piece of the
 * line, down to the next row on its level, so the line follows every fold in between.
 */
function Level({ lines, className = '', label, fold, row }: {
  lines: readonly SubagentLine[]
  className?: string
  label: string
  fold: typeof FOLD | typeof FOLD_INSTANT
  row: (line: SubagentLine) => ReactNode
}) {
  const siblings = subagentSiblings(lines)
  return (
    // Propagates the exit of what holds it, so a row leaving with its list also gives up the light.
    <AnimatePresence initial={false} propagate>
      {siblings.length === 0 ? null : (
        <motion.ul key="children" className={`m-0 flex list-none flex-col overflow-hidden p-0 ${className}`} aria-label={label} {...fold}>
          <AnimatePresence initial={false} propagate>
            {siblings.map(({ line, below }, index) => (
              <motion.li key={line.child.id} className="relative m-0 overflow-hidden pl-6" {...fold}>
                <Branches className={BRANCHES_LEFT} rows={[ROW_CENTRE]} onward={index < siblings.length - 1} />
                <div className="pt-px">{row(line)}</div>
                <Level lines={below} label={`Subagents of ${line.child.title}`} fold={fold} row={row} />
              </motion.li>
            ))}
          </AnimatePresence>
        </motion.ul>
      )}
    </AnimatePresence>
  )
}

/** A fold opening or shutting: height and opacity on the house disclosure curves. */
const FOLD = {
  initial: { height: 0, opacity: 0 },
  animate: { height: 'auto', opacity: 1, transition: DISCLOSURE },
  exit: { height: 0, opacity: 0, transition: DISCLOSURE_OUT },
} as const
const FOLD_INSTANT = { initial: false, animate: { height: 'auto', opacity: 1 }, exit: { height: 0, opacity: 0, transition: INSTANT } } as const

/**
 * The fold on a row with subagents under it: a chevron that points right while they
 * are hidden, with how many, and down while they show. It only toggles; the row
 * around it still opens.
 */
export function SubagentDisclosure({ rowKey, title, count }: { rowKey: string; title: string; count: number }) {
  const folded = useCollapsedSubagentRows().has(rowKey)
  const reduceMotion = useReducedMotion() ?? false
  return (
    <button
      type="button"
      className="pointer-events-auto flex h-5 flex-none cursor-pointer items-center gap-0.5 rounded-md border-0 bg-transparent px-1 text-dim [font:inherit] hover:bg-surface-2 hover:text-text focus-visible:outline-2 focus-visible:outline-primary"
      aria-expanded={!folded}
      aria-label={`${folded ? 'Expand' : 'Collapse'} ${title}`}
      onClick={(event) => {
        event.stopPropagation()
        toggleSubagentRow(rowKey)
      }}
    >
      {folded ? <span className="text-[12px] tabular-nums">{count}</span> : null}
      <motion.span
        className="grid place-items-center"
        initial={false}
        animate={{ rotate: folded ? 0 : 90 }}
        transition={reduceMotion ? INSTANT : DISCLOSURE}
      >
        <Icon icon={ArrowRight01Icon} size={12} />
      </motion.span>
    </button>
  )
}

/**
 * Mark and title. No face: a child is a model with an effort working for the persona on
 * the row above, not someone in the house. Only a running child's title shimmers; a
 * finished one that lingers a moment for its own child stands still, never with a dot,
 * because a dot here would read as unread.
 */
function ChildBody({ child, active, marked, hidden, onOpen }: {
  child: SidebarSubagent
  active: boolean
  marked: boolean
  /** How many rows hang below this one, which its fold would hide. */
  hidden: number
  onOpen: () => void
}) {
  const { model, effort } = child
  const running = child.state === 'running'
  // A row on its way out has left the list: it gives up the light and takes no clicks.
  const present = useIsPresent()
  const lit = active && present
  const runsOn = model === undefined || effort === undefined
    ? providerName(child.driver)
    : subagentRuntimeLine({ driver: child.driver, model, effort })
  return (
    <div
      className={`relative flex h-7 min-w-0 items-center rounded-lg pr-1.5 ${
        lit ? `text-text ${marked ? '' : 'bg-user-bg'}` : 'text-muted hover:bg-surface-2 hover:text-text'
      }`}
      {...(present ? {} : { inert: '' })}
    >
      {lit && marked ? <SelectionMarker layoutId={SIDEBAR_ROW_MARKER} className="rounded-lg" /> : null}
      <button
        type="button"
        className="relative flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent pr-1.5 pl-[5px] text-left text-inherit [font:inherit]"
        aria-label={`${child.title}, ${runsOn}, ${subagentStateWord(child.state)}. Open`}
        aria-current={lit ? 'page' : undefined}
        onClick={onOpen}
      >
        <ProviderMark driver={child.driver} size={14} />
        {/* The shimmer's copy of the title is cut where the title is, or the letters under
            the ellipsis would light up through it. */}
        <span
          className={`min-w-0 truncate text-[13px] text-inherit ${running ? 'shimmer-text motion-safe:before:overflow-hidden motion-safe:before:text-ellipsis' : ''}`}
          {...(running ? { 'data-text': child.title } : {})}
        >
          {child.title}
        </span>
      </button>
      {hidden === 0 ? null : <span className="relative"><SubagentDisclosure rowKey={child.id} title={child.title} count={hidden} /></span>}
    </div>
  )
}
