import { moveLayer, readStyle, setLayerStyle, siblingsOf } from '@manor/canvas'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { createFrameRenderer } from '../frameRenderer'
import { dropTarget, pinnedSize, readSizeMode, sizePatch, type Draft, type SizeMode } from './editorModel'
import { inViewport, isAbsolute, parentLayout, readMetrics, screenBox, type Box, type LayerMetrics } from './measure'

/** Where the world sits in the viewport: a frame pixel at (x, y) is drawn at (x * zoom + camera.x, y * zoom + camera.y). */
export type Camera = { x: number; y: number; zoom: number }

export const MIN_ZOOM = 0.05
export const MAX_ZOOM = 8
/** The room zoom to fit leaves around a frame, in screen pixels. */
const FIT_PADDING = 56
/** How far a press travels before it is a drag, in screen pixels. */
const DRAG_THRESHOLD = 4
const HANDLE = 8

type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

export const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))

/** The camera that shows a whole frame in a viewport, never larger than twice its size. */
export function fitCamera(frame: { width: number; height: number }, viewport: { width: number; height: number }): Camera {
  const zoom = clampZoom(Math.min((viewport.width - FIT_PADDING * 2) / frame.width, (viewport.height - FIT_PADDING * 2) / frame.height, 2))
  return { zoom, x: (viewport.width - frame.width * zoom) / 2, y: (viewport.height - frame.height * zoom) / 2 }
}

/** A camera zoomed by `factor` around a point in the viewport, which stays where it is. */
export function zoomAt(camera: Camera, factor: number, point: { x: number; y: number }): Camera {
  const zoom = clampZoom(camera.zoom * factor)
  const ratio = zoom / camera.zoom
  return { zoom, x: point.x - (point.x - camera.x) * ratio, y: point.y - (point.y - camera.y) * ratio }
}

type Gesture =
  | { kind: 'pan'; x: number; y: number; camera: Camera }
  | { kind: 'press'; id: string; x: number; y: number }
  | { kind: 'move'; id: string; x: number; y: number; left: number; top: number; keep: Record<string, string | null> }
  | { kind: 'reorder'; id: string; x: number; y: number; index: number | null }
  | {
    kind: 'resize'; id: string; handle: Handle; x: number; y: number
    width: number; height: number; left: number; top: number; metrics: LayerMetrics
  }

interface EditorStageProps {
  title: string
  width: number
  height: number
  /** The edited frame as it stands in the history. */
  present: Draft
  /** What a drag or resize shows before it is let go; drawn instead of `present`. */
  preview: Draft | null
  selection: readonly string[]
  hovered: string | null
  /** The hand pans whatever is pressed; the space bar lends it for as long as it is held. */
  hand: boolean
  camera: Camera
  onCamera: (change: (camera: Camera) => Camera) => void
  /** A press on a layer, or null for one on the frame or around it. `additive` with Shift. */
  onSelect: (id: string | null, additive: boolean) => void
  onHover: (id: string | null) => void
  onPreview: (draft: Draft | null) => void
  onCommit: (draft: Draft) => void
  /** The element the inspector shows, measured after every change; null measures the frame itself. */
  measureId: string | null
  onMetrics: (metrics: LayerMetrics | null) => void
  /** The element whose words are being typed into, or null. */
  editingText: string | null
  onEditText: (id: string) => void
  /** The typed words of the edited element, or null when the edit was called off. */
  onTextDone: (id: string, text: string | null) => void
  /** Changes when the parent asks for zoom to fit. */
  fitRequest: number
}

/**
 * The editor's middle: one frame drawn at the camera's zoom, with the selection, its
 * handles and its size drawn above it in screen pixels, so they read the same at any zoom.
 * Nothing in the design acts: a press selects, a drag moves or reorders, a double click on
 * words types into them.
 */
