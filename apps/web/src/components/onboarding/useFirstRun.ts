import { useEffect, useRef, useState } from 'react'
import { prefersReducedMotion } from '../../motion'

/** How long the onboarding takes to turn into the workspace that is already underneath. */
const LEAVE_MS = 700

/**
 * Whether the onboarding stands over the app, and whether it is on its way out. `onDone`
 * runs once as it ends, so the first chat is open before anything moves.
 */
export function useFirstRun(open: boolean, onDone: () => void): { shown: boolean; leaving: boolean } {
  const [shown, setShown] = useState(open)
  if (open && !shown) setShown(true)
  const done = useRef(onDone)
  done.current = onDone
  useEffect(() => {
    if (open || !shown) return
    done.current()
    const timer = setTimeout(() => setShown(false), prefersReducedMotion() ? 0 : LEAVE_MS)
    return () => clearTimeout(timer)
  }, [open, shown])
  return { shown: open || shown, leaving: !open && shown }
}
