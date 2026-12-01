import { CircleIcon, Cursor01Icon, FrameIcon, Hold04Icon, RedoIcon, SquareIcon, TextIcon, UndoIcon } from '@hugeicons/core-free-icons'
import { motion, useReducedMotion } from 'motion/react'
import { Fragment } from 'react'
import { Icon } from '../../components/Icon'
import { INSTANT, SEGMENTED_SLIDE } from '../../motion'
import type { Tool } from './editorModel'

/** The tools the bar offers in its groups, with the key that picks each; `shortcuts.ts` reads the same keys. */
const BAR_GROUPS = [
  [
    { tool: 'select', label: 'Select', key: 'V', icon: Cursor01Icon },
    { tool: 'hand', label: 'Hand', key: 'H', icon: Hold04Icon },
  ],
  [
    { tool: 'frame', label: 'Frame', key: 'A', icon: FrameIcon },
    { tool: 'rectangle', label: 'Rectangle', key: 'R', icon: SquareIcon },
    { tool: 'ellipse', label: 'Ellipse', key: 'O', icon: CircleIcon },
    { tool: 'text', label: 'Text', key: 'T', icon: TextIcon },
  ],
] as const satisfies readonly (readonly { tool: Tool; label: string; key: string; icon: unknown }[])[]

const button = 'relative grid size-8 cursor-pointer place-items-center rounded-lg border-0 bg-transparent p-0 disabled:cursor-default disabled:opacity-40'

/**
 * The floating bar at the foot of the stage: what a press on the canvas does, and the
 * editor's Undo and Redo. The picked tool sits on one fill that travels between the
 * buttons; while Space lends the hand, the Hand reads as picked. `layoutId` keeps the fill
 * of the panel's bar and the full screen bar apart.
 */
export function Toolbar({ tool, onTool, onUndo, onRedo, canUndo, canRedo, layoutId }: {
  tool: Tool
  onTool: (tool: Tool) => void
  onUndo: () => void
  onRedo: () => void
  canUndo: boolean
  canRedo: boolean
  layoutId: string
}) {
  const reduce = useReducedMotion() ?? false
  return (
    <div role="toolbar" aria-label="Tools" className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-xl bg-media-scrim p-1 shadow-popover backdrop-blur-md">
      {BAR_GROUPS.map((group, index) => (
        <Fragment key={index}>
          {index === 0 ? null : <span aria-hidden className="mx-1 h-5 w-px bg-on-media/20" />}
          {group.map((item) => {
            const picked = item.tool === tool
            return (
              <button
                key={item.tool}
                type="button"
                aria-label={item.label}
                aria-pressed={picked}
                title={`${item.label} (${item.key})`}
                onClick={() => onTool(item.tool)}
                className={`${button} ${picked ? 'text-on-media' : 'text-on-media/70 hover:text-on-media'}`}
              >
                {picked ? (
                  <motion.span aria-hidden layoutId={layoutId} className="absolute inset-0 rounded-lg bg-busy" transition={reduce ? INSTANT : SEGMENTED_SLIDE} />
                ) : null}
                <Icon icon={item.icon} size={16} className="relative" />
              </button>
            )
          })}
        </Fragment>
      ))}
      <span aria-hidden className="mx-1 h-5 w-px bg-on-media/20" />
      <button type="button" aria-label="Undo" title="Undo (⌘Z)" disabled={!canUndo} onClick={onUndo} className={`${button} text-on-media/70 hover:text-on-media`}>
        <Icon icon={UndoIcon} size={16} />
      </button>
      <button type="button" aria-label="Redo" title="Redo (⇧⌘Z)" disabled={!canRedo} onClick={onRedo} className={`${button} text-on-media/70 hover:text-on-media`}>
        <Icon icon={RedoIcon} size={16} />
      </button>
    </div>
  )
}
