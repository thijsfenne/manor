import { useRef, useState, type KeyboardEvent } from 'react'
import { Reorder, useDragControls } from 'motion/react'
import { DragDropVerticalIcon } from '@hugeicons/core-free-icons'
import {
  DEFAULT_REVIEWERS,
  EFFORTS,
  reviewerAvailability,
  reviewerFamilyEfforts,
  type DriverName,
  type Effort,
  type Reviewer,
  type ReviewerFamily,
  type SubagentPolicy,
} from '@manor/contracts'
import { Icon } from '../Icon'
import { ProviderMark } from '../ProviderMark'
import { Select } from '../ui/Select'
import { SettingsGroup } from './SettingsLayout'

/** The provider mark and the name the model pickers use; the agents' rule has its own wording. */
const FAMILY_ROWS: Record<ReviewerFamily, { driver: DriverName; label: string }> = {
  sol: { driver: 'codex', label: 'GPT Sol' },
  grok: { driver: 'grok', label: 'Grok' },
  'cursor-grok': { driver: 'cursor', label: 'Cursor Grok' },
}

const sameReviewers = (left: readonly Reviewer[], right: readonly Reviewer[]) =>
  left.length === right.length &&
  left.every((reviewer, index) => reviewer.family === right[index]?.family && reviewer.effort === right[index]?.effort)

/**
 * The reviewer families in the order a lead tries them, each with the effort it runs
 * at. A drag on the grip saves on drop, and a focused row moves with Alt and an arrow
 * key. The fallback and the banned reviewers are fixed in the agents' rule, so they
 * are not rows here.
 */
export function ReviewOrderGroup({ policy, off, onChange }: {
  policy: SubagentPolicy
  /** Models turned off in Settings, Models. */
  off: readonly string[]
  onChange: (reviewers: Reviewer[]) => void
}) {
  // The order while a drag runs; null shows the saved one.
  const [dragOrder, setDragOrder] = useState<Reviewer[] | null>(null)
  const dragOrderRef = useRef<Reviewer[] | null>(null)
  const reviewers = dragOrder ?? policy.reviewers

  const drop = () => {
    const next = dragOrderRef.current
    dragOrderRef.current = null
    setDragOrder(null)
    if (next !== null && !sameReviewers(next, policy.reviewers)) onChange(next)
  }
  const move = (event: KeyboardEvent, from: number) => {
    // Only the row itself; the effort picker handles its own arrow keys.
    if (event.target !== event.currentTarget) return
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    event.preventDefault()
    const to = from + (event.key === 'ArrowUp' ? -1 : 1)
    if (to < 0 || to >= reviewers.length) return
    const next = [...reviewers]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved!)
    onChange(next)
  }
  const setEffort = (family: ReviewerFamily, effort: Effort) =>
    onChange(policy.reviewers.map((reviewer) => (reviewer.family === family ? { family, effort } : reviewer)))

  return (
    <SettingsGroup
      title="Review"
      onRestore={() => onChange(DEFAULT_REVIEWERS.map((reviewer) => ({ ...reviewer })))}
      restoreDisabled={sameReviewers(policy.reviewers, DEFAULT_REVIEWERS)}
    >
      <div className="flex flex-col gap-2 py-3">
        <span className="text-label text-muted">
          The order a lead tries reviewers in, and the effort each runs at. A GPT lead tries Sol last.
        </span>
        <Reorder.Group
          as="ol"
          axis="y"
          values={reviewers}
          onReorder={(next: Reviewer[]) => { dragOrderRef.current = next; setDragOrder(next) }}
          className="m-0 flex list-none flex-col gap-1 p-0"
          aria-label="Reviewer order"
        >
          {reviewers.map((reviewer, index) => (
            <ReviewerRow
              key={reviewer.family}
              reviewer={reviewer}
              index={index}
              policy={policy}
              off={off}
              onDrop={drop}
              onMove={move}
              onEffort={setEffort}
            />
          ))}
        </Reorder.Group>
      </div>
    </SettingsGroup>
  )
}

function ReviewerRow({ reviewer, index, policy, off, onDrop, onMove, onEffort }: {
  reviewer: Reviewer
  index: number
  policy: SubagentPolicy
  off: readonly string[]
  onDrop: () => void
  onMove: (event: KeyboardEvent, from: number) => void
  onEffort: (family: ReviewerFamily, effort: Effort) => void
}) {
  // Only the grip starts a drag, so a press on the effort picker opens it instead.
  const controls = useDragControls()
  const { family, effort } = reviewer
  const row = FAMILY_ROWS[family]
  const state = reviewerAvailability(policy, reviewer, off)
  const efforts = reviewerFamilyEfforts(family)
  const effortLabel = EFFORTS.find((option) => option.value === effort)?.label ?? effort
  return (
    <Reorder.Item
      as="li"
      value={reviewer}
      dragListener={false}
      dragControls={controls}
      onDragEnd={onDrop}
      tabIndex={0}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      aria-label={`${index + 1}. ${row.label} at ${effortLabel}, ${state.available ? 'available' : `unavailable: ${state.reason}`}`}
      onKeyDown={(event) => onMove(event, index)}
      className={`flex items-center gap-3 rounded-lg border border-line ${state.available ? 'bg-surface' : 'bg-transparent'} py-1.5 pr-1.5 pl-3 outline-none select-none focus-visible:outline-2 focus-visible:outline-primary`}
    >
      <span
        onPointerDown={(event) => controls.start(event)}
        className="flex flex-none cursor-grab touch-none items-center gap-3 self-stretch active:cursor-grabbing"
      >
        <Icon icon={DragDropVerticalIcon} size={14} className="flex-none text-dim" />
        <span className="w-4 flex-none text-label text-dim tabular-nums">{index + 1}</span>
        <span className={`inline-flex flex-none ${state.available ? '' : 'opacity-50'}`}>
          <ProviderMark driver={row.driver} size={14} />
        </span>
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={`text-[14px] font-medium ${state.available ? 'text-text' : 'text-dim'}`}>{row.label}</span>
        {state.available ? null : <span className="truncate text-label text-dim">{state.reason}</span>}
      </span>
      <div className="w-[112px] flex-none">
        <Select
          label={`${row.label} effort`}
          value={effort}
          options={EFFORTS.filter((option) => efforts.includes(option.value))}
          onChange={(next: Effort) => onEffort(family, next)}
        />
      </div>
    </Reorder.Item>
  )
}
