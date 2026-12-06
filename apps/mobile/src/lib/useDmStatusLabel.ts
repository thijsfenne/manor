import { dmStatusLabel, heldStatus, sameDmStatus, type DmStatus, type HeldStatus } from '@manor/client-runtime/turn-trace'
import { useEffect, useRef, useState } from 'react'

/**
 * The words a status shows right now, or nothing without a status and for the moment
 * before its first words are read. They follow the clock (the opening thought, a long
 * turn) and each stands its hold before the next takes its place (`heldStatus`). The
 * first words of a turn and its end switch at once.
 */
export function useDmStatusLabel(status: DmStatus | undefined): string | undefined {
  // A status that reads the same is the same one, so a caller may build it anew on every pass.
  const [current, setCurrent] = useState(status)
  if (!sameDmStatus(current, status)) setCurrent(status)
  const [label, setLabel] = useState<string>()
  // The end of a turn switches at once, and words left from it never open the next.
  if (status === undefined && label !== undefined) setLabel(undefined)
  const held = useRef<HeldStatus | undefined>(undefined)
  useEffect(() => {
    if (current === undefined) {
      held.current = undefined
      return undefined
    }
    let timer: ReturnType<typeof setTimeout>
    // Reads the words afresh every second, and sooner when a hold ends before that.
    const read = () => {
      const now = Date.now()
      const wanted = dmStatusLabel(current, now)
      const next = held.current === undefined ? { held: { label: wanted, since: now }, wait: 0 } : heldStatus(held.current, wanted, now)
      held.current = next.held
      setLabel(next.held.label)
      timer = setTimeout(read, next.wait > 0 ? Math.min(Math.ceil(next.wait), 1_000) : 1_000)
    }
    timer = setTimeout(read, 0)
    return () => clearTimeout(timer)
  }, [current])
  return status === undefined ? undefined : label
}
