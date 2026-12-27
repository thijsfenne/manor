import type { ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { DISCLOSURE, INSTANT } from '../../motion'
import { Icon } from '../Icon'

/**
 * The fold on a row with rows hanging under it: a chevron that points down while they
 * show, and right while they are hidden, after a `note` of what it hides. It only
 * toggles; the row around it still opens.
 */
export function RowDisclosure({ folded, title, note, disabled = false, onToggle }: {
  folded: boolean
  title: string
  note: ReactNode
  disabled?: boolean
  onToggle: () => void
}) {
  const reduceMotion = useReducedMotion() ?? false
  return (
    <button
      type="button"
      className="pointer-events-auto flex h-5 flex-none cursor-pointer items-center gap-0.5 rounded-md border-0 bg-transparent px-1 text-dim [font:inherit] hover:bg-surface-2 hover:text-text focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-default"
      aria-expanded={!folded}
      aria-label={`${folded ? 'Expand' : 'Collapse'} ${title}`}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation()
        onToggle()
      }}
    >
      {folded ? <span className="text-[12px] whitespace-nowrap tabular-nums">{note}</span> : null}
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
