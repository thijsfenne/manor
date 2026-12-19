import { useEffect, useRef, useState } from 'react'
import { copyText } from './clipboard'

/** How long a copy button stands as a tick before it goes back to being a copy. */
const COPIED_MS = 1_600

/**
 * A copy control: whether the tick shows, and the copy itself. A copy that did not land
 * shows no tick, which is the honest answer to "did that copy".
 */
export function useCopied(text: string): [boolean, () => Promise<void>] {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = async () => {
    if (!await copyText(text)) return
    setCopied(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), COPIED_MS)
  }
  return [copied, copy]
}
