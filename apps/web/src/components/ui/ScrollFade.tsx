import { useCallback, useEffect, useRef, type ReactNode } from 'react'

/** How much scroll distance the edge takes to reach full strength, in pixels. */
const RAMP = 28

/** How far the fade reaches in from an edge, in pixels: a sliver down a list, so the cut row stays readable. */
const REACH = { x: 40, y: 4 } as const
type Axis = keyof typeof REACH

/**
 * The mask for a scroller with this much hidden past each side, in pixels. `none` when
 * nothing is hidden, so a table that fits costs no mask layer at all.
 */
export function edgeMask(behindStart: number, behindEnd: number, axis: Axis = 'x', foot: number = REACH[axis]): string {
  if (behindStart <= 0 && behindEnd <= 0) return 'none'
  // What is left of the content at the very edge: all of it, down to nothing at full strength.
  const edge = (behind: number) => `color-mix(in srgb, black ${100 - Math.min(1, Math.max(0, behind) / RAMP) * 100}%, transparent)`
  return `linear-gradient(to ${axis === 'x' ? 'right' : 'bottom'}, ${edge(behindStart)}, black ${REACH[axis]}px, black calc(100% - ${foot}px), ${edge(behindEnd)})`
}

interface ScrollFadeProps {
  /** Scrolls down instead of sideways, for a list cut to a height. */
  vertical?: boolean
  /** How far the far edge's fade reaches in, in pixels, where something floats over the end of the list. */
  foot?: number
  /** Sits on the outer box, so margins and `first:`/`last:` rules still see a child. */
  className?: string
  /** Sits on the scroller itself, for a row whose children are the scrolled items. */
  scrollerClassName?: string
  /** Names the scroller as a group, for a row of controls such as tabs. */
  label?: string
  children: ReactNode
}

/**
 * A scroller that says so, horizontal unless told otherwise. The content fades out at an edge only while there
 * is something behind it: the fade ramps up over the first {@link RAMP} pixels of scroll
 * and is gone again once that side has nothing left to hide, so a table that fits shows
 * no edges at all.
 *
 * The content itself is masked rather than covered by a gradient, so whatever surface it
 * sits on shows through and no container has to name its colour.
 *
 * The mask is written straight to the DOM instead of held in state: this reacts to
 * every scroll frame, and a re-render per frame under a streaming reply is the one
 * thing the transcript cannot afford.
 */
export function ScrollFade({ vertical = false, foot, className, scrollerClassName, label, children }: ScrollFadeProps) {
  const scroller = useRef<HTMLDivElement>(null)

  const sync = useCallback(() => {
    const box = scroller.current
    if (box === null) return
    const hidden = vertical ? box.scrollHeight - box.clientHeight : box.scrollWidth - box.clientWidth
    const scrolled = vertical ? box.scrollTop : box.scrollLeft
    // Sub-pixel widths mean the far end lands a fraction short of the maximum, which
    // would leave a permanent sliver of fade at a scroll the user cannot undo.
    box.style.maskImage = edgeMask(scrolled, hidden - scrolled - 1, vertical ? 'y' : 'x', foot)
  }, [vertical, foot])

  useEffect(() => {
    const box = scroller.current
    if (box === null) return
    sync()
    // The content decides whether there is anything to hide, and it keeps changing:
    // a reply streams in, the window resizes, an image inside finally loads.
    const observer = new ResizeObserver(sync)
    observer.observe(box)
    if (box.firstElementChild !== null) observer.observe(box.firstElementChild)
    // A row of items that already sit at their minimum width grows its overflow
    // without resizing anything, so an added or removed child counts as well.
    const children = new MutationObserver(sync)
    children.observe(box, { childList: true })
    return () => { observer.disconnect(); children.disconnect() }
  }, [sync])

  return (
    <div className={`relative ${className ?? ''}`}>
      <div ref={scroller} role={label === undefined ? undefined : 'group'} aria-label={label}
        className={`${vertical ? 'overflow-y-auto' : 'overflow-x-auto'} ${scrollerClassName ?? ''}`} onScroll={sync}>
        {children}
      </div>
    </div>
  )
}
