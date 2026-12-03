import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

/**
 * What the sidebar, the split and the right-hand panels share: a column handle that is
 * dragged with the pointer captured, and preferences one browser remembers in
 * localStorage without them ever reaching the server.
 */
export function useColumnResize() {
  const [resizing, setResizing] = useState(false)
  const resizingRef = useRef(false)

  useEffect(() => {
    if (!resizing) return
    const cursor = document.body.style.cursor
    const userSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    return () => {
      document.body.style.cursor = cursor
      document.body.style.userSelect = userSelect
    }
  }, [resizing])

  /** Begins a drag on the primary button: `noteStart` records where it started, before the drag counts as on. */
  const startResize = useCallback((event: ReactPointerEvent<HTMLDivElement>, noteStart: () => void) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    noteStart()
    resizingRef.current = true
    setResizing(true)
  }, [])

  const finishResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    resizingRef.current = false
    setResizing(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }, [])

  return { resizing, resizingRef, startResize, finishResize }
}

/** Private-mode or blocked storage only means the preference is forgotten. */
export function storeLocally(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // The caller's state still works for this session.
  }
}

/** A remembered on/off preference, off when unset or when storage is unavailable. */
export function readStoredFlag(key: string) {
  try {
    return window.localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

/** A remembered width, or `fallback` when none is stored or storage is unavailable. */
export function readStoredWidth(key: string, fallback: number) {
  try {
    const stored = Number(window.localStorage.getItem(key))
    return Number.isFinite(stored) && stored > 0 ? stored : fallback
  } catch {
    return fallback
  }
}
