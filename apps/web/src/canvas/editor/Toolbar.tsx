import { CircleIcon, Cursor01Icon, FrameIcon, SquareIcon, TextIcon } from '@hugeicons/core-free-icons'
import { motion, useReducedMotion } from 'motion/react'
import { Icon } from '../../components/Icon'
import { INSTANT, SEGMENTED_SLIDE } from '../../motion'
import type { Tool } from './editorModel'

/** The tools the bar offers, with the key that picks each; the editor's key handler reads the same keys. */
export const BAR_TOOLS = [
  { tool: 'select', label: 'Select', key: 'V', icon: Cursor01Icon },
  { tool: 'frame', label: 'Frame', key: 'F', icon: FrameIcon },
  { tool: 'rectangle', label: 'Rectangle', key: 'R', icon: SquareIcon },
  { tool: 'ellipse', label: 'Ellipse', key: 'O', icon: CircleIcon },
  { tool: 'text', label: 'Text', key: 'T', icon: TextIcon },
] as const satisfies readonly { tool: Tool; label: string; key: string; icon: unknown }[]

/**
 * The floating bar at the foot of the stage that picks what a press on the frame does. The
 * picked tool sits on one fill that travels between the buttons. The hand lives in the
 * header, so while it is lent nothing here is picked.
 */
export function Toolbar({ tool, onTool }: { tool: Tool | null; onTool: (tool: Tool) => void }) {
  const reduce = useReducedMotion() ?? false
  return (
    <div role="toolbar" aria-label="Tools" className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-xl bg-media-scrim p-1 shadow-popover backdrop-blur-md">
      {BAR_TOOLS.map((item) => {
        const picked = item.tool === tool
        return (
          <button
            key={item.tool}
            type="button"
            aria-label={item.label}
            aria-pressed={picked}
            title={`${item.label} (${item.key})`}
            onClick={() => onTool(item.tool)}
            className={`relative grid size-8 cursor-pointer place-items-center rounded-lg border-0 bg-transparent p-0 ${picked ? 'text-on-media' : 'text-on-media/70 hover:text-on-media'}`}
          >
            {picked ? (
              <motion.span aria-hidden layoutId="canvas-editor-tool" className="absolute inset-0 rounded-lg bg-busy" transition={reduce ? INSTANT : SEGMENTED_SLIDE} />
            ) : null}
            <Icon icon={item.icon} size={16} className="relative" />
          </button>
        )
      })}
    </div>
  )
}
