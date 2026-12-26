import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { INSTANT, PICTURE_ZOOM } from '../../motion'
import { useStableCallback } from '../../useStableCallback'
import { doubleClickScale, FIT, naturalScale, panBy, zoomTo, type ZoomMeasure, type ZoomView } from './imageZoom'

/** One press of Cmd+= or Cmd+-. */
const KEY_STEP = 1.25
/** The most one wheel event counts for, so a mouse wheel's notch does not leap where a pinch creeps. */
const WHEEL_CAP = 25

type Change = (view: ZoomView, measure: ZoomMeasure) => ZoomView

/**
 * The viewer's picture, zoomed and panned in place: pinch or Cmd+scroll around the pointer,
 * Cmd+= / Cmd+- / Cmd+0, double click between fit and full size, drag or scroll to pan.
 * The layout stays the fitted one and zoom is a transform on top, clipped to the stage.
 * It owns the zoom, so a parent that keys it by file starts every file at fit.
 */
export function ViewerImage({ src, alt, loading, onFail }: { src: string; alt: string; loading: ReactNode; onFail: (failed: boolean) => void }) {
  const reduce = useReducedMotion() ?? false
  const stageRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const dragFrom = useRef<{ pointer: number; x: number; y: number } | null>(null)
  const [shown, setShown] = useState(false)
  const [dragging, setDragging] = useState(false)
  // `glide` eases a jump (a key, a double click); pinch, scroll and drag follow the hand at once.
  // `own` is the picture's own size relative to fit, for the percentage.
  const [{ zoom, glide, own }, setState] = useState({ zoom: FIT, glide: false, own: 1 })
  const zoomed = zoom.scale > 1
  const percent = Math.round((100 * zoom.scale) / own)

  // Read from the page each time, so a resized window is never measured from memory.
  const measure = (): ZoomMeasure | null => {
    const stage = stageRef.current
    const image = imageRef.current
    if (stage === null || image === null || !image.naturalWidth || !image.naturalHeight || !image.offsetWidth || !image.offsetHeight) return null
    const fit = Math.min(1, image.offsetWidth / image.naturalWidth, image.offsetHeight / image.naturalHeight)
    return {
      stage: { width: stage.clientWidth, height: stage.clientHeight },
      picture: { width: image.naturalWidth * fit, height: image.naturalHeight * fit },
      natural: { width: image.naturalWidth, height: image.naturalHeight },
    }
  }

  const change = (next: Change, ease: boolean) => {
    const measured = measure()
    if (measured === null) return
    setState((state) => {
      const view = next(state.zoom, measured)
      const ownScale = naturalScale(measured)
      return view === state.zoom && ownScale === state.own ? state : { zoom: view, glide: ease, own: ownScale }
    })
  }

  /** A pointer position measured from the stage's centre, where the fitted picture's centre sits. */
  const fromCentre = (event: { clientX: number; clientY: number }) => {
    const rect = stageRef.current?.getBoundingClientRect()
    return rect === undefined ? { x: 0, y: 0 } : { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 }
  }

  // The listeners below are attached once, and reach the current render through these.
  const changeNow = useStableCallback(change)
  const pointNow = useStableCallback(fromCentre)

  useEffect(() => {
    const stage = stageRef.current
    if (stage === null) return
    // The arrows and the readout lie over the picture; a pinch that starts on one counts too.
    const area = stage.parentElement ?? stage
    // A trackpad pinch arrives as Ctrl with the wheel. Not a React handler: those cannot stop the page zooming.
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 16 : 1
      if (event.ctrlKey || event.metaKey) {
        const delta = Math.max(-WHEEL_CAP, Math.min(WHEEL_CAP, event.deltaY * unit))
        const point = pointNow(event)
        changeNow((view, measured) => zoomTo(view, view.scale * Math.exp(-delta * 0.01), point, measured), false)
      } else {
        changeNow((view, measured) => panBy(view, -event.deltaX * unit, -event.deltaY * unit, measured), false)
      }
    }
    // On the window, so the keys work wherever focus sits, and so the desktop shell's replayed ones arrive.
    const key = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      const factor = event.key === '=' || event.key === '+' ? KEY_STEP : event.key === '-' || event.key === '_' ? 1 / KEY_STEP : null
      if (factor === null && event.key !== '0') return
      event.preventDefault()
      changeNow((view, measured) => (factor === null ? FIT : zoomTo(view, view.scale * factor, { x: 0, y: 0 }, measured)), true)
    }
    area.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', key)
    // The desktop shell keeps these keys for its own zoom unless the page asks for them. An older shell cannot be asked.
    window.manorDesktop?.claimZoomKeys?.(true)
    // A new window or picture size moves the fit, and with it how far the picture may sit.
    const resize = new ResizeObserver(() => changeNow((view, measured) => panBy(view, 0, 0, measured), false))
    resize.observe(stage)
    if (imageRef.current !== null) resize.observe(imageRef.current)
    return () => {
      area.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', key)
      window.manorDesktop?.claimZoomKeys?.(false)
      resize.disconnect()
    }
  }, [changeNow, pointNow])

  const toggle = (event: MouseEvent) => {
    const point = fromCentre(event)
    change((view, measured) => (view.scale > 1 ? FIT : zoomTo(view, doubleClickScale(measured), point, measured)), true)
  }

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!zoomed || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    dragFrom.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY }
    setDragging(true)
  }
  const drag = (event: PointerEvent) => {
    const from = dragFrom.current
    if (from === null || from.pointer !== event.pointerId) return
    dragFrom.current = { pointer: from.pointer, x: event.clientX, y: event.clientY }
    change((view, measured) => panBy(view, event.clientX - from.x, event.clientY - from.y, measured), false)
  }
  const endDrag = () => {
    dragFrom.current = null
    setDragging(false)
  }

  return (
    <>
      <div
        ref={stageRef}
        data-zoom-stage
        className={`absolute inset-0 flex items-center justify-center overflow-hidden px-16 py-4 select-none ${zoomed ? `touch-none ${dragging ? 'cursor-grabbing' : 'cursor-grab'}` : ''}`}
        onDoubleClick={toggle}
        onPointerDown={startDrag}
        onPointerMove={drag}
        onLostPointerCapture={endDrag}
        // A finger that pans a zoomed picture is not the swipe to the next file.
        onTouchStart={zoomed ? (event) => event.stopPropagation() : undefined}
      >
        {shown ? null : loading}
        {/* Capped by the stage, never upscaled at fit: a small picture blown up reads worse. */}
        <motion.img
          ref={imageRef}
          src={src}
          alt={alt}
          draggable={false}
          className={`max-h-full min-h-0 max-w-full min-w-0 object-contain ${shown ? '' : 'opacity-0'}`}
          initial={false}
          // The corner shrinks as the picture grows, so it reads the same at every zoom.
          animate={{ x: zoom.x, y: zoom.y, scale: zoom.scale, borderRadius: 8 / zoom.scale }}
          transition={glide && !reduce ? PICTURE_ZOOM : INSTANT}
          onLoad={() => setShown(true)}
          onError={() => onFail(true)}
        />
      </div>
      {zoomed ? <ZoomReadout percent={percent} onFit={() => change(() => FIT, true)} /> : null}
    </>
  )
}

function ZoomReadout({ percent, onFit }: { percent: number; onFit: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  // It leaves with the zoom (a press, Cmd+0, a step to the next file). Focus on it would
  // drop out of the viewer and take Escape and the arrows along, so the dialog takes it.
  useLayoutEffect(() => {
    const button = ref.current
    return () => {
      if (button !== null && document.activeElement === button) button.closest<HTMLElement>('[role="dialog"]')?.focus()
    }
  }, [])
  return (
    <button
      ref={ref}
      type="button"
      aria-label={`Zoom ${percent}%, back to fit`}
      title="Zoom to fit"
      className="absolute right-5 bottom-2 cursor-pointer rounded-full border-0 bg-media-scrim px-3 py-1.5 text-on-media [font:inherit] backdrop-blur-md hover:text-on-media/80"
      onClick={onFit}
    >
      <span className="block text-[13px] tabular-nums">{`${percent}%`}</span>
    </button>
  )
}
