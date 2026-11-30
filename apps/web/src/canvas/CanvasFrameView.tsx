import type { CanvasFrame } from '@manor/canvas'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createFrameRenderer } from './frameRenderer'

interface CanvasFrameViewProps {
  frame: Pick<CanvasFrame, 'width' | 'height' | 'style' | 'tree'>
  selectedId: string | null
  /** The layer that was pressed, or null for the frame's own background. */
  onSelect: (id: string | null) => void
  /** The scale a parent draws this view at under a transform; left out when it draws it at its own size. */
  scale?: number
}

type Box = { left: number; top: number; width: number; height: number }

/**
 * A node's box on screen in the frame's own pixels, for an outline placed inside a frame
 * that a parent draws scaled. `origin` is the frame's box on screen and `ratio` how many
 * screen pixels one frame pixel takes.
 */
export function frameBox(box: Box, origin: Box, ratio: number) {
  return {
    left: (box.left - origin.left) / ratio,
    top: (box.top - origin.top) / ratio,
    width: box.width / ratio,
    height: box.height / ratio,
    ratio,
  }
}

type Outline = ReturnType<typeof frameBox>

/** One design frame at its own size. Pressing selects a layer; nothing in the design acts. */
export function CanvasFrameView({ frame, selectedId, onSelect, scale = 1 }: CanvasFrameViewProps) {
  const { width, height, style, tree } = frame
  const wrapperRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const rendererRef = useRef<ReturnType<typeof createFrameRenderer> | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const hoveredRef = useRef<string | null>(null)
  const [outlines, setOutlines] = useState<{ selected: Outline | null; hovered: Outline | null }>({ selected: null, hovered: null })

  // A layout effect, so the nodes are current when the outline is measured below.
  useLayoutEffect(() => {
    const host = hostRef.current
    if (host === null) return
    // StrictMode runs this twice, and a host takes only one shadow root.
    if (rendererRef.current === null) rendererRef.current = createFrameRenderer(host.shadowRoot ?? host.attachShadow({ mode: 'open' }))
    rendererRef.current.render({ style, tree })
  }, [style, tree])

  useLayoutEffect(() => {
    const wrapper = wrapperRef.current
    const root = hostRef.current?.shadowRoot
    if (wrapper === null || !root) return
    const measure = () => {
      const origin = wrapper.getBoundingClientRect()
      const boxOf = (id: string | null) => {
        const node = id === null ? undefined : rendererRef.current?.nodeOf(id)
        // A hidden panel draws at scale 0, where nothing can be measured.
        return node instanceof Element && scale > 0 ? frameBox(node.getBoundingClientRect(), origin, scale) : null
      }
      setOutlines({ selected: boxOf(selectedId), hovered: hoveredId === selectedId ? null : boxOf(hoveredId) })
    }
    measure()
    // A design can scroll inside itself, and a scroll event does not leave the shadow root.
    root.addEventListener('scroll', measure, true)
    return () => root.removeEventListener('scroll', measure, true)
  }, [selectedId, hoveredId, style, tree, width, height, scale])

  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    /** The layer a press at this event takes: the innermost element, or a bare text when no element holds it. */
    function layerAt(event: Event) {
      const renderer = rendererRef.current
      if (renderer === null) return null
      const ids = event.composedPath().flatMap((target) => renderer.layerIdOf(target) ?? [])
      return ids.find((id) => renderer.nodeOf(id) instanceof Element) ?? ids[0] ?? null
    }
    // On mousedown rather than pointerdown: the composer notes the caret it was left with at
    // mousedown, and a pressed layer lands there. Without its default a press moves no focus
    // into the design and starts no text selection.
    function press(event: MouseEvent) {
      event.preventDefault()
      if (event.button === 0) onSelect(layerAt(event))
    }
    // The state changes only when the pointer crosses into another layer.
    const hoverOn = (id: string | null) => {
      if (id === hoveredRef.current) return
      hoveredRef.current = id
      setHoveredId(id)
    }
    const hover = (event: PointerEvent) => hoverOn(layerAt(event))
    const leave = () => hoverOn(null)
    // A link or a button in the design does nothing.
    const block = (event: MouseEvent) => event.preventDefault()
    host.addEventListener('mousedown', press, true)
    host.addEventListener('pointermove', hover, true)
    host.addEventListener('pointerleave', leave)
    host.addEventListener('click', block, true)
    return () => {
      host.removeEventListener('mousedown', press, true)
      host.removeEventListener('pointermove', hover, true)
      host.removeEventListener('pointerleave', leave)
      host.removeEventListener('click', block, true)
    }
  }, [onSelect])

  const { selected, hovered } = outlines
  return (
    <div ref={wrapperRef} className="relative overflow-hidden" style={{ width, height }}>
      <div ref={hostRef} className="size-full" />
      {/* Beside the host rather than inside it, so a design can never restyle it. Line
          weights are divided by the scale the frame is drawn at, so they read the same at
          any size. The thin outer edge keeps the outline visible on a design close to its own colour. */}
      {hovered === null ? null : (
        <div
          aria-hidden="true"
          data-canvas-hover=""
          className="pointer-events-none absolute outline-1 outline-primary opacity-50"
          style={{ left: hovered.left, top: hovered.top, width: hovered.width, height: hovered.height, outlineWidth: 1 / hovered.ratio, outlineOffset: -1 / hovered.ratio }}
        />
      )}
      {selected === null ? null : (
        <div
          aria-hidden="true"
          data-canvas-outline=""
          className="pointer-events-none absolute outline-2 outline-primary"
          style={{
            left: selected.left, top: selected.top, width: selected.width, height: selected.height,
            outlineWidth: 2 / selected.ratio, outlineOffset: -2 / selected.ratio, boxShadow: `0 0 0 ${1 / selected.ratio}px var(--color-on-primary)`,
          }}
        />
      )}
    </div>
  )
}
