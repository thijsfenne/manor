/**
 * A DM's two-finger swipe to the left over the transcript, which shows when each message
 * was written: the user's bubbles move aside and a column of times fades in at the right
 * edge. The wheel drives two CSS variables on the column, so a swipe renders nothing in
 * React; the stylesheet (`.time-reveal-*`) does the moving and eases it back once the
 * wheel goes idle.
 */

/** How far the user's bubbles move aside, which is the width of the time column. */
export const TIME_REVEAL_WIDTH = 52
/** A wheel quiet this long has been let go. */
const IDLE_MS = 140
/** The ease back (styles.css), after which the column drops its transform altogether. */
const SETTLE_MS = 360
/** Past the column the bubbles move only this much of the swipe. */
const RESISTANCE = 0.2
/** Raw travel kept beyond the column, so a long fling unwinds in a short swipe back. */
const MAX_PULL = TIME_REVEAL_WIDTH * 2

/** Where the bubbles stand for a pull: 1:1 up to the column, then a fifth of the rest. */
export function revealOffset(pulled: number): number {
  if (pulled <= 0) return 0
  return pulled <= TIME_REVEAL_WIDTH ? pulled : TIME_REVEAL_WIDTH + (pulled - TIME_REVEAL_WIDTH) * RESISTANCE
}

/**
 * The pull after one wheel step, or null when the step is not the reveal's: a vertical
 * scroll, or a pinch (which the browser sends as a wheel with ctrl held). A step to the
 * left on the trackpad arrives as a positive `deltaX`.
 */
export function nextPull(pulled: number, step: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'ctrlKey'>): number | null {
  if (step.ctrlKey || Math.abs(step.deltaX) <= Math.abs(step.deltaY)) return null
  return Math.min(MAX_PULL, Math.max(0, pulled + step.deltaX))
}

/** Whether a sideways wheel over `target` is a scroller's inside the stage (a code block, a wide table). */
function scrollsSideways(target: EventTarget | null, stage: Element, deltaX: number): boolean {
  for (let node = target instanceof Element ? target : null; node !== null && node !== stage; node = node.parentElement) {
    if (node.scrollWidth <= node.clientWidth) continue
    const overflow = getComputedStyle(node).overflowX
    if (overflow !== 'auto' && overflow !== 'scroll') continue
    const room = deltaX > 0 ? node.scrollWidth - node.clientWidth - node.scrollLeft : node.scrollLeft
    if (room > 0) return true
  }
  return false
}

/**
 * Listens for the swipe on `stage` and moves `column`'s bubbles and times. Every sideways
 * wheel over the stage is held from the browser, so it can never turn into a history
 * swipe; a sideways scroller inside keeps its own. Returns the cleanup.
 */
export function attachTimeReveal(stage: HTMLElement, column: HTMLElement): () => void {
  let pulled = 0
  let idle: ReturnType<typeof setTimeout> | undefined
  let settle: ReturnType<typeof setTimeout> | undefined
  const show = (held: boolean) => {
    const offset = revealOffset(pulled)
    column.style.setProperty('--time-reveal-x', `${offset}px`)
    column.style.setProperty('--time-reveal-o', String(Math.min(1, offset / (TIME_REVEAL_WIDTH * 0.6))))
    column.dataset.timeReveal = held ? 'held' : 'idle'
  }
  const onWheel = (event: WheelEvent) => {
    const next = nextPull(pulled, event)
    if (next === null || scrollsSideways(event.target, stage, event.deltaX)) return
    event.preventDefault()
    pulled = next
    show(true)
    clearTimeout(idle)
    clearTimeout(settle)
    idle = setTimeout(() => {
      pulled = 0
      show(false)
      // At rest a bubble carries no transform, which would trap a fixed popover inside it.
      settle = setTimeout(() => delete column.dataset.timeReveal, SETTLE_MS)
    }, IDLE_MS)
  }
  stage.addEventListener('wheel', onWheel, { passive: false })
  return () => {
    stage.removeEventListener('wheel', onWheel)
    clearTimeout(idle)
    clearTimeout(settle)
    column.style.removeProperty('--time-reveal-x')
    column.style.removeProperty('--time-reveal-o')
    delete column.dataset.timeReveal
  }
}
