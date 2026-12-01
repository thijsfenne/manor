import { CANVAS_DESIGN_LIMITS, designBounds, insertLayer, layerTagKind, layerTitle, moveLayers, parentOf, readStyle, setLayerStyle, siblingsOf, type CanvasLayerTree } from '@manor/canvas'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react'
import { ContextMenu, type ContextMenuItem } from '../../components/ui/ContextMenu'
import { FrameHost } from '../frameBodies'
import { createFrameRenderer } from '../frameRenderer'
import {
  DRAG_THRESHOLD, drawParent, drawnBox, drawnLayer, dropTarget, frameSide, outermost, pinnedSize, pointInParent, readSizeMode, sizePatch,
  type Draft, type DrawTool, type DrawnBox, type EditorFrame, type ParentCandidate, type SizeMode,
} from './editorModel'
import { inViewport, isAbsolute, parentLayout, readMetrics, screenBox, type Box, type LayerMetrics } from './measure'
import { gapsAround, snapMove, snapResize, type Gap, type Guide, type Rect } from './snap'
import type { FitRequest } from './useEditorSession'

/** Where the world sits in the viewport: a frame pixel at (x, y) is drawn at (x * zoom + camera.x, y * zoom + camera.y). */
export type Camera = { x: number; y: number; zoom: number }

export const MIN_ZOOM = 0.05
export const MAX_ZOOM = 8
/** The room zoom to fit leaves around a frame, in screen pixels. */
const FIT_PADDING = 56
const HANDLE = 8

type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

export const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))

/** The camera that shows a whole box of the canvas in a viewport, never larger than twice its size. */
export function fitCamera(box: { x: number; y: number; width: number; height: number }, viewport: { width: number; height: number }): Camera {
  const zoom = clampZoom(Math.min((viewport.width - FIT_PADDING * 2) / box.width, (viewport.height - FIT_PADDING * 2) / box.height, 2))
  return { zoom, x: (viewport.width - box.width * zoom) / 2 - box.x * zoom, y: (viewport.height - box.height * zoom) / 2 - box.y * zoom }
}

/** A camera zoomed by `factor` around a point in the viewport, which stays where it is. */
export function zoomAt(camera: Camera, factor: number, point: { x: number; y: number }): Camera {
  const zoom = clampZoom(camera.zoom * factor)
  const ratio = zoom / camera.zoom
  return { zoom, x: point.x - (point.x - camera.x) * ratio, y: point.y - (point.y - camera.y) * ratio }
}

/** What the stage measured for the inspector and the nudge: the frame itself and each element asked for. */
export type Measured = { frame: LayerMetrics | null; layers: ReadonlyMap<string, LayerMetrics> }

/** Reads layers from the page on demand: each one's metrics and its box in the viewport. A layer that is not drawn is left out. */
export type Measurer = (ids: readonly string[]) => ReadonlyMap<string, { metrics: LayerMetrics; box: Box }>

/**
 * Where layers would stand, in frame pixels from the place an absolutely positioned child of
 * `parent` (null for the roots) is placed from, if they kept their place on screen; read
 * from the page, with each layer's metrics. A layer that is not drawn is left out. `anchor`
 * is the size of that place, inside its border.
 */
export type Placer = (ids: readonly string[], parent: string | null) => {
  /** The parent's padding box, in the coordinates `left` and `top` are given in. */
  parent: Box
  layers: ReadonlyMap<string, { left: number; top: number; metrics: LayerMetrics }>
}

/** What a move or a resize snaps to, read once when it starts: in the viewport's pixels. */
type SnapTargets = { rects: readonly Rect[]; neighbours: readonly Rect[]; container: Rect | null }

/** Where a frame stands on the canvas and how large it is, in canvas pixels. */
export type FrameBox = { x: number; y: number; width: number; height: number }

/** A box drawn on the frame: the tool, the parent it goes into (null for the frame), and whether that parent needs `position: relative` to hold it. */
export type DrawRequest = { tool: DrawTool; parent: string | null; box: DrawnBox; relative: boolean }

/** The parent a press draws into, with what places a point inside it. */
type DrawTarget = { parent: string | null; relative: boolean; rect: { left: number; top: number; clientLeft: number; clientTop: number } }

type Gesture =
  | { kind: 'pan'; x: number; y: number; camera: Camera }
  /** `collapse` for a press on a layer of a selection of several: let go without a drag, it is selected alone. */
  | { kind: 'press'; id: string; x: number; y: number; collapse: boolean }
  | { kind: 'move'; x: number; y: number; layers: readonly { id: string; left: number; top: number; keep: Record<string, string | null> }[]; box: Rect | null; snap: SnapTargets }
  | { kind: 'draw'; tool: DrawTool; x: number; y: number; target: DrawTarget }
  /** The Frame tool pressed beside every frame: a new frame of the design. */
  | { kind: 'frame'; x: number; y: number }
  /** A selected frame dragged by its name or its empty ground; `from` is where it stood, in canvas pixels. */
  | { kind: 'frameMove'; x: number; y: number; id: string; from: FrameBox; snap: readonly Rect[] }
  | { kind: 'frameResize'; x: number; y: number; handle: Handle; from: FrameBox }
  /**
   * A box dragged over empty ground selects what it touches; `inside` when it started on the active frame. `base` is what Shift keeps.
   * `deep`, with Cmd held, takes the innermost layers it touches instead of the frame's top layers.
   */
  | { kind: 'marquee'; x: number; y: number; inside: boolean; base: readonly string[]; deep: boolean }
  /** `ids` take a new place together; `id` is the pressed one of them. */
  | { kind: 'reorder'; id: string; ids: readonly string[]; x: number; y: number; index: number | null }
  | {
    kind: 'resize'; id: string; handle: Handle; x: number; y: number
    width: number; height: number; left: number; top: number; metrics: LayerMetrics
    box: Rect; snap: SnapTargets
  }

