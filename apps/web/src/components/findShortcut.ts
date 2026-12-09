import { useEffect, useRef, useState } from 'react'

/**
 * Which surface ⌘F finds in. Every surface with a find bar (a chat pane, a note, a file,
 * the Browser) registers its element; one key listener picks exactly one of them, so a
 * chat beside a panel never opens two bars.
 *
 * The surface holding focus wins, the innermost one when a panel sits inside a chat
 * pane. With focus nowhere in particular, the surface last pressed or focused wins if it
 * still shows, else a fallback surface (the focused chat pane), else any that shows. An
 * open dialog keeps ⌘F.
 */
interface Surface {
  /** Null claims ⌘F for this surface and does nothing, as Files does with no file open. */
  open(): (() => void) | null
  fallback(): boolean
}

const surfaces = new Map<Element, Surface>()
let lastUsed: Element | null = null
let listening = false

const surfaceOf = (node: EventTarget | Element | null | undefined): Element | null => {
  if (!(node instanceof Element)) return null
  for (let element: Element | null = node; element !== null; element = element.parentElement) {
    if (surfaces.has(element)) return element
  }
  return null
}

const shows = (element: Element) => element.getClientRects().length > 0

/** The first of `elements` in page order. */
const firstInPage = (elements: Element[]): Element | null =>
  elements.reduce<Element | null>((first, element) =>
    first === null || (first.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING) !== 0 ? element : first, null)

/** The surface ⌘F goes to right now, or null when none should take it. */
export function findTarget(): Element | null {
  const active = document.activeElement
  if (active?.closest('[role="dialog"]') != null) return null
  const holding = surfaceOf(active)
  if (holding !== null) return holding
  if (lastUsed !== null && surfaces.has(lastUsed) && shows(lastUsed)) return lastUsed
  // A fallback first, the first in page order, as both halves of a project room are
  // focused panes; else whatever surface shows, such as the Knowledge or Browser page.
  const shown = [...surfaces.keys()].filter(shows)
  return firstInPage(shown.filter((element) => surfaces.get(element)!.fallback())) ?? firstInPage(shown)
}

const used = (event: Event) => {
  const surface = surfaceOf(event.target)
  if (surface !== null) lastUsed = surface
}

const onKey = (event: KeyboardEvent) => {
  if (event.defaultPrevented || event.altKey || event.shiftKey || event.metaKey === event.ctrlKey || event.key.toLowerCase() !== 'f') return
  const target = findTarget()
  if (target === null) return
  // Claimed even with nothing to search, so the web page's own find stays shut too.
  event.preventDefault()
  surfaces.get(target)?.open()?.()
}

function listen() {
  if (listening) return
  listening = true
  document.addEventListener('pointerdown', used, true)
  document.addEventListener('focusin', used, true)
  window.addEventListener('keydown', onKey)
}

function unlisten() {
  if (!listening || surfaces.size > 0) return
  listening = false
  document.removeEventListener('pointerdown', used, true)
  document.removeEventListener('focusin', used, true)
  window.removeEventListener('keydown', onKey)
}

/**
 * Registers a find surface; attach the returned ref to its element. `open` null claims
 * ⌘F and ignores it. `fallback` takes ⌘F when focus sits in no surface at all.
 */
export function useFindSurface(open: (() => void) | null, fallback = false): (element: HTMLElement | null) => void {
  const latest = useRef({ open, fallback })
  latest.current = { open, fallback }
  const [element, setElement] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (element === null) return
    surfaces.set(element, { open: () => latest.current.open, fallback: () => latest.current.fallback })
    listen()
    return () => {
      surfaces.delete(element)
      if (lastUsed === element) lastUsed = null
      unlisten()
    }
  }, [element])
  return setElement
}
