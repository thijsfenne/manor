import { useRef, useState, type KeyboardEvent } from 'react'
import { Reorder, useDragControls } from 'motion/react'
import { Delete02Icon, DragDropVerticalIcon, PlusSignIcon } from '@hugeicons/core-free-icons'
import {
  CATALOG_DRIVERS,
  DEFAULT_REVIEWERS,
  MODELS,
  SUBAGENT_MAX_REVIEWERS,
  driverForModel,
  isListedModel,
  modelLabel,
  reviewerAvailability,
  reviewerEffort,
  type Effort,
  type Reviewer,
  type SubagentPolicy,
} from '@manor/contracts'
import { Icon } from '../Icon'
import { SideRuntimeMenu } from '../SideRuntimeMenu'
import { buttonClass } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { SettingsGroup } from './SettingsLayout'

const sameReviewers = (left: readonly Reviewer[], right: readonly Reviewer[]) =>
  left.length === right.length &&
  left.every((reviewer, index) => reviewer.model === right[index]?.model && reviewer.effort === right[index]?.effort)

/** A new row's model: the first one on and not in the order yet. A model that may spend paid credit is only ever picked by hand. */
const nextModel = (listed: readonly Reviewer[], off: readonly string[]): string | undefined =>
  CATALOG_DRIVERS
    .flatMap((driver) => MODELS[driver].map((option) => option.value))
    .find((model) => !isListedModel(model) && !off.includes(model) && !listed.some((reviewer) => reviewer.model === model))

/**
 * The reviewers in the order a lead tries them. Each row picks a provider, model and
 * effort with the house's runtime picker, so any catalog model can be
 * one. A drag on the grip saves on drop, and a focused row moves with Alt and an arrow
 * key. Rows are added and removed down to one. The last-resort fallback is fixed in the
 * agents' rule, so it is not a row here.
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
  // A row keeps its React key when its model changes, so the open picker stays open for the effort.
  const rowKeys = useRef(new Map<string, string>())
  const rowKey = (model: string) => rowKeys.current.get(model) ?? model

  const drop = () => {
    const next = dragOrderRef.current
    dragOrderRef.current = null
    setDragOrder(null)
    if (next !== null && !sameReviewers(next, policy.reviewers)) onChange(next)
  }
  const move = (event: KeyboardEvent, from: number) => {
    // Only the row itself; the picker handles its own keys.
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
  // A model is listed once: picking one another row has takes it over from that row.
  const pick = (index: number, model: string, effort: Effort) => {
    const before = policy.reviewers[index]?.model
    if (before !== undefined && before !== model) {
      rowKeys.current.set(model, rowKey(before))
      rowKeys.current.delete(before)
    }
    onChange(policy.reviewers.flatMap((reviewer, at) =>
      at === index ? [{ model, effort }] : reviewer.model === model ? [] : [reviewer]))
  }
  const remove = (index: number) => onChange(policy.reviewers.filter((_, at) => at !== index))
  const added = nextModel(policy.reviewers, off)

  return (
    <SettingsGroup
      title="Review"
      onRestore={() => onChange(DEFAULT_REVIEWERS.map((reviewer) => ({ ...reviewer })))}
      restoreDisabled={sameReviewers(policy.reviewers, DEFAULT_REVIEWERS)}
    >
      <div className="flex flex-col gap-2 py-3">
        <span className="text-label text-muted">
          The models a lead tries for a code review, in order, each at its own effort. A lead tries its own provider last.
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
              key={rowKey(reviewer.model)}
              reviewer={reviewer}
              index={index}
              policy={policy}
              off={off}
              onDrop={drop}
              onMove={move}
              onPick={pick}
              onRemove={reviewers.length > 1 ? remove : undefined}
            />
          ))}
        </Reorder.Group>
        {added === undefined || policy.reviewers.length >= SUBAGENT_MAX_REVIEWERS ? null : (
          <button
            type="button"
            className={`${buttonClass('secondary', 'small')} flex items-center gap-1.5 self-start`}
            onClick={() => onChange([...policy.reviewers, { model: added, effort: reviewerEffort(added) }])}
          >
            <Icon icon={PlusSignIcon} size={13} />
            Add a reviewer
          </button>
        )}
      </div>
    </SettingsGroup>
  )
}

function ReviewerRow({ reviewer, index, policy, off, onDrop, onMove, onPick, onRemove }: {
  reviewer: Reviewer
  index: number
  policy: SubagentPolicy
  off: readonly string[]
  onDrop: () => void
  onMove: (event: KeyboardEvent, from: number) => void
  onPick: (index: number, model: string, effort: Effort) => void
  /** Absent on the last reviewer, which stays. */
  onRemove: ((index: number) => void) | undefined
}) {
  // Only the grip starts a drag, so a press on the picker opens it instead.
  const controls = useDragControls()
  const state = reviewerAvailability(policy, reviewer, off)
  const label = modelLabel(driverForModel(reviewer.model) ?? 'claude', reviewer.model)
  return (
    <Reorder.Item
      as="li"
      value={reviewer}
      dragListener={false}
      dragControls={controls}
      onDragEnd={onDrop}
      tabIndex={0}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      aria-label={`${index + 1}. ${label} at ${reviewer.effort}, ${state.available ? 'available' : `unavailable: ${state.reason}`}`}
      onKeyDown={(event) => onMove(event, index)}
      className={`flex items-center gap-3 rounded-lg border border-line ${state.available ? 'bg-surface' : 'bg-transparent'} py-1.5 pr-1.5 pl-3 outline-none select-none focus-visible:outline-2 focus-visible:outline-primary`}
    >
      <span
        onPointerDown={(event) => controls.start(event)}
        className="flex flex-none cursor-grab touch-none items-center gap-3 self-stretch active:cursor-grabbing"
      >
        <Icon icon={DragDropVerticalIcon} size={14} className="flex-none text-dim" />
        <span className="w-4 flex-none text-label text-dim tabular-nums">{index + 1}</span>
      </span>
      <span className={`flex-none ${state.available ? '' : 'opacity-60'}`}>
        <SideRuntimeMenu
          model={reviewer.model}
          effort={reviewer.effort}
          defaults={DEFAULT_REVIEWERS[index] ?? DEFAULT_REVIEWERS[0]}
          disabled={false}
          allowedDrivers={CATALOG_DRIVERS}
          // The block ends the page, so there is always room above it.
          drop="up"
          title={`Provider, model and reasoning for reviewer ${index + 1}`}
          onChange={(model, effort) => onPick(index, model, effort)}
        />
      </span>
      <span className="min-w-0 flex-1 truncate text-label text-dim">{state.available ? null : state.reason}</span>
      <IconButton
        icon={Delete02Icon}
        label={onRemove === undefined ? 'Keep at least one reviewer' : `Remove ${label}`}
        disabled={onRemove === undefined}
        onClick={() => onRemove?.(index)}
      />
    </Reorder.Item>
  )
}