interface EditorStageProps {
  /** The active frame as it stands in the history; its title and size are drawn too. */
  present: EditorFrame
  /** What a drag, a resize or a draw shows before it is let go; drawn instead of `present`. */
  preview: Draft | null
  /** The design's canvas colour behind the frames; undefined shows the app's own canvas. */
  background?: string | undefined
  /** The design's other frames, drawn where they stand; a press on one selects it. */
  others: readonly EditorFrame[]
  /** The active frame itself is selected: it shows handles and its size, and a drag on its empty ground moves it. */
  frameSelected: boolean
  /** Selects a frame itself, making it the active one. */
  onSelectFrame: (id: string) => void
  /** Where the active frame now stands and how large it is, after a move or a resize. */
  onPlaceFrame: (box: FrameBox) => void
  /** A whole new selection of the active frame's layers, as a dragged box makes it. */
  onSelectMany: (frameId: string, ids: readonly string[]) => void
  /** A new frame drawn beside the others, in canvas pixels. */
  onAddFrame: (box: { x: number; y: number; width: number; height: number }) => void
  selection: readonly string[]
  hovered: string | null
  /** The hand pans whatever is pressed; the space bar lends it for as long as it is held. */
  hand: boolean
  /** The tool a press on the frame draws with, or null to select and move. */
  draw: DrawTool | null
  onDraw: (request: DrawRequest) => void
  camera: Camera
  onCamera: (change: (camera: Camera) => Camera) => void
  /** A press on a layer, or null for one beside every frame. `additive` with Shift. */
  onSelect: (id: string | null, additive: boolean) => void
  onHover: (id: string | null) => void
  onPreview: (draft: Draft | null) => void
  onCommit: (draft: Draft) => void
  /** The elements the inspector shows, measured after every change with the frame itself. */
  measureIds: readonly string[]
  onMetrics: (measured: Measured) => void
  /** The element whose words are being typed into, or null. */
  editingText: string | null
  onEditText: (id: string) => void
  /** The typed words of the edited element, or null when the edit was called off. */
  onTextDone: (id: string, text: string | null) => void
  /** A new id when the parent asks for zoom to fit, on every frame or on the selection. */
  fitRequest: FitRequest
  /** Filled in by the stage: its viewport size. */
  viewport: MutableRefObject<{ width: number; height: number }>
  /** Filled in by the stage: reads layers from the page for commands such as group and auto layout. */
  measurer: MutableRefObject<Measurer | null>
  /** Filled in by the stage: where layers would stand in another parent, for a move in the layers list. */
  placer: MutableRefObject<Placer | null>
  /** Layers the canvas passes over, hidden or locked by themselves or through a layer that holds them. */
  inert: ReadonlySet<string>
}

/**
 * The editor's middle: every frame of the design drawn at the camera's zoom where it stands
 * on the canvas. Only the active frame takes presses on its layers, with the selection, its
 * handles and its size drawn above it in screen pixels, so they read the same at any zoom.
 * Nothing in the design acts: a press selects, a drag moves or reorders, a double click on
 * words types into them. With a drawing tool a press on the frame draws a box instead.
 */
