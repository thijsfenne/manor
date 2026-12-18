import { animate, type AnimationPlaybackControls } from 'motion/react'
import { prefersReducedMotion } from './motion'

/**
 * Overlay scrollbars for the whole app. styles.css hides every native bar, because
 * Chromium draws a styled bar as a classic one that takes 10px from the content the
 * moment a list starts to scroll. Instead one thin thumb per axis floats over the edge of
 * the scroller the user moves and fades out a second after its last movement, so a
 * scroller's content keeps its width whether it scrolls or not. The thumb only shows
 * where the list is; it takes no pointer events, so it never covers a click, a hover or
 * an outside press on whatever lies beneath it. A new scroller needs nothing; one marked
 * `scrollbar-hidden` never shows a thumb.
 *
 * Only a scroll that follows the user's own input inside that scroller counts (wheel,
 * touch, a scroll key outside a text field, a press still held in its content), so a
 * transcript following a reply as it streams keeps its thumb hidden, also while the user
 * types in the composer or scrolls another pane.
 */
const HIDE_AFTER_MS = 1000
// How long after an input its scroll still counts; covers smooth scrolling from the
// keyboard and a trackpad's momentum between its wheel events.
const INPUT_WINDOW_MS = 500
const THICKNESS = 6
// Gap between the thumb and the scroller's edge, and at both ends of its track.
const INSET = 2
const MIN_LENGTH = 24
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' '])
const TEXT_FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'
const OPTED_OUT = '.scrollbar-hidden'

type Scroller = Pick<Element, 'contains'>
type InputEvent = { target: unknown; key?: string }
type Root<S extends Scroller> = {
  documentElement: S
  body: unknown
  addEventListener(type: string, listener: (event: InputEvent) => void, options: AddEventListenerOptions): void
}

/** Calls `show` for every scroll the user's own input caused; `createOverlayBars` draws it. */
export function installScrollbarReveal<S extends Scroller>(root: Root<S>, show: (scroller: S) => void, now: () => number = () => performance.now()): void {
  let input: { target: unknown; at: number } | undefined
  let pressed: unknown
  let lastPress: unknown
  const options = { capture: true, passive: true }
  const note = (target: unknown) => {
    input = { target, at: now() }
  }
  root.addEventListener('wheel', ({ target }) => note(target), options)
  root.addEventListener('touchmove', ({ target }) => note(target), options)
  root.addEventListener('keydown', ({ key, target }) => {
    if (key === undefined || !SCROLL_KEYS.has(key) || (target as Partial<Element> | null)?.closest?.(TEXT_FIELD)) return
    // With nothing focused the keys scroll whatever was last pressed, as the browser does.
    note(target === root.body ? lastPress : target)
  }, options)
  root.addEventListener('pointerdown', ({ target }) => {
    pressed = lastPress = target
    // A press ends what an earlier wheel or key started; only a press still held counts.
    input = undefined
  }, options)
  root.addEventListener('pointerup', () => void (pressed = undefined), options)
  root.addEventListener('pointercancel', () => void (pressed = undefined), options)

  root.addEventListener('scroll', ({ target }) => {
    const scroller = (target === root ? root.documentElement : target) as S | null
    if (typeof scroller?.contains !== 'function') return
    const inside = (node: unknown) => node != null && scroller.contains(node as Node)
    // A released press on the content does not count, so a click in a streaming thread
    // does not light up its thumb; a press still held (a drag that selects text) does.
    const recent = input !== undefined && now() - input.at <= INPUT_WINDOW_MS && inside(input.target)
    if (!recent && !inside(pressed)) return
    show(scroller)
  }, options)
}

/** A thumb's length and its offset from the start of a track `track` px long, or null when nothing scrolls. */
export function thumbSpan(track: number, view: number, content: number, scrolled: number): { length: number; offset: number } | null {
  const range = content - view
  if (range < 1 || track <= 0) return null
  const length = Math.min(track, Math.max(MIN_LENGTH, (track * view) / content))
  return { length, offset: ((track - length) * Math.min(Math.max(scrolled, 0), range)) / range }
}

/** The two thumbs, appended to the page on first use and moved to whichever scroller the user moves. */
export function createOverlayBars(doc: Document): (scroller: Element) => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const fades = new Map<HTMLElement, AnimationPlaybackControls>()
  const thumbFor = () => {
    const thumb = doc.createElement('div')
    thumb.className = 'overlay-scrollbar'
    thumb.setAttribute('aria-hidden', 'true')
    return thumb
  }
  const thumbs = { x: thumbFor(), y: thumbFor() }
  const stopFade = (thumb: HTMLElement) => {
    fades.get(thumb)?.stop()
    fades.delete(thumb)
  }
  const hideThumb = (thumb: HTMLElement, gently = false) => {
    stopFade(thumb)
    // Keyframes from 1, because motion keeps the last value it wrote and the reveal sets opacity itself.
    if (gently && thumb.style.opacity === '1' && !prefersReducedMotion()) fades.set(thumb, animate(thumb, { opacity: [1, 0] }, { duration: 0.3, ease: 'easeOut' }))
    else thumb.style.opacity = '0'
  }
  const showThumb = (thumb: HTMLElement) => {
    stopFade(thumb)
    if (!thumb.isConnected) doc.body.append(thumb)
    thumb.style.opacity = '1'
  }

  return (el) => {
    if (el.matches(OPTED_OUT)) return
    const box = el === doc.scrollingElement ? { left: 0, top: 0 } : el.getBoundingClientRect()
    const left = box.left + el.clientLeft
    const top = box.top + el.clientTop
    for (const axis of ['x', 'y'] as const) {
      const thumb = thumbs[axis]
      const vertical = axis === 'y'
      const view = vertical ? el.clientHeight : el.clientWidth
      const span = thumbSpan(view - 2 * INSET, view, vertical ? el.scrollHeight : el.scrollWidth, vertical ? el.scrollTop : el.scrollLeft)
      if (span === null) {
        // Also clears a thumb the last scroller left on this axis.
        hideThumb(thumb)
        continue
      }
      const along = INSET + span.offset
      const [x, y] = vertical ? [left + el.clientWidth - INSET - THICKNESS, top + along] : [left + along, top + el.clientHeight - INSET - THICKNESS]
      thumb.style.transform = `translate(${x}px, ${y}px)`
      thumb.style.width = `${vertical ? THICKNESS : span.length}px`
      thumb.style.height = `${vertical ? span.length : THICKNESS}px`
      showThumb(thumb)
    }
    clearTimeout(timer)
    timer = setTimeout(() => {
      for (const thumb of Object.values(thumbs)) hideThumb(thumb, true)
    }, HIDE_AFTER_MS)
  }
}
