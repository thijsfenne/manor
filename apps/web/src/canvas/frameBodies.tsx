import { parseLayerTree } from '@manor/canvas'
import type { CanvasFrame, CanvasFrameSummary } from '@manor/contracts'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { createFrameRenderer } from './frameRenderer'

/** Every frame body this client holds, keyed by frame id; a null chat is a frame that belongs to none. */
export type FrameBodies = Readonly<Record<string, { chatId: string | null; frame: CanvasFrame | null }>>

/** A listed frame whose body a view wants, with the chat it is asked from. */
export type WantedFrame = { chatId: string | null; frame: CanvasFrameSummary }

/**
 * Keeps the bodies of the listed frames a view draws. A body is asked for once per listed
 * revision, and again after a reconnect, since an answer in flight then may never arrive.
 * One body is asked for at a time: a body can be a megabyte, and the server drops a client
 * whose unsent answers pile up. Pass a `wanted` list that keeps its identity while nothing
 * in it changed.
 */
export function useFrameBodies(wanted: readonly WantedFrame[], bodies: FrameBodies, connected: boolean, onAsk: (chatId: string | null, frameId: string) => boolean) {
  /**
   * The listed summary each frame's last request was for. Every list that changes brings new
   * summaries, so a frame that went back to a revision it was asked for before, after an
   * Undo, is asked for again; a list that did not change asks nothing.
   */
  const asked = useRef(new Map<string, CanvasFrameSummary>())
  /** The one request on its way, with the answer held when it left; a different one means it was answered. */
  const waiting = useRef<{ frameId: string; before: FrameBodies[string] | undefined } | null>(null)
  useEffect(() => {
    if (!connected) {
      asked.current.clear()
      waiting.current = null
      return
    }
    const sent = waiting.current
    if (sent !== null && bodies[sent.frameId] === sent.before && wanted.some(({ frame }) => frame.id === sent.frameId)) return
    waiting.current = null
    for (const { chatId, frame } of wanted) {
      if (bodies[frame.id]?.frame?.revision === frame.revision || asked.current.get(frame.id) === frame) continue
      if (!onAsk(chatId, frame.id)) return
      asked.current.set(frame.id, frame)
      waiting.current = { frameId: frame.id, before: bodies[frame.id] }
      return
    }
  }, [wanted, bodies, connected, onAsk])
}

/** A held body's layers, checked once per body received: undefined before the first answer, null for one that does not read. */
export function useFrameTree(held: CanvasFrame | null | undefined) {
  return useMemo(() => {
    if (held === undefined) return undefined
    try {
      return held === null ? null : parseLayerTree(held.tree)
    } catch {
      return null
    }
  }, [held])
}

/**
 * A frame drawn small for a list, fitted inside `width` by `height` and never above its own
 * size. Nothing in it can be pressed or focused; the row or card around it is the control.
 */
export function FramePreview({ frame, held, width, height }: {
  frame: Pick<CanvasFrameSummary, 'width' | 'height'>
  held: CanvasFrame | null | undefined
  width: number
  height: number
}) {
  const tree = useFrameTree(held)
  const hostRef = useRef<HTMLDivElement>(null)
  const rendererRef = useRef<ReturnType<typeof createFrameRenderer> | null>(null)
  const style = held?.style
  useLayoutEffect(() => {
    const host = hostRef.current
    if (host === null || !tree || style === undefined) return
    host.inert = true
    // StrictMode runs this twice, and a host takes only one shadow root.
    rendererRef.current ??= createFrameRenderer(host.shadowRoot ?? host.attachShadow({ mode: 'open' }))
    rendererRef.current.render({ style, tree })
  }, [style, tree])
  const scale = Math.min(1, width / frame.width, height / frame.height)
  return (
    // The agent's colours stay as drawn; the surface and hairline keep a white or a dark frame visible in either theme.
    <div aria-hidden="true" className="pointer-events-none grid shrink-0 place-items-center overflow-hidden rounded-md bg-surface-2" style={{ width, height }}>
      <div className="overflow-hidden ring-1 ring-line" style={{ width: frame.width * scale, height: frame.height * scale }}>
        <div ref={hostRef} className="origin-top-left" style={{ width: frame.width, height: frame.height, transform: `scale(${scale})` }} />
      </div>
    </div>
  )
}
