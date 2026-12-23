import { sessionBranches } from '../../state'

/**
 * The line that ties the rows of a list to its title, with a rounded branch to each row's
 * centre. The caller's `relative` list keeps 22px free for it and says where it starts.
 */
export function Branches({ rows, className = 'left-0' }: { rows: readonly number[]; className?: string }) {
  return (
    <svg aria-hidden="true" fill="none" strokeWidth="1.25" className={`pointer-events-none absolute top-0 h-full w-5.5 stroke-dim opacity-60 ${className}`}>
      <path d={sessionBranches(rows)} />
    </svg>
  )
}
