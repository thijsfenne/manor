import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { DRAG_THRESHOLD } from './components/SplitDrag'
import { swallowReleaseClick } from './components/TileDrag'
import { EASE_TRAVEL, TAB_REORDER, prefersReducedMotion } from './motion'

interface Held {
  id: string
  from: number
  to: number
  /** The split drag's card stands in for the item, so its own place in the rail is empty. */
  empty: boolean
}

const TRAVEL_MS = TAB_REORDER.duration! * 1000
const TRAVEL_EASE = `cubic-bezier(${EASE_TRAVEL.join(', ')})`

/**
 * Reordering one group of the rail by dragging, the way Browser tabs move: the held item
 * follows the pointer between the group's ends and its neighbours step aside. The order
 * changes only on release. `step` is the distance between two items.
 *
 * A pinned face can also be dragged onto the stage. That drag brings its own card
 * (`carried`), and off the rail the group stands as it was, because the drop is the stage's.
 */
export function useRailReorder(ids: readonly string[], step: number, onMove: (id: string, target: string) => void) {
  const [held, setHeld] = useState<Held | null>(null)
  const latest = useRef({ ids, onMove })
  useLayoutEffect(() => {
    latest.current = { ids, onMove }
  })
  const abort = useRef<(() => void) | null>(null)
  useEffect(() => () => abort.current?.(), [])
  // The item let go, still drawn where the pointer left it until the new order is in the page.
  const released = useRef<{ element: HTMLElement; offset: number } | null>(null)
  useLayoutEffect(() => {
    if (held !== null || released.current === null) return
    const { element, offset } = released.current
    released.current = null
    element.style.transform = ''
    if (offset !== 0 && !prefersReducedMotion()) {
      element.animate?.([{ transform: `translateY(${offset}px)` }, { transform: 'none' }], { duration: TRAVEL_MS, easing: TRAVEL_EASE })
    }
  }, [held])

  const grab = (id: string, event: ReactPointerEvent<HTMLElement>, carried = false) => {
    // Ctrl+click is the context click on macOS. Its menu swallows the release.
    if (event.button !== 0 || event.ctrlKey || abort.current !== null) return
    const order = latest.current.ids
    const from = order.indexOf(id)
    if (from === -1 || order.length < 2) return
    const element = event.currentTarget
    const rail = element.closest('nav')
    const { pointerId } = event
    const origin = { x: event.clientX, y: event.clientY }
    const body = document.body.style
    const restore = { cursor: body.cursor, userSelect: body.userSelect }
    let live = false
    let to = from
    let offset = 0

    const move = (moved: PointerEvent) => {
      if (moved.pointerId !== pointerId) return
      if (!live) {
        if (Math.hypot(moved.clientX - origin.x, moved.clientY - origin.y) < DRAG_THRESHOLD) return
        live = true
        body.cursor = 'grabbing'
        body.userSelect = 'none'
      }
      moved.preventDefault()
      const offRail = carried && rail !== null && moved.clientX >= rail.getBoundingClientRect().right
      const travelled = Math.max(-from * step, Math.min((order.length - 1 - from) * step, moved.clientY - origin.y))
      to = offRail ? from : from + Math.round(travelled / step)
      if (!carried) {
        offset = travelled
        element.style.transform = `translateY(${offset}px)`
      }
      const empty = carried && !offRail
      setHeld((current) => (current?.to === to && current.empty === empty ? current : { id, from, to, empty }))
    }
    const end = (how: 'drop' | 'cancel' | 'lost') => {
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', lost, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', cancel)
      abort.current = null
      if (!live) return
      body.cursor = restore.cursor
      body.userSelect = restore.userSelect
      const target = how === 'drop' && to !== from ? order[to] : undefined
      released.current = { element, offset: carried ? 0 : offset - (target === undefined ? 0 : (to - from) * step) }
      setHeld(null)
      if (target !== undefined) latest.current.onMove(id, target)
      if (how !== 'lost') swallowReleaseClick(window, pointerId, how === 'drop')
    }
    const up = (upped: PointerEvent) => {
      if (upped.pointerId === pointerId) end('drop')
    }
    const cancel = () => end('cancel')
    const lost = (lostEvent: PointerEvent) => {
      if (lostEvent.pointerId === pointerId) end('lost')
    }
    const key = (pressed: KeyboardEvent) => {
      if (pressed.key !== 'Escape') return
      if (live) {
        pressed.preventDefault()
        pressed.stopPropagation()
      }
      end('cancel')
    }
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', lost, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', cancel)
    abort.current = cancel
  }

  const styleOf = (id: string): CSSProperties | undefined => {
    if (held === null) return undefined
    if (id === held.id) return held.empty ? { opacity: 0 } : { zIndex: 1 }
    const index = ids.indexOf(id)
    const shift = index > held.from && index <= held.to ? -step : index < held.from && index >= held.to ? step : 0
    return {
      transform: `translateY(${shift}px)`,
      ...(prefersReducedMotion() ? {} : { transition: `transform ${TRAVEL_MS}ms ${TRAVEL_EASE}` }),
    }
  }

  return { grab, styleOf }
}