export function EditorStage(props: EditorStageProps) {
  const { present, preview, background, others, frameSelected, onSelectFrame, onPlaceFrame, onSelectMany, onAddFrame, selection, hovered, hand, draw, onDraw, camera, onCamera, onSelect, onHover, onPreview, onCommit, measureIds, onMetrics, editingText, onEditText, onTextDone, fitRequest, viewport, measurer, placer, inert } = props
  const shown = preview ?? present
  const { width, height } = shown
  const viewportRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const rendererRef = useRef<ReturnType<typeof createFrameRenderer> | null>(null)
  const gesture = useRef<Gesture | null>(null)
  /** The pointer the gesture belongs to; a second finger or pen neither starts nor ends it. */
  const gesturePointer = useRef<number | null>(null)
  /** What a frame drag or a box drag has reached, read when it is let go. */
  const reached = useRef<{ frame: FrameBox | null; marquee: boolean }>({ frame: null, marquee: false })
  const [panning, setPanning] = useState(false)
  const [drop, setDrop] = useState<{ line: { x: number; y: number; length: number; vertical: boolean } | null; ghosts: readonly Box[] } | null>(null)
  /** The box being drawn, in the viewport's pixels. */
  const [drawing, setDrawing] = useState<Box | null>(null)
  /** The box dragged over empty ground to select, in the viewport's pixels. */
  const [marquee, setMarquee] = useState<Box | null>(null)
  /** Where the active frame stands while it is dragged by its name or resized from its west or north side. */
  const [placing, setPlacing] = useState<{ id: string; x: number; y: number } | null>(null)
  const [overlay, setOverlay] = useState<{ selected: Box[]; hovered: Box | null; badge: string | null }>({ selected: [], hovered: null, badge: null })
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 })
  /** Bumped to draw the stored layers again over what a called off text edit left in the page. */
  const [redraw, setRedraw] = useState(0)
  /** What a move or a resize snapped to, and the distances around the moved box. */
  const [guides, setGuides] = useState<{ lines: readonly Guide[]; gaps: readonly Gap[] } | null>(null)
  /** The layers under a right click, offered to select, at the pointer. */
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null)

  const nodeOf = useCallback((id: string) => rendererRef.current?.nodeOf(id), [])

  useLayoutEffect(() => {
    const host = hostRef.current
    if (host === null) return
    rendererRef.current ??= createFrameRenderer(host.shadowRoot ?? host.attachShadow({ mode: 'open' }))
    rendererRef.current.render(shown)
  }, [shown, redraw])

  useLayoutEffect(() => {
    const element = viewportRef.current
    if (element === null) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const size = { width: entry.contentRect.width, height: entry.contentRect.height }
      viewport.current = size
      setViewportSize(size)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [viewport])

  const primary = selection.at(-1) ?? null

  // Zoom to fit every frame on the first measured size and whenever the parent asks again;
  // to the selection's boxes when it asks for those.
  const bounds = designBounds([shown.width === present.width && shown.height === present.height ? present : { ...present, width, height }, ...others])
  const fitted = useRef(-1)
  useLayoutEffect(() => {
    if (viewportSize.width === 0 || fitted.current === fitRequest.id || bounds === null) return
    fitted.current = fitRequest.id
    const origin = viewportRef.current?.getBoundingClientRect()
    const boxes = fitRequest.to === 'selection' && origin !== undefined
      ? selection.flatMap((id) => {
        const box = screenBox(nodeOf(id))
        return box === null ? [] : [inViewport(box, origin)]
      })
      : []
    if (boxes.length === 0) {
      onCamera(() => fitCamera(bounds, viewportSize))
      return
    }
    const left = Math.min(...boxes.map((box) => box.left))
    const top = Math.min(...boxes.map((box) => box.top))
    const right = Math.max(...boxes.map((box) => box.left + box.width))
    const bottom = Math.max(...boxes.map((box) => box.top + box.height))
    onCamera((current) => fitCamera({
      x: (left - current.x) / current.zoom,
      y: (top - current.y) / current.zoom,
      width: Math.max(1, (right - left) / current.zoom),
      height: Math.max(1, (bottom - top) / current.zoom),
    }, viewportSize))
  }, [fitRequest, viewportSize, bounds, onCamera, selection, nodeOf])

  // Commands that need boxes from the page read them through this, at the zoom drawn now.
  useEffect(() => {
    measurer.current = (ids) => {
      const origin = viewportRef.current?.getBoundingClientRect()
      const read = new Map<string, { metrics: LayerMetrics; box: Box }>()
      if (origin === undefined) return read
      for (const id of ids) {
        const node = nodeOf(id)
        if (node instanceof Element) read.set(id, { metrics: readMetrics(node, camera.zoom), box: inViewport(node.getBoundingClientRect(), origin) })
      }
      return read
    }
    return () => {
      measurer.current = null
    }
  }, [measurer, nodeOf, camera.zoom])

  useEffect(() => {
    placer.current = (ids, parent) => {
      const placed = new Map<string, { left: number; top: number; metrics: LayerMetrics }>()
      const anchor = anchorOf(parent === null ? null : nodeOf(parent), hostRef.current)
      if (anchor === null) return { parent: { left: 0, top: 0, width: 0, height: 0 }, layers: placed }
      const from = anchor.getBoundingClientRect()
      const holder = parent === null ? anchor : nodeOf(parent)
      const held = holder instanceof Element ? holder : anchor
      const around = held.getBoundingClientRect()
      for (const id of ids) {
        const node = nodeOf(id)
        if (!(node instanceof Element)) continue
        const box = node.getBoundingClientRect()
        const style = getComputedStyle(node)
        placed.set(id, {
          left: Math.round((box.left - from.left) / camera.zoom - anchor.clientLeft - (Number.parseFloat(style.marginLeft) || 0)),
          top: Math.round((box.top - from.top) / camera.zoom - anchor.clientTop - (Number.parseFloat(style.marginTop) || 0)),
          metrics: readMetrics(node, camera.zoom),
        })
      }
      return {
        parent: {
          left: (around.left - from.left) / camera.zoom - anchor.clientLeft + held.clientLeft,
          top: (around.top - from.top) / camera.zoom - anchor.clientTop + held.clientTop,
          width: held.clientWidth,
          height: held.clientHeight,
        },
        layers: placed,
      }
    }
    return () => {
      placer.current = null
    }
  }, [placer, nodeOf, camera.zoom])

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
    const frameNode = host.shadowRoot?.lastElementChild
    const layers = new Map<string, LayerMetrics>()
    for (const id of measureIds) {
      const node = nodeOf(id)
      if (node instanceof Element) layers.set(id, readMetrics(node, camera.zoom))
    }
    const metrics = selection.length === 1 && primary !== null ? layers.get(primary) : undefined
    let badge: string | null = null
    if (metrics !== undefined && primary !== null) {
      const layer = shown.tree.layers[primary]
      const style = layer?.kind === 'element' ? layer.attrs.style ?? '' : ''
      const label = (mode: SizeMode, size: number) => `${mode === 'fixed' ? '' : mode === 'fit' ? 'Hug ' : 'Fill '}${Math.round(size)}`
      badge = `${label(readSizeMode(style, 'width', metrics.parent, metrics.block), metrics.width)} × ${label(readSizeMode(style, 'height', metrics.parent, metrics.block), metrics.height)}`
    }
    setOverlay({ selected, hovered: hovered === null || selection.includes(hovered) ? null : boxOf(hovered), badge })
    onMetrics({ frame: frameNode instanceof Element ? readMetrics(frameNode, camera.zoom) : null, layers })
  }, [shown, selection, primary, measureIds, hovered, camera, viewportSize, redraw, nodeOf, onMetrics])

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
      // Typing past the edge of a layer that clips scrolls it to keep the caret in view. A frame
      // stands still, so every layer around the words goes back to where it is drawn.
      // The stage is in that line too: it moves by its camera and never by a scroll of its own.
      for (let node: Element | null = element; node !== null; node = node.parentElement ?? hostOf(node)) {
        node.scrollTo(0, 0)
        if (node === viewportRef.current) break
      }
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
    element.focus({ preventScroll: true })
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

  /**
   * The layers under a screen point that the canvas may pick, from the frame's top layer down
   * to the innermost element: hidden and locked layers are passed over, so a press goes
   * through them to what lies beneath.
   */
  function chainAt(x: number, y: number) {
    const renderer = rendererRef.current
    const hit = hostRef.current?.shadowRoot?.elementsFromPoint(x, y) ?? []
    for (const node of hit) {
      const id = renderer?.layerIdOf(node) ?? null
      if (id === null || inert.has(id) || !(renderer?.nodeOf(id) instanceof Element)) continue
      const chain = [id]
      for (let above = parentOf(present.tree, id); above !== null; above = parentOf(present.tree, above)) chain.unshift(above)
      return chain
    }
    return []
  }

  /**
   * The layer a press at a point selects. With Cmd (Ctrl elsewhere) the innermost one; else
   * the frame's top layer under the point, or, once a layer inside another is selected, the
   * layer at that same depth, so a click among siblings stays among them and a click inside
   * a selected layer keeps it.
   */
  function pickAt(x: number, y: number, deep: boolean) {
    const chain = chainAt(x, y)
    if (chain.length === 0) return null
    if (deep) return chain.at(-1) ?? null
    let depth = 0
    for (const id of selection) {
      const parent = Object.hasOwn(present.tree.layers, id) ? parentOf(present.tree, id) : undefined
      const at = parent === null ? 0 : parent === undefined ? -1 : chain.indexOf(parent) + 1
      if (at > depth && at < chain.length) depth = at
    }
    return chain[depth] ?? null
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
    const origin = viewportRef.current?.getBoundingClientRect()
    const box = origin === undefined ? node.getBoundingClientRect() : inViewport(node.getBoundingClientRect(), origin)
    gesture.current = {
      kind: 'resize', id: primary, handle, x: event.clientX, y: event.clientY, width: metrics.width, height: metrics.height, left: metrics.left, top: metrics.top, metrics,
      box, snap: snapTargets([primary]),
    }
  }

  /** A frame pressed by its name, its empty ground or, beside the active one, anywhere: it is selected, and a drag moves it. */
  function startFrameMove(event: { clientX: number; clientY: number }, frame: EditorFrame) {
    if (frame.id !== present.id || !frameSelected) onSelectFrame(frame.id)
    const view = (each: FrameBox): Rect => ({ left: each.x * camera.zoom + camera.x, top: each.y * camera.zoom + camera.y, width: each.width * camera.zoom, height: each.height * camera.zoom })
    reached.current = { frame: null, marquee: false }
    gesture.current = {
      kind: 'frameMove', x: event.clientX, y: event.clientY, id: frame.id,
      from: { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
      snap: [present, ...others].filter((each) => each.id !== frame.id).map(view),
    }
  }

  function startFrameResize(event: ReactPointerEvent, handle: Handle) {
    event.stopPropagation()
    event.preventDefault()
    if (gesturePointer.current !== null) return
    gesturePointer.current = event.pointerId
    viewportRef.current?.setPointerCapture(event.pointerId)
    reached.current = { frame: null, marquee: false }
    gesture.current = { kind: 'frameResize', x: event.clientX, y: event.clientY, handle, from: { x: present.x, y: present.y, width: present.width, height: present.height } }
  }

  /**
   * What layers that move or resize snap to: the layers beside them, the layer that holds
   * them, the active frame and the design's other frames, all as they stand when the
   * gesture starts. The neighbours and the holder also give the distances shown.
   */
  function snapTargets(ids: readonly string[]): SnapTargets {
    const origin = viewportRef.current?.getBoundingClientRect()
    const host = hostRef.current
    const [first] = ids
    if (origin === undefined || host === null || first === undefined) return { rects: [], neighbours: [], container: null }
    const moving = new Set(ids)
    const view = (node: Node | undefined | null) => {
      const box = node instanceof Element ? node.getBoundingClientRect() : null
      return box === null ? null : inViewport(box, origin)
    }
    const neighbours = siblingsOf(present.tree, first).filter((id) => !moving.has(id)).flatMap((id) => view(nodeOf(id)) ?? [])
    const parent = parentOf(present.tree, first)
    const frame = view(host)
    const container = parent === null ? frame : view(nodeOf(parent))
    const frames = viewportRef.current === null ? [] : Array.from(viewportRef.current.querySelectorAll('[data-editor-frame]')).flatMap((node) => (node === host ? [] : view(node) ?? []))
    return { rects: [...neighbours, ...(container === null ? [] : [container]), ...(frame === null || frame === container ? [] : [frame]), ...frames], neighbours, container }
  }

  /** Snapping is on unless Cmd (Ctrl elsewhere) is held during the gesture. */
  const snapping = (event: { metaKey: boolean; ctrlKey: boolean }) => !event.metaKey && !event.ctrlKey

  function pointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const editing = editingText === null ? undefined : nodeOf(editingText)
    // A press inside the words being typed places the caret there.
    if (editing !== undefined && event.nativeEvent.composedPath().includes(editing)) return
    // A field still being typed in takes its value on blur, before the press does anything.
    if (document.activeElement instanceof HTMLElement && document.activeElement !== editing) document.activeElement.blur()
    event.preventDefault()
    // The keys follow the press: the stage takes focus, so the editor's keys reach it beside the chat too.
    viewportRef.current?.focus({ preventScroll: true })
    if (gesturePointer.current !== null) return
    gesturePointer.current = event.pointerId
    viewportRef.current?.setPointerCapture(event.pointerId)
    if (hand || event.button === 1) {
      gesture.current = { kind: 'pan', x: event.clientX, y: event.clientY, camera }
      setPanning(true)
      return
    }
    if (event.button !== 0) return
    const base = event.shiftKey ? selection : []
    // A frame's name above it selects the frame and drags it.
    const label = event.target instanceof Element ? event.target.closest('[data-frame-label]')?.getAttribute('data-frame-label') : null
    const labelled = label === null || label === undefined ? undefined : [present, ...others].find((frame) => frame.id === label)
    if (labelled !== undefined) {
      startFrameMove(event, labelled)
      return
    }
    // Beside the active frame a press selects the frame under it, or with the Frame tool draws
    // a new frame there; on empty ground a drag selects with a box, a click lets go.
    if (!inActiveFrame(event.clientX, event.clientY)) {
      const other = otherFrameAt(event.clientX, event.clientY)
      if (other !== undefined) startFrameMove(event, other)
      else if (draw === 'frame') gesture.current = { kind: 'frame', x: event.clientX, y: event.clientY }
      else gesture.current = { kind: 'marquee', x: event.clientX, y: event.clientY, inside: false, base, deep: event.metaKey || event.ctrlKey }
      reached.current = { frame: null, marquee: false }
      return
    }
    if (draw !== null) {
      const target = drawTarget(event.clientX, event.clientY)
      gesture.current = target === null ? null : { kind: 'draw', tool: draw, x: event.clientX, y: event.clientY, target }
      return
    }
    const deep = event.metaKey || event.ctrlKey
    const id = pickAt(event.clientX, event.clientY, deep)
    // The frame's own ground: a selected frame moves, else a drag selects with a box and a click selects the frame.
    if (id === null) {
      reached.current = { frame: null, marquee: false }
      if (frameSelected && !event.shiftKey && !deep) startFrameMove(event, present)
      else gesture.current = { kind: 'marquee', x: event.clientX, y: event.clientY, inside: true, base, deep }
      return
    }
    // A press on a layer of a selection of several keeps them all, so a drag moves the lot.
    const collapse = id !== null && !event.shiftKey && selection.length > 1 && selection.includes(id)
    if (!collapse) onSelect(id, event.shiftKey)
    gesture.current = id === null || event.shiftKey ? null : { kind: 'press', id, x: event.clientX, y: event.clientY, collapse }
  }

  function inActiveFrame(x: number, y: number) {
    const box = hostRef.current?.getBoundingClientRect()
    return box !== undefined && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
  }

  /** A screen point on the design's canvas, through the camera. */
  function canvasPoint(x: number, y: number) {
    const origin = viewportRef.current?.getBoundingClientRect()
    return { x: (x - (origin?.left ?? 0) - camera.x) / camera.zoom, y: (y - (origin?.top ?? 0) - camera.y) / camera.zoom }
  }

  /** The topmost other frame under a screen point; frames drawn later lie on top. */
  function otherFrameAt(x: number, y: number) {
    const point = canvasPoint(x, y)
    return [...others].reverse().find((frame) => point.x >= frame.x && point.x <= frame.x + frame.width && point.y >= frame.y && point.y <= frame.y + frame.height)
  }

  /**
   * Where a press at a screen point draws: into the innermost container under it, else into
   * the frame, or nowhere for a press beside the frame. A root layer is placed from the frame
   * host, unless the frame's own style positions the element that holds the roots.
   */
  function drawTarget(x: number, y: number): DrawTarget | null {
    const host = hostRef.current
    if (host === null) return null
    const frameBox = host.getBoundingClientRect()
    if (x < frameBox.left || x > frameBox.right || y < frameBox.top || y > frameBox.bottom) return null
    const tree = present.tree
    const chain: ParentCandidate[] = []
    for (let id = layerAtPoint(x, y); id !== null; id = parentOf(tree, id)) {
      const candidate = parentCandidate(tree, id, nodeOf(id))
      if (candidate !== null) chain.push(candidate)
    }
    const parent = drawParent(chain)
    const roots = host.shadowRoot?.lastElementChild
    const node = parent === null ? (roots instanceof HTMLElement && getComputedStyle(roots).position !== 'static' ? roots : host) : nodeOf(parent)
    if (!(node instanceof HTMLElement)) return null
    const box = node.getBoundingClientRect()
    return {
      parent,
      relative: parent !== null && getComputedStyle(node).position === 'static',
      rect: { left: box.left, top: box.top, clientLeft: node.clientLeft, clientTop: node.clientTop },
    }
  }

  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (gesturePointer.current !== null && event.pointerId !== gesturePointer.current) return
    const current = gesture.current
    if (current === null) {
      if (!hand && event.buttons === 0) onHover(pickAt(event.clientX, event.clientY, event.metaKey || event.ctrlKey))
      return
    }
    const dx = event.clientX - current.x
    const dy = event.clientY - current.y
    if (current.kind === 'pan') {
      onCamera(() => ({ ...current.camera, x: current.camera.x + dx, y: current.camera.y + dy }))
      return
    }
    if (current.kind === 'draw') {
      // The layer itself is drawn while the pointer moves, so every tool shows what it makes.
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) {
        onPreview(null)
        return
      }
      const { target } = current
      const from = pointInParent({ x: current.x, y: current.y }, target.rect, camera.zoom)
      const to = pointInParent({ x: event.clientX, y: event.clientY }, target.rect, camera.zoom)
      try {
        const holder = target.parent !== null && target.relative ? setLayerStyle(present.tree, target.parent, { position: 'relative' }).tree : present.tree
        onPreview({ ...present, tree: insertLayer(holder, target.parent, drawnLayer(current.tool, drawnBox(current.tool, from, to, camera.zoom))).tree })
      } catch {
        onPreview(null)
      }
      return
    }
    if (current.kind === 'frameMove') {
      if (reached.current.frame === null && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      const { from } = current
      const raw = { left: from.x * camera.zoom + camera.x + dx, top: from.y * camera.zoom + camera.y + dy, width: from.width * camera.zoom, height: from.height * camera.zoom }
      const snapped = snapping(event) ? snapMove(raw, current.snap) : { dx: 0, dy: 0, guides: [] }
      setGuides({ lines: snapped.guides, gaps: [] })
      const box = { ...from, x: onCanvas(from.x + (dx + snapped.dx) / camera.zoom), y: onCanvas(from.y + (dy + snapped.dy) / camera.zoom) }
      reached.current = { ...reached.current, frame: box }
      setPlacing({ id: current.id, x: box.x, y: box.y })
      return
    }
    if (current.kind === 'frameResize') {
      // The pressed sides follow the pointer; a west or north side moves the frame so the opposite side stays.
      const { from, handle } = current
      const [mx, my] = [dx / camera.zoom, dy / camera.zoom]
      // A west or north side stops at the canvas's reach, where the frame's place would no longer save.
      const { reach } = CANVAS_DESIGN_LIMITS
      const pulledWidth = handle.includes('e') ? frameSide(from.width + mx) : handle.includes('w') ? Math.min(frameSide(from.width - mx), from.x + from.width + reach) : from.width
      const pulledHeight = handle.includes('s') ? frameSide(from.height + my) : handle.includes('n') ? Math.min(frameSide(from.height - my), from.y + from.height + reach) : from.height
      // Shift keeps the frame's shape, as it does for a layer.
      const [keptWidth, keptHeight] = keptRatio(pulledWidth, pulledHeight, from, handle, event.shiftKey)
      const [width, height] = [frameSide(keptWidth), frameSide(keptHeight)]
      const box = { x: handle.includes('w') ? from.x + from.width - width : from.x, y: handle.includes('n') ? from.y + from.height - height : from.y, width, height }
      reached.current = { ...reached.current, frame: box }
      setPlacing({ id: present.id, x: box.x, y: box.y })
      onPreview({ ...present, width, height })
      return
    }
    if (current.kind === 'marquee') {
      const origin = viewportRef.current?.getBoundingClientRect()
      if (origin === undefined || (!reached.current.marquee && Math.hypot(dx, dy) < DRAG_THRESHOLD)) return
      reached.current = { ...reached.current, marquee: true }
      const box = { left: Math.min(current.x, event.clientX) - origin.left, top: Math.min(current.y, event.clientY) - origin.top, width: Math.abs(dx), height: Math.abs(dy) }
      setMarquee(box)
      // The active frame's top layers it touches, or with Cmd the innermost; beside every frame, else the frame it touches.
      const touched = (id: string) => {
        const node = nodeOf(id)
        const layer = node instanceof Element && !inert.has(id) ? node.getBoundingClientRect() : null
        return layer !== null && layer.width + layer.height > 0 && touches(inViewport(layer, origin), box)
      }
      const hits = current.deep ? innermost(present.tree, touched) : present.tree.roots.filter(touched)
      if (hits.length === 0 && !current.inside) {
        const view = (frame: FrameBox) => ({ left: frame.x * camera.zoom + camera.x, top: frame.y * camera.zoom + camera.y, width: frame.width * camera.zoom, height: frame.height * camera.zoom })
        const frame = [present, ...others].find((each) => touches(view(each), box))
        if (frame !== undefined) {
          if (frame.id !== present.id || !frameSelected) onSelectFrame(frame.id)
          return
        }
      }
      const next = [...current.base, ...hits.filter((id) => !current.base.includes(id))]
      if (next.length !== selection.length || next.some((id, index) => selection[index] !== id) || frameSelected) onSelectMany(present.id, next)
      return
    }
    if (current.kind === 'frame') {
      const origin = viewportRef.current?.getBoundingClientRect()
      if (origin === undefined) return
      setDrawing(Math.hypot(dx, dy) < DRAG_THRESHOLD ? null : {
        left: Math.min(current.x, event.clientX) - origin.left,
        top: Math.min(current.y, event.clientY) - origin.top,
        width: Math.abs(dx),
        height: Math.abs(dy),
      })
      return
    }
    if (current.kind === 'press') {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      const node = nodeOf(current.id)
      if (!(node instanceof Element)) return
      if (isAbsolute(node)) {
        // Of several, every one positioned absolutely moves, and one inside another that moves rides along.
        const free = selection.filter((id) => {
          const held = nodeOf(id)
          return held instanceof Element && isAbsolute(held) && !inert.has(id)
        })
        const ids = current.collapse ? outermost(free, (id) => parentOf(present.tree, id)) : [current.id]
        const layers = ids.flatMap((id) => {
          const moved = nodeOf(id)
          if (!(moved instanceof Element)) return []
          const metrics = readMetrics(moved, camera.zoom)
          const layer = present.tree.layers[id]
          return [{ id, left: metrics.left, top: metrics.top, keep: pinnedSize(readStyle(layer?.kind === 'element' ? layer.attrs.style ?? '' : ''), metrics) }]
        })
        const origin = viewportRef.current?.getBoundingClientRect()
        const boxes = origin === undefined ? [] : layers.flatMap(({ id }) => {
          const box = screenBox(nodeOf(id))
          return box === null ? [] : [inViewport(box, origin)]
        })
        const box = boxes.length === 0 ? null : unionOf(boxes)
        gesture.current = { kind: 'move', x: current.x, y: current.y, layers, box, snap: snapTargets(layers.map((layer) => layer.id)) }
      } else {
        // A layer its parent's layout places takes a new place among its siblings. Of several, the
        // selected ones beside it that the layout places too go along, words included; the rest
        // stay where they are. The pressed one leads, so the others are found from it.
        const beside = new Set(siblingsOf(present.tree, current.id))
        const along = current.collapse
          ? selection.filter((id) => {
            const held = nodeOf(id)
            return id !== current.id && beside.has(id) && held !== undefined && !inert.has(id) && !(held instanceof Element && isAbsolute(held))
          })
          : []
        const ids = [current.id, ...along]
        gesture.current = { kind: 'reorder', id: current.id, ids, x: current.x, y: current.y, index: null }
      }
      pointerMove(event)
      return
    }
    if (current.kind === 'move') {
      if (current.layers.length === 0) return
      let [moveX, moveY] = [dx, dy]
      if (current.box !== null) {
        const raw = { ...current.box, left: current.box.left + dx, top: current.box.top + dy }
        const snapped = snapping(event) ? snapMove(raw, current.snap.rects) : { dx: 0, dy: 0, guides: [] }
        moveX += snapped.dx
        moveY += snapped.dy
        const moved = { ...current.box, left: current.box.left + moveX, top: current.box.top + moveY }
        setGuides({ lines: snapped.guides, gaps: gapsAround(moved, current.snap.neighbours, current.snap.container, camera.zoom) })
      }
      const shift = (from: number, by: number) => `${Math.round(from + by / camera.zoom)}px`
      const tree = current.layers.reduce<CanvasLayerTree>(
        (next, layer) => setLayerStyle(next, layer.id, { left: shift(layer.left, moveX), top: shift(layer.top, moveY), ...layer.keep }).tree,
        present.tree,
      )
      onPreview({ ...present, tree })
      return
    }
    if (current.kind === 'reorder') {
      const origin = viewportRef.current?.getBoundingClientRect()
      const node = nodeOf(current.id)
      if (origin === undefined || !(node instanceof Element)) return
      const moving = new Set(current.ids)
      const others = siblingsOf(present.tree, current.id).filter((id) => !moving.has(id)).map((id) => {
        const sibling = nodeOf(id)
        const box = screenBox(sibling)
        return { rect: box === null ? { left: 0, top: 0, width: 0, height: 0 } : inViewport(box, origin), inFlow: box !== null && !(sibling instanceof Element && isAbsolute(sibling)) }
      })
      const parent = parentLayout(node.parentElement)
      const direction = parent.flex ? parent.direction : getComputedStyle(node).display.startsWith('inline') ? 'row' : 'column'
      const target = dropTarget(others, pointIn(event), direction, parent.flex && getComputedStyle(node.parentElement ?? node).flexDirection.endsWith('reverse'))
      const ghosts = current.ids.flatMap((id) => {
        const own = screenBox(nodeOf(id))
        if (own === null) return []
        const box = inViewport(own, origin)
        return [{ ...box, left: box.left + dx, top: box.top + dy }]
      })
      gesture.current = { ...current, index: target.index }
      setDrop({ line: target.line, ghosts })
      return
    }
    // Resize: the border box follows the pointer, snapped by its dragged edges; what CSS
    // stores is that less padding and border on a content box.
    const { metrics, handle, box } = current
    const east = handle.includes('e')
    const west = handle.includes('w')
    const south = handle.includes('s')
    const north = handle.includes('n')
    const right = box.left + box.width + (east ? dx : 0)
    const bottom = box.top + box.height + (south ? dy : 0)
    const raw = { left: box.left + (west ? dx : 0), top: box.top + (north ? dy : 0), width: 0, height: 0 }
    const dragged = { ...raw, width: Math.max(1, right - raw.left), height: Math.max(1, bottom - raw.top) }
    // A layer the layout places keeps its left and top edge, so only a placed layer snaps those.
    const edges = { x: east ? 'right' as const : west && metrics.absolute ? 'left' as const : null, y: south ? 'bottom' as const : north && metrics.absolute ? 'top' as const : null }
    const snapped = snapping(event) ? snapResize(dragged, edges, current.snap.rects) : { rect: dragged, guides: [] }
    setGuides({ lines: snapped.guides, gaps: gapsAround(snapped.rect, current.snap.neighbours, current.snap.container, camera.zoom) })
    const [width, height] = keptRatio(
      Math.max(1, (east || west ? snapped.rect.width : box.width) / camera.zoom),
      Math.max(1, (north || south ? snapped.rect.height : box.height) / camera.zoom),
      { width: box.width / camera.zoom, height: box.height / camera.zoom },
      handle,
      event.shiftKey,
    )
    const patch: Record<string, string | null> = {}
    if (east || west || event.shiftKey) Object.assign(patch, sizePatch('fixed', 'width', metrics.parent, width - metrics.extraX))
    if (north || south || event.shiftKey) Object.assign(patch, sizePatch('fixed', 'height', metrics.parent, height - metrics.extraY))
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
    setGuides(null)
    if (current === null) return
    const { frame: placed, marquee: boxed } = reached.current
    reached.current = { frame: null, marquee: false }
    setPlacing(null)
    setMarquee(null)
    if (!commit) {
      setDrop(null)
      setDrawing(null)
      onPreview(null)
      return
    }
    if (current.kind === 'frameMove' || current.kind === 'frameResize') {
      if (placed !== null) onPlaceFrame(placed)
      onPreview(null)
      return
    }
    if (current.kind === 'marquee') {
      // A click without a drag: on the frame's ground it selects the frame, beside every frame it lets go.
      if (!boxed) {
        if (!current.inside) onSelect(null, current.base.length > 0)
        else if (current.base.length === 0) onSelectFrame(present.id)
      }
      return
    }
    if (current.kind === 'press') {
      if (current.collapse) onSelect(current.id, false)
    } else if (current.kind === 'frame') {
      setDrawing(null)
      const from = canvasPoint(current.x, current.y)
      const box = drawnBox('frame', from, canvasPoint(event.clientX, event.clientY), camera.zoom)
      const { reach } = CANVAS_DESIGN_LIMITS
      const place = (value: number) => Math.max(-reach, Math.min(reach, Math.round(value)))
      onAddFrame({ x: place(box.left), y: place(box.top), width: frameSide(box.width ?? 1), height: frameSide(box.height ?? 1) })
    } else if (current.kind === 'draw') {
      onPreview(null)
      const { target } = current
      const from = pointInParent({ x: current.x, y: current.y }, target.rect, camera.zoom)
      const to = pointInParent({ x: event.clientX, y: event.clientY }, target.rect, camera.zoom)
      onDraw({ tool: current.tool, parent: target.parent, relative: target.relative, box: drawnBox(current.tool, from, to, camera.zoom) })
    } else if (current.kind === 'move' || current.kind === 'resize') {
      if (preview !== null) onCommit(preview)
      onPreview(null)
    } else if (current.kind === 'reorder') {
      setDrop(null)
      const tree = current.index === null ? present.tree : moveLayers(present.tree, current.ids, current.index)
      if (tree !== present.tree) onCommit({ ...present, tree })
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

  /**
   * A double click goes one level deeper into the layer the click selected: the layer under
   * the point inside it is selected, and a layer of words alone is typed into.
   */
  function doubleClick(event: ReactMouseEvent) {
    if (draw !== null || hand) return
    const chain = chainAt(event.clientX, event.clientY)
    const at = primary === null ? -1 : chain.indexOf(primary)
    const id = at === -1 ? pickAt(event.clientX, event.clientY, false) : chain[at]
    const layer = id === null || id === undefined ? undefined : shown.tree.layers[id]
    if (id === null || id === undefined || layer?.kind !== 'element') return
    // Only an element that holds words alone: typing over nested markup would flatten it.
    if (layer.children.length > 0 && layer.children.every((child) => shown.tree.layers[child]?.kind === 'text')) {
      onEditText(id)
      return
    }
    const deeper = chain[chain.indexOf(id) + 1]
    if (deeper !== undefined) onSelect(deeper, false)
  }

  /** A right click lists the layers under the pointer, innermost first, and the frame, to select one. */
  function contextMenu(event: ReactMouseEvent) {
    event.preventDefault()
    if (hand || draw !== null || !inActiveFrame(event.clientX, event.clientY)) return
    const renderer = rendererRef.current
    const ids: string[] = []
    for (const node of hostRef.current?.shadowRoot?.elementsFromPoint(event.clientX, event.clientY) ?? []) {
      const id = renderer?.layerIdOf(node) ?? null
      if (id === null || inert.has(id) || ids.includes(id) || !(renderer?.nodeOf(id) instanceof Element)) continue
      for (let above: string | null = id; above !== null && !ids.includes(above); above = parentOf(present.tree, above)) ids.push(above)
    }
    const items: ContextMenuItem[] = ids.map((id) => ({
      label: layerTitle(present.tree, id),
      checked: selection.length === 1 && selection[0] === id,
      onSelect: () => onSelectMany(present.id, [id]),
    }))
    items.push({ label: present.title, checked: frameSelected, separatorBefore: items.length > 0, onSelect: () => onSelectFrame(present.id) })
    setMenu({ x: event.clientX, y: event.clientY, items })
  }

  const { selected, badge } = overlay
  const at = placing?.id === present.id ? placing : present
  /** Each frame's name above it, in screen pixels; a press on it selects the frame and drags it. */
  const labels = [...others.map((frame) => ({ frame, active: false })), { frame: { ...present, title: shown.title, x: at.x, y: at.y, width, height }, active: true }]
  /** The selected frame's box in the viewport, for its outline, handles and size. */
  const frameBox = frameSelected && draw === null && editingText === null
    ? { left: at.x * camera.zoom + camera.x, top: at.y * camera.zoom + camera.y, width: width * camera.zoom, height: height * camera.zoom }
    : undefined
  const single = selection.length === 1 && draw === null && editingText === null && primary !== null && !inert.has(primary) && shown.tree.layers[primary]?.kind === 'element' ? selected[0] : undefined
  const transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`

  return (
    <div
      ref={viewportRef}
      className={`relative min-h-0 min-w-0 touch-none overflow-hidden bg-stage outline-none select-none ${hand ? (panning ? 'cursor-grabbing' : 'cursor-grab') : ''}`}
      style={background === undefined ? undefined : { backgroundColor: background }}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={(event) => endGesture(event, true)}
      onPointerCancel={(event) => endGesture(event, false)}
      onLostPointerCapture={(event) => endGesture(event, false)}
      onPointerLeave={() => onHover(null)}
      onDoubleClick={doubleClick}
      onContextMenu={contextMenu}
      data-canvas-editor-stage=""
      tabIndex={-1}
    >
      <div className="absolute top-0 left-0 origin-top-left" style={{ transform }}>
        {/* The agent's colours stay as drawn; the hairline keeps a frame the colour of the stage visible. */}
        {others.map((frame) => (
          // Frames keep the app's canvas under them, so a canvas colour never shows through a frame without a fill.
          <div key={frame.id} data-editor-frame={frame.id} className="absolute bg-stage ring-1 ring-line" style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}>
            <FrameHost frame={frame} />
          </div>
        ))}
        <div ref={hostRef} data-editor-frame={present.id} data-editor-active="" className="absolute bg-stage ring-1 ring-line" style={{ left: at.x, top: at.y, width, height }} />
      </div>
      {/* Above the design, so the hand's cursor wins over the frame's own. */}
      {hand ? <div aria-hidden="true" className="absolute inset-0" /> : draw !== null ? <div aria-hidden="true" className="absolute inset-0 cursor-crosshair" /> : null}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        {labels.map(({ frame, active }) => (
          <div
            key={frame.id}
            data-frame-label={frame.id}
            className={`absolute truncate text-label whitespace-nowrap ${hand ? '' : 'pointer-events-auto cursor-default'} ${active && frameBox !== undefined ? 'text-busy' : active ? 'text-text' : 'text-muted'}`}
            style={{
              left: frame.x * camera.zoom + camera.x,
              top: frame.y * camera.zoom + camera.y - 22,
              maxWidth: Math.max(80, frame.width * camera.zoom),
              ...(background === undefined ? {} : { color: labelOn(background, active) }),
            }}
          >
            {frame.title}
          </div>
        ))}
        {frameBox === undefined ? null : (
          <>
            <div data-editor-frame-selection="" className="absolute outline-1 outline-busy" style={boxStyle(frameBox)} />
            {HANDLES.map((handle) => (
              <div
                key={handle}
                data-editor-frame-handle={handle}
                onPointerDown={(event) => startFrameResize(event, handle)}
                className={`pointer-events-auto absolute rounded-[2px] border border-busy bg-surface ${handleCursor(handle)}`}
                style={handleStyle(frameBox, handle)}
              />
            ))}
            <div
              data-editor-size=""
              className="absolute rounded-[4px] bg-busy px-1.5 py-px text-meta font-medium whitespace-nowrap text-on-primary tabular-nums"
              style={{ left: frameBox.left + frameBox.width / 2, top: frameBox.top + frameBox.height + 8, transform: 'translateX(-50%)' }}
            >
              {width} × {height}
            </div>
          </>
        )}
        {marquee === null ? null : <div data-editor-marquee="" className="absolute bg-busy/10 outline-1 outline-busy" style={boxStyle(marquee)} />}
        {overlay.hovered === null || gesture.current !== null ? null : (
          <div data-editor-hover="" className="absolute outline-1 outline-busy" style={boxStyle(overlay.hovered)} />
        )}
        {selected.map((box, index) => (
          <div key={index} data-editor-selection="" className="absolute outline-1 outline-busy" style={boxStyle(box)} />
        ))}
        {drawing === null ? null : <div data-editor-drawing="" className="absolute bg-busy/10 outline-1 outline-busy" style={boxStyle(drawing)} />}
        {drop === null ? null : (
          <>
            {drop.ghosts.map((ghost, place) => (
              <div key={place} className="absolute bg-busy/10 outline-1 outline-busy/60 outline-dashed" style={boxStyle(ghost)} />
            ))}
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
        {guides === null ? null : (
          <>
            {guides.lines.map((line) => (
              <div
                key={`${line.axis}:${line.at}`}
                data-editor-guide={line.axis}
                className="absolute bg-danger"
                style={line.axis === 'x'
                  ? { left: line.at - 0.5, top: line.from, width: 1, height: line.to - line.from }
                  : { left: line.from, top: line.at - 0.5, width: line.to - line.from, height: 1 }}
              />
            ))}
            {guides.gaps.map((gap) => (
              <GapMark key={`${gap.axis}:${gap.from}:${gap.at}`} gap={gap} />
            ))}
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
      {menu === null ? null : <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  )
}

/** A distance between a moved box and what is beside it: a thin line with its length in frame pixels. */
function GapMark({ gap }: { gap: Gap }) {
  const length = gap.to - gap.from
  const across = gap.axis === 'x'
  return (
    <div data-editor-gap="" className="absolute" style={across ? { left: gap.from, top: gap.at, width: length, height: 0 } : { left: gap.at, top: gap.from, width: 0, height: length }}>
      <div className="absolute bg-danger" style={across ? { left: 0, right: 0, top: -0.5, height: 1 } : { top: 0, bottom: 0, left: -0.5, width: 1 }} />
      <span
        className="absolute rounded-[4px] bg-danger px-1 py-px text-meta font-medium whitespace-nowrap text-on-primary tabular-nums"
        style={{ left: across ? '50%' : 6, top: across ? 6 : '50%', transform: across ? 'translateX(-50%)' : 'translateY(-50%)' }}
      >
        {gap.value}
      </span>
    </div>
  )
}

/** Whether two boxes overlap, edges included, as a dragged selection box takes what it touches. */
function touches(a: Rect, b: Rect) {
  return a.left <= b.left + b.width && b.left <= a.left + a.width && a.top <= b.top + b.height && b.top <= a.top + a.height
}

/** A frame's place on the canvas, whole pixels within the canvas's reach. */
function onCanvas(value: number) {
  const { reach } = CANVAS_DESIGN_LIMITS
  return Math.max(-reach, Math.min(reach, Math.round(value)))
}

/** The box around several boxes. */
function unionOf(boxes: readonly Rect[]): Rect {
  const left = Math.min(...boxes.map((box) => box.left))
  const top = Math.min(...boxes.map((box) => box.top))
  return { left, top, width: Math.max(...boxes.map((box) => box.left + box.width)) - left, height: Math.max(...boxes.map((box) => box.top + box.height)) - top }
}

/** Tags a drawn box never goes into: a picture, a line, a break and the parts of a table that hold only rows and cells. */
const NO_CHILDREN = new Set(['img', 'br', 'hr', 'table', 'thead', 'tbody', 'tfoot', 'tr'])

/**
 * Whether an element holds a layer that is positioned from further out. Drawing into a static
 * box makes it the place its children are positioned from, which would move such a layer, so
 * a box like that takes no drawn layer and the next one out is tried.
 */
function anchorsOutside(node: Element) {
  return Array.from(node.querySelectorAll('*')).some((inner) =>
    inner instanceof HTMLElement && getComputedStyle(inner).position === 'absolute' && inner.offsetParent !== null && !node.contains(inner.offsetParent))
}

/** A layer on the way from the press point outwards, read from the page; null for one that is not drawn. */
function parentCandidate(tree: CanvasLayerTree, id: string, node: Node | undefined): ParentCandidate | null {
  const layer = tree.layers[id]
  if (layer === undefined || !(node instanceof Element)) return null
  if (layer.kind === 'text') return { id, holder: false, clips: false, layout: false, elementChild: false, onlyText: false }
  const style = getComputedStyle(node)
  const kinds = layer.children.map((child) => tree.layers[child]?.kind)
  return {
    id,
    holder: layerTagKind(layer.tag) === 'html' && !NO_CHILDREN.has(layer.tag) && !(style.position === 'static' && anchorsOutside(node)),
    clips: style.overflowX !== 'visible' || style.overflowY !== 'visible',
    layout: /(^|-)(flex|grid)$/.test(style.display),
    elementChild: kinds.includes('element'),
    onlyText: kinds.length > 0 && kinds.every((kind) => kind === 'text'),
  }
}

/**
 * A frame name's colour over a canvas colour the user picked, the selected frame's too, since
 * the selection colour may be the canvas colour: that colour mixed toward black or white,
 * whichever stands further from it, firmer for the active frame.
 */
export function labelOn(background: string, active: boolean) {
  const value = Number.parseInt(background.slice(1), 16)
  const linear = (channel: number) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * linear(value >> 16) + 0.7152 * linear((value >> 8) & 255) + 0.0722 * linear(value & 255)
  // Below this luminance white contrasts more than black does.
  return `color-mix(in srgb, ${background}, ${luminance < 0.179 ? 'white' : 'black'} ${active ? 95 : 75}%)`
}

/**
 * The size a resize reaches; with Shift held, the size keeps the proportion it started with:
 * a side handle carries the other side along, a corner follows the side dragged furthest.
 */
export function keptRatio(width: number, height: number, from: { width: number; height: number }, handle: string, keep: boolean): [number, number] {
  if (!keep || from.width <= 0 || from.height <= 0) return [width, height]
  const ratio = from.width / from.height
  const byWidth = handle === 'e' || handle === 'w' || (handle.length === 2 && Math.abs(width / from.width - 1) >= Math.abs(height / from.height - 1))
  return byWidth ? [width, Math.max(1, width / ratio)] : [Math.max(1, height * ratio), height]
}

/** The innermost layers that `touched` takes: those it takes of which it takes no layer inside. */
function innermost(tree: CanvasLayerTree, touched: (id: string) => boolean) {
  const found: string[] = []
  const visit = (ids: readonly string[]): boolean => {
    let any = false
    for (const id of ids) {
      const layer = tree.layers[id]
      if (layer?.kind !== 'element') continue
      if (visit(layer.children)) any = true
      else if (touched(id)) {
        found.push(id)
        any = true
      }
    }
    return any
  }
  visit(tree.roots)
  return found
}

/**
 * The element an absolutely positioned child of `node` is placed from: the nearest positioned
 * one from `node` out, the frame host at the latest. A null `node` stands for the roots,
 * which the frame's own body holds.
 */
function anchorOf(node: Node | undefined | null, host: HTMLElement | null) {
  if (host === null) return null
  let at: Element | null = node instanceof Element ? node : host.shadowRoot?.lastElementChild ?? host
  for (; at !== null && at !== host; at = at.parentElement ?? hostOf(at)) if (getComputedStyle(at).position !== 'static') return at
  return host
}

/** The element a shadow tree hangs from, for a node at the top of one. */
function hostOf(node: Element) {
  const root = node.getRootNode()
  return root instanceof ShadowRoot ? root.host : null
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