export function EditorStage(props: EditorStageProps) {
  const { title, width, height, present, preview, selection, hovered, hand, camera, onCamera, onSelect, onHover, onPreview, onCommit, measureId, onMetrics, editingText, onEditText, onTextDone, fitRequest } = props
  const shown = preview ?? present
  const viewportRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const rendererRef = useRef<ReturnType<typeof createFrameRenderer> | null>(null)
  const gesture = useRef<Gesture | null>(null)
  /** The pointer the gesture belongs to; a second finger or pen neither starts nor ends it. */
  const gesturePointer = useRef<number | null>(null)
  const [panning, setPanning] = useState(false)
  const [drop, setDrop] = useState<{ line: { x: number; y: number; length: number; vertical: boolean } | null; ghost: Box } | null>(null)
  const [overlay, setOverlay] = useState<{ selected: Box[]; hovered: Box | null; frame: Box | null; badge: string | null }>({ selected: [], hovered: null, frame: null, badge: null })
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 })
  /** Bumped to draw the stored layers again over what a called off text edit left in the page. */
  const [redraw, setRedraw] = useState(0)

  const nodeOf = useCallback((id: string) => rendererRef.current?.nodeOf(id), [])

  useLayoutEffect(() => {
    const host = hostRef.current
    if (host === null) return
    rendererRef.current ??= createFrameRenderer(host.shadowRoot ?? host.attachShadow({ mode: 'open' }))
    rendererRef.current.render(shown)
  }, [shown, redraw])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (viewport === null) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setViewportSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [])

  // Zoom to fit on the first measured size and whenever the parent asks again.
  const fitted = useRef(-1)
  useLayoutEffect(() => {
    if (viewportSize.width === 0 || fitted.current === fitRequest) return
    fitted.current = fitRequest
    onCamera(() => fitCamera({ width, height }, viewportSize))
  }, [fitRequest, viewportSize, width, height, onCamera])

  const primary = selection.at(-1) ?? null

  // Measured after the frame is drawn, which the layout effect above did first.
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const host = hostRef.current
    if (viewport === null || host === null) return
    const origin = viewport.getBoundingClientRect()
    const boxOf = (id: string | null) => {
      const box = id === null ? null : screenBox(nodeOf(id))
      return box === null ? null : inViewport(box, origin)
    }
    const selected = selection.flatMap((id) => boxOf(id) ?? [])
    const node = measureId === null ? host.shadowRoot?.lastElementChild : nodeOf(measureId)
    const metrics = node instanceof Element ? readMetrics(node, camera.zoom) : null
    let badge: string | null = null
    if (metrics !== null && primary !== null && measureId === primary) {
      const layer = shown.tree.layers[primary]
      const style = layer?.kind === 'element' ? layer.attrs.style ?? '' : ''
      const label = (mode: SizeMode, size: number) => `${mode === 'fixed' ? '' : mode === 'fit' ? 'Fit ' : 'Fill '}${Math.round(size)}`
      badge = `${label(readSizeMode(style, 'width', metrics.parent, metrics.block), metrics.width)} × ${label(readSizeMode(style, 'height', metrics.parent, metrics.block), metrics.height)}`
    }
    setOverlay({ selected, hovered: hovered === null || selection.includes(hovered) ? null : boxOf(hovered), frame: inViewport(host.getBoundingClientRect(), origin), badge })
    onMetrics(metrics)
  }, [shown, selection, primary, measureId, hovered, camera, viewportSize, redraw, nodeOf, onMetrics])

  // Wheel pans, Cmd or Ctrl with the wheel zooms at the pointer; a trackpad pinch arrives as Ctrl with the wheel.
  useEffect(() => {
    const viewport = viewportRef.current
    if (viewport === null) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const origin = viewport.getBoundingClientRect()
      if (event.ctrlKey || event.metaKey) {
        const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.01))
        onCamera((current) => zoomAt(current, factor, { x: event.clientX - origin.left, y: event.clientY - origin.top }))
      } else {
        const [dx, dy] = event.shiftKey && event.deltaX === 0 ? [event.deltaY, 0] : [event.deltaX, event.deltaY]
        onCamera((current) => ({ ...current, x: current.x - dx, y: current.y - dy }))
      }
    }
    viewport.addEventListener('wheel', wheel, { passive: false })
    return () => viewport.removeEventListener('wheel', wheel)
  }, [onCamera])

  // Typing into a layer's words: the drawn element itself takes the text, as plain text.
  useEffect(() => {
    if (editingText === null) return
    const element = nodeOf(editingText)
    if (!(element instanceof HTMLElement)) return
    let done = false
    const finish = (text: string | null) => {
      if (done) return
      done = true
      element.removeAttribute('contenteditable')
      // Drawn again from the stored layers, so nothing the browser typed into the page outlives the edit.
      setRedraw((count) => count + 1)
      onTextDone(editingText, text)
    }
    const key = (event: KeyboardEvent) => {
      event.stopPropagation()
      if (event.key === 'Escape') {
        event.preventDefault()
        finish(null)
      } else if (event.key === 'Enter') {
        event.preventDefault()
        finish(element.textContent ?? '')
      }
    }
    const blur = () => finish(element.textContent ?? '')
    element.setAttribute('contenteditable', 'plaintext-only')
    element.focus()
    const range = document.createRange()
    range.selectNodeContents(element)
    const selected = window.getSelection()
    selected?.removeAllRanges()
    selected?.addRange(range)
    element.addEventListener('keydown', key)
    element.addEventListener('blur', blur)
    return () => {
      element.removeEventListener('keydown', key)
      element.removeEventListener('blur', blur)
      if (!done) element.removeAttribute('contenteditable')
    }
  }, [editingText, nodeOf, onTextDone])

  /** The layer a pointer event is over: the innermost element that draws one. */
  function layerAt(event: Event) {
    const renderer = rendererRef.current
    if (renderer === null) return null
    const ids = event.composedPath().flatMap((target) => renderer.layerIdOf(target) ?? [])
    return ids.find((id) => renderer.nodeOf(id) instanceof Element) ?? null
  }

  const pointIn = (event: { clientX: number; clientY: number }) => {
    const origin = viewportRef.current?.getBoundingClientRect()
    return { x: event.clientX - (origin?.left ?? 0), y: event.clientY - (origin?.top ?? 0) }
  }

  function startResize(event: ReactPointerEvent, handle: Handle) {
    if (primary === null) return
    const node = nodeOf(primary)
    if (!(node instanceof Element)) return
    event.stopPropagation()
    event.preventDefault()
    if (gesturePointer.current !== null) return
    gesturePointer.current = event.pointerId
    viewportRef.current?.setPointerCapture(event.pointerId)
    const metrics = readMetrics(node, camera.zoom)
    gesture.current = { kind: 'resize', id: primary, handle, x: event.clientX, y: event.clientY, width: metrics.width, height: metrics.height, left: metrics.left, top: metrics.top, metrics }
  }

  function pointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const editing = editingText === null ? undefined : nodeOf(editingText)
    // A press inside the words being typed places the caret there.
    if (editing !== undefined && event.nativeEvent.composedPath().includes(editing)) return
    // A field still being typed in takes its value on blur, before the press does anything.
    if (document.activeElement instanceof HTMLElement && document.activeElement !== editing) document.activeElement.blur()
    event.preventDefault()
    if (gesturePointer.current !== null) return
    gesturePointer.current = event.pointerId
    viewportRef.current?.setPointerCapture(event.pointerId)
    if (hand || event.button === 1) {
      gesture.current = { kind: 'pan', x: event.clientX, y: event.clientY, camera }
      setPanning(true)
      return
    }
    if (event.button !== 0) return
    const id = layerAt(event.nativeEvent)
    onSelect(id, event.shiftKey)
    gesture.current = id === null || event.shiftKey ? null : { kind: 'press', id, x: event.clientX, y: event.clientY }
  }

  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (gesturePointer.current !== null && event.pointerId !== gesturePointer.current) return
    const current = gesture.current
    if (current === null) {
      if (!hand && event.buttons === 0) onHover(layerAt(event.nativeEvent))
      return
    }
    const dx = event.clientX - current.x
    const dy = event.clientY - current.y
    if (current.kind === 'pan') {
      onCamera(() => ({ ...current.camera, x: current.camera.x + dx, y: current.camera.y + dy }))
      return
    }
    if (current.kind === 'press') {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      const node = nodeOf(current.id)
      if (!(node instanceof Element)) return
      if (isAbsolute(node)) {
        const metrics = readMetrics(node, camera.zoom)
        const layer = present.tree.layers[current.id]
        const keep = pinnedSize(readStyle(layer?.kind === 'element' ? layer.attrs.style ?? '' : ''), metrics)
        gesture.current = { kind: 'move', id: current.id, x: current.x, y: current.y, left: metrics.left, top: metrics.top, keep }
      } else {
        gesture.current = { kind: 'reorder', id: current.id, x: current.x, y: current.y, index: null }
      }
      pointerMove(event)
      return
    }
    if (current.kind === 'move') {
      const left = Math.round(current.left + dx / camera.zoom)
      const top = Math.round(current.top + dy / camera.zoom)
      onPreview({ ...present, tree: setLayerStyle(present.tree, current.id, { left: `${left}px`, top: `${top}px`, ...current.keep }).tree })
      return
    }
    if (current.kind === 'reorder') {
      const origin = viewportRef.current?.getBoundingClientRect()
      const node = nodeOf(current.id)
      const own = screenBox(node)
      if (origin === undefined || !(node instanceof Element) || own === null) return
      const others = siblingsOf(present.tree, current.id).filter((id) => id !== current.id).map((id) => {
        const sibling = nodeOf(id)
        const box = screenBox(sibling)
        return { rect: box === null ? { left: 0, top: 0, width: 0, height: 0 } : inViewport(box, origin), inFlow: box !== null && !(sibling instanceof Element && isAbsolute(sibling)) }
      })
      const parent = parentLayout(node.parentElement)
      const direction = parent.flex ? parent.direction : getComputedStyle(node).display.startsWith('inline') ? 'row' : 'column'
      const target = dropTarget(others, pointIn(event), direction, parent.flex && getComputedStyle(node.parentElement ?? node).flexDirection.endsWith('reverse'))
      const box = inViewport(own, origin)
      gesture.current = { ...current, index: target.index }
      setDrop({ line: target.line, ghost: { ...box, left: box.left + dx, top: box.top + dy } })
      return
    }
    // Resize: the border box follows the pointer; what CSS stores is that less padding and border on a content box.
    const { metrics, handle } = current
    const zoomed = { x: dx / camera.zoom, y: dy / camera.zoom }
    const east = handle.includes('e')
    const west = handle.includes('w')
    const south = handle.includes('s')
    const north = handle.includes('n')
    const width = Math.max(1, current.width + (east ? zoomed.x : west ? -zoomed.x : 0))
    const height = Math.max(1, current.height + (south ? zoomed.y : north ? -zoomed.y : 0))
    const patch: Record<string, string | null> = {}
    if (east || west) Object.assign(patch, sizePatch('fixed', 'width', metrics.parent, width - metrics.extraX))
    if (north || south) Object.assign(patch, sizePatch('fixed', 'height', metrics.parent, height - metrics.extraY))
    if (metrics.absolute && west) Object.assign(patch, { left: `${Math.round(current.left + current.width - width)}px`, right: null })
    if (metrics.absolute && north) Object.assign(patch, { top: `${Math.round(current.top + current.height - height)}px`, bottom: null })
    onPreview({ ...present, tree: setLayerStyle(present.tree, current.id, patch).tree })
  }

  /** Ends the gesture; `commit` false throws away what it showed, for a cancelled pointer. */
  function endGesture(event: ReactPointerEvent<HTMLDivElement>, commit: boolean) {
    if (event.pointerId !== gesturePointer.current) return
    gesturePointer.current = null
    const current = gesture.current
    gesture.current = null
    setPanning(false)
    if (current === null) return
    if (!commit) {
      setDrop(null)
      onPreview(null)
      return
    }
    if (current.kind === 'move' || current.kind === 'resize') {
      if (preview !== null) onCommit(preview)
      onPreview(null)
    } else if (current.kind === 'reorder') {
      setDrop(null)
      if (current.index !== null && current.index !== siblingsOf(present.tree, current.id).indexOf(current.id)) {
        onCommit({ ...present, tree: moveLayer(present.tree, current.id, current.index) })
      }
    }
  }

  /** The innermost drawn element under a point; for events the stage's pointer capture retargeted to itself. */
  function layerAtPoint(x: number, y: number) {
    const renderer = rendererRef.current
    const hit = hostRef.current?.shadowRoot?.elementsFromPoint(x, y) ?? []
    for (const node of hit) {
      const id = renderer?.layerIdOf(node) ?? null
      if (id !== null && renderer?.nodeOf(id) instanceof Element) return id
    }
    return null
  }

  function doubleClick(event: ReactMouseEvent) {
    const id = layerAtPoint(event.clientX, event.clientY)
    const layer = id === null ? undefined : shown.tree.layers[id]
    if (id === null || layer?.kind !== 'element' || layer.children.length === 0) return
    // Only an element that holds words alone: typing over nested markup would flatten it.
    if (layer.children.every((child) => shown.tree.layers[child]?.kind === 'text')) onEditText(id)
  }

  const { selected, frame, badge } = overlay
  const single = selection.length === 1 && editingText === null && primary !== null && shown.tree.layers[primary]?.kind === 'element' ? selected[0] : undefined
  const transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`

  return (
    <div
      ref={viewportRef}
      className={`relative min-h-0 min-w-0 touch-none overflow-hidden bg-stage outline-none select-none ${hand ? (panning ? 'cursor-grabbing' : 'cursor-grab') : ''}`}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={(event) => endGesture(event, true)}
      onPointerCancel={(event) => endGesture(event, false)}
      onLostPointerCapture={(event) => endGesture(event, false)}
      onPointerLeave={() => onHover(null)}
      onDoubleClick={doubleClick}
      data-canvas-editor-stage=""
    >
      <div className="absolute top-0 left-0 origin-top-left" style={{ transform }}>
        {/* The agent's colours stay as drawn; the hairline keeps a frame the colour of the stage visible. */}
        <div ref={hostRef} className="ring-1 ring-line" style={{ width, height }} />
      </div>
      {/* Above the design, so the hand's cursor wins over the frame's own. */}
      {hand ? <div aria-hidden="true" className="absolute inset-0" /> : null}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        {frame === null ? null : (
          <div className="absolute truncate text-label text-muted" style={{ left: frame.left, top: frame.top - 22, maxWidth: Math.max(80, frame.width) }}>{title}</div>
        )}
        {overlay.hovered === null || gesture.current !== null ? null : (
          <div data-editor-hover="" className="absolute outline-1 outline-busy" style={boxStyle(overlay.hovered)} />
        )}
        {selected.map((box, index) => (
          <div key={index} data-editor-selection="" className="absolute outline-1 outline-busy" style={boxStyle(box)} />
        ))}
        {drop === null ? null : (
          <>
            <div className="absolute bg-busy/10 outline-1 outline-busy/60 outline-dashed" style={boxStyle(drop.ghost)} />
            {drop.line === null ? null : (
              <div
                data-editor-drop=""
                className="absolute rounded-full bg-busy"
                style={drop.line.vertical
                  ? { left: drop.line.x - 1, top: drop.line.y, width: 2, height: drop.line.length }
                  : { left: drop.line.x, top: drop.line.y - 1, width: drop.line.length, height: 2 }}
              />
            )}
          </>
        )}
        {single === undefined || drop !== null ? null : (
          <>
            {HANDLES.map((handle) => (
              <div
                key={handle}
                data-editor-handle={handle}
                onPointerDown={(event) => startResize(event, handle)}
                className={`pointer-events-auto absolute rounded-[2px] border border-busy bg-surface ${handleCursor(handle)}`}
                style={handleStyle(single, handle)}
              />
            ))}
            {badge === null ? null : (
              <div
                data-editor-size=""
                className="absolute rounded-[4px] bg-busy px-1.5 py-px text-meta font-medium whitespace-nowrap text-on-primary tabular-nums"
                style={{ left: single.left + single.width / 2, top: single.top + single.height + 8, transform: 'translateX(-50%)' }}
              >
                {badge}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

const boxStyle = (box: Box) => ({ left: box.left, top: box.top, width: box.width, height: box.height })

function handleStyle(box: Box, handle: Handle) {
  const x = handle.includes('w') ? box.left : handle.includes('e') ? box.left + box.width : box.left + box.width / 2
  const y = handle.includes('n') ? box.top : handle.includes('s') ? box.top + box.height : box.top + box.height / 2
  // Edge handles stand down on a box too small to hold them beside the corners.
  const hidden = handle.length === 1 && (handle === 'n' || handle === 's' ? box.width : box.height) < HANDLE * 4
  return { left: x - HANDLE / 2, top: y - HANDLE / 2, width: HANDLE, height: HANDLE, ...(hidden ? { display: 'none' } : {}) }
}

function handleCursor(handle: Handle) {
  if (handle === 'n' || handle === 's') return 'cursor-ns-resize'
  if (handle === 'e' || handle === 'w') return 'cursor-ew-resize'
  return handle === 'ne' || handle === 'sw' ? 'cursor-nesw-resize' : 'cursor-nwse-resize'
}
