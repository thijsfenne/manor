import { designBounds, parseDesignBody, type CanvasDesignBody, type CanvasFrame } from '@manor/canvas'
import type { CanvasDesign, CanvasDesignSummary } from '@manor/contracts'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { createFrameRenderer } from './frameRenderer'

/** Every design body this client holds, keyed by design id; null is a design the server could not read. */
export type DesignBodies = Readonly<Record<string, CanvasDesign | null>>

/**
 * Keeps the bodies of the listed designs a view draws. A body is asked for once per listed
 * revision, and again after a reconnect, since an answer in flight then may never arrive.
 * One body is asked for at a time: a body can be megabytes, and the server drops a client
 * whose unsent answers pile up. Pass a `wanted` list that keeps its identity while nothing
 * in it changed.
 */
export function useDesignBodies(
  wanted: readonly CanvasDesignSummary[],
  bodies: DesignBodies,
  connected: boolean,
  onAsk: (designId: string) => boolean,
  priorityId?: string | null,
) {
  /**
   * The listed summary each design's last request was for. Every list that changes brings new
   * summaries, so a design that went back to a revision it was asked for before, after an
   * Undo, is asked for again; a list that did not change asks nothing.
   */
  const asked = useRef(new Map<string, CanvasDesignSummary>())
  /**
   * The one request on its way, with the bodies held when it left. Its answer changes that
   * design's entry, or, null again for a design that does not read, only the bodies object.
   */
  const waiting = useRef<{ designId: string; before: DesignBodies } | null>(null)
  useEffect(() => {
    if (!connected) {
      asked.current.clear()
      waiting.current = null
      return
    }
    // Forget cards that scrolled out of view so they re-fetch cleanly if evicted and scrolled back.
    const wantedIds = new Set(wanted.map((design) => design.id))
    for (const id of asked.current.keys()) {
      if (!wantedIds.has(id)) asked.current.delete(id)
    }
    const sent = waiting.current
    const answered = sent !== null && (bodies[sent.designId] !== sent.before[sent.designId] || (bodies[sent.designId] === null && bodies !== sent.before))
    if (sent !== null && !answered && wanted.some((design) => design.id === sent.designId)) return
    waiting.current = null
    // A design opened for editing always takes precedence and re-fetches if its body was evicted.
    if (priorityId != null) {
      const priority = wanted.find((design) => design.id === priorityId)
      const held = bodies[priorityId]
      const missing = held === undefined || (held !== null && priority !== undefined && held.revision !== priority.revision)
      if (priority !== undefined && missing) {
        if (!onAsk(priority.id)) return
        asked.current.set(priority.id, priority)
        waiting.current = { designId: priority.id, before: bodies }
        return
      }
    }
    for (const design of wanted) {
      if (bodies[design.id]?.revision === design.revision || asked.current.get(design.id) === design) continue
      if (!onAsk(design.id)) return
      asked.current.set(design.id, design)
      waiting.current = { designId: design.id, before: bodies }
      return
    }
  }, [wanted, bodies, connected, onAsk, priorityId])
}

/** A held body, checked once per body received: undefined before the first answer, null for one that does not read. */
export function useDesignBody(held: CanvasDesign | null | undefined): CanvasDesignBody | null | undefined {
  return useMemo(() => {
    if (held === undefined) return undefined
    try {
      return held === null ? null : parseDesignBody(held)
    } catch {
      return null
    }
  }, [held])
}

/** One frame drawn at its own size, where nothing can be pressed or focused. */
export function FrameHost({ frame }: { frame: Pick<CanvasFrame, 'width' | 'height' | 'style' | 'tree'> }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const rendererRef = useRef<ReturnType<typeof createFrameRenderer> | null>(null)
  const { style, tree } = frame
  useLayoutEffect(() => {
    const host = hostRef.current
    if (host === null) return
    host.inert = true
    // StrictMode runs this twice, and a host takes only one shadow root.
    rendererRef.current ??= createFrameRenderer(host.shadowRoot ?? host.attachShadow({ mode: 'open' }))
    rendererRef.current.render({ style, tree })
  }, [style, tree])
  return <div ref={hostRef} style={{ width: frame.width, height: frame.height }} />
}

/**
 * A design drawn small for a list: the whole canvas, every frame where it stands, fitted
 * inside `width` by `height` with a margin all round, so no frame touches the edge, and
 * never above its own size. The surface fills its container's width, so a rounded pixel
 * leaves no gap; `width` only sizes the drawing. The listed places lay it out, so it moves
 * with the list; a frame whose body is not here yet shows as an empty surface.
 */
export function DesignPreview({ design, held, width, height }: {
  design: Pick<CanvasDesignSummary, 'frames'>
  held: CanvasDesign | null | undefined
  width: number
  height: number
}) {
  const body = useDesignBody(held)
  const frames = body?.frames
  const background = body?.background
  const bounds = designBounds(design.frames)
  const margin = Math.round(Math.min(width, height) * 0.12)
  const scale = bounds === null ? 1 : Math.min(1, (width - 2 * margin) / bounds.width, (height - 2 * margin) / bounds.height)
  return (
    // The agent's colours stay as drawn; the surface and hairline keep a white or a dark frame visible in either theme,
    // unless the user gave the design a canvas colour of its own.
    <div aria-hidden="true" className="pointer-events-none grid w-full shrink-0 place-items-center overflow-hidden bg-surface-2" style={{ height, ...(background === undefined ? {} : { backgroundColor: background }) }}>
      {bounds === null ? null : (
        <div className="relative" style={{ width: bounds.width * scale, height: bounds.height * scale }}>
          {design.frames.map((place) => {
            const body = frames?.find((frame) => frame.id === place.id)
            return (
              <div
                key={place.id}
                className="absolute overflow-hidden bg-surface-2 ring-1 ring-line"
                style={{ left: (place.x - bounds.x) * scale, top: (place.y - bounds.y) * scale, width: place.width * scale, height: place.height * scale }}
              >
                {body === undefined ? null : (
                  <div className="origin-top-left" style={{ transform: `scale(${scale})` }}>
                    <FrameHost frame={{ ...body, width: place.width, height: place.height }} />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
