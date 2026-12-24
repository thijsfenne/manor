import { motion, useReducedMotion } from 'motion/react'
import { DISCLOSURE, DISCLOSURE_OUT, INSTANT } from '../../motion'
import { SESSION_BRANCH, sessionBranches } from '../../state'

/** Further down than any row reaches; the svg cuts the line off at its own foot. */
const PAST_THE_FOOT = 9999

/**
 * The line that ties the rows of a list to its title, with a rounded branch to each row's
 * centre. The caller's `relative` list keeps 22px free for it and says where it starts.
 *
 * A list whose rows open and shut draws it a row at a time instead: each row gives its own
 * centre and `onward`, whether the line runs on to a next row. That stretch reaches the
 * foot of the row at any height, and fades with the row it leads to. The opacity is the
 * svg's, so the stroke never doubles where the two meet.
 */
export function Branches({ rows, onward, className = 'left-0' }: { rows: readonly number[]; onward?: boolean; className?: string }) {
  const reduce = useReducedMotion() ?? false
  const last = rows.at(-1)
  return (
    <svg aria-hidden="true" fill="none" strokeWidth="1.25" className={`pointer-events-none absolute top-0 h-full w-5.5 stroke-dim opacity-60 ${className}`}>
      <path d={sessionBranches(rows)} />
      {onward === undefined || last === undefined ? null : (
        <motion.path
          d={`M${SESSION_BRANCH.x} ${last - SESSION_BRANCH.radius}V${PAST_THE_FOOT}`}
          initial={false}
          animate={{ opacity: onward ? 1 : 0 }}
          transition={reduce ? INSTANT : onward ? DISCLOSURE : DISCLOSURE_OUT}
        />
      )}
    </svg>
  )
}
