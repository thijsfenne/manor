import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import type { DesktopQuickAskBridge, QuickAskRect } from '@manor/contracts'
import { useStableCallback } from '../useStableCallback'

const MARGIN = 28
/** How often the parts that take the mouse are measured: a menu or a growing answer moves them. */
const REACH_MS = 100
/** The parts of the page that are there to be clicked. The panel names itself, popups by role. */
const PARTS = '[data-reach],[role="menu"],[role="dialog"]'

/** The room the Dock takes at the bottom of this display, in points of the page. The window covers the display. */
function dockInset(): number {
  const { availTop = 0, availHeight, height } = window.screen as Screen & { availTop?: number }
  return Math.max(0, height - (availTop - window.screenY + availHeight)) * (window.innerHeight / Math.max(1, height))
}

const within = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high))

/** Where the panel stands: bottom centre, clear of the Dock, and from there where it is dragged. */
export function usePanelPlace(panel: RefObject<HTMLElement | null>) {
  const [bottom, setBottom] = useState(() => MARGIN + dockInset())
  const [moved, setMoved] = useState({ x: 0, y: 0 })
  /** Where the pointer took hold, and the panel's box before any drag. */
  const held = useRef<{ x: number; y: number; rest: DOMRect } | null>(null)

  useEffect(() => {
    const measure = () => {
      setBottom(MARGIN + dockInset())
      setMoved({ x: 0, y: 0 })
    }
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])

  const release = () => { held.current = null }
  const handle = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || panel.current === null || (event.target as Element).closest('button') !== null) return
      const { x, y, width, height } = panel.current.getBoundingClientRect()
      held.current = { x: event.clientX - moved.x, y: event.clientY - moved.y, rest: new DOMRect(x - moved.x, y - moved.y, width, height) }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (held.current === null) return
      const { x, y, rest } = held.current
      // The whole panel stays on the display.
      setMoved({
        x: within(event.clientX - x, -rest.left, window.innerWidth - rest.right),
        y: within(event.clientY - y, -rest.top, window.innerHeight - rest.bottom),
      })
    },
    onPointerUp: release,
    onPointerCancel: release,
  }
  return { bottom, moved, handle }
}

/**
 * Tells the shell which parts of this see-through window take the mouse. Everything else
 * is the app below. `whole` is for the picture preview and the area selection.
 */
export function useReach(bridge: DesktopQuickAskBridge, whole: boolean): void {
  const told = useRef('')
  const tell = useStableCallback(() => {
    const reach = whole ? 'everything' as const : Array.from(document.querySelectorAll(PARTS), (part): QuickAskRect => {
      const { x, y, width, height } = part.getBoundingClientRect()
      return { x, y, width, height }
    })
    const next = JSON.stringify(reach)
    if (next === told.current) return
    told.current = next
    bridge.setReach(reach)
  })
  useEffect(tell, [whole, tell])
  useEffect(() => {
    const timer = setInterval(tell, REACH_MS)
    return () => clearInterval(timer)
  }, [tell])
}
