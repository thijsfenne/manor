import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties } from 'react'
import { ArrowLeft01Icon, Cancel01Icon, Delete02Icon, PaintBoardIcon, PencilEdit02Icon, PlusSignIcon, RedoIcon, UndoIcon } from '@hugeicons/core-free-icons'
import { nameLayer } from '@manor/canvas'
import type { CanvasFrame, CanvasFrameSummary, LayerQuote } from '@manor/contracts'
import { ConfirmModal } from '../components/Confirm'
import { EmptyState } from '../components/ui/EmptyState'
import { IconButton } from '../components/ui/IconButton'
import { DOCK_PANEL_SHELL, dockPanelLayoutClass } from '../components/ui/dockPanel'
import { toast } from '../notices'
import type { RequestEvents } from '../useRequest'
import type { CanvasHandEditRequest } from '../useWorkspace'
import { CanvasFrameView } from './CanvasFrameView'
import { FrameEditorHost } from './FrameEditorHost'
import { canvasRequest } from './canvasRequest'
import { FramePreview, useFrameBodies, useFrameTree, type FrameBodies } from './frameBodies'

/** A frame named together with the chat it was picked in, so another chat in the same panel starts clean. */
type Picked = { chatId: string; frameId: string }

/** One frame on its own, scaled down to the column and never above its own size. */
function CanvasFrameDetail({ frame, held, available, pointedId, onPoint, onBack, onStep, onEdit, onRemove, connected }: {
  frame: CanvasFrameSummary
  /** The newest answer this client holds: a body that may be a revision behind, null for an unreadable frame, undefined before the first answer. */
  held: CanvasFrame | null | undefined
  available: number
  /** The layer of this frame the user last pressed, outlined until another one is. */
  pointedId: string | null
  /** A press on a layer with the quote for it, or null for a press on no layer. */
  onPoint: (quote: LayerQuote | null) => void
  onBack: () => void
  onStep: (direction: 'undo' | 'redo') => void
  onEdit: () => void
  onRemove: () => void
  /** Off the server nothing can be sent, so Undo, Redo, Edit and Remove wait. */
  connected: boolean
}) {
  const titleId = useId()
  const tree = useFrameTree(held)
  const scale = available > 0 ? Math.min(1, available / frame.width) : 0
  const point = (layerId: string | null) => {
    // Between a new listing and its body the frame still shows the version before; a press then would quote that one.
    if (held?.revision !== frame.revision) return
    const name = layerId === null || !tree ? undefined : nameLayer(tree, layerId)
    onPoint(layerId === null || name === undefined ? null : { frameId: frame.id, layerId, frameTitle: frame.title.slice(0, 200), ...name })
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <IconButton icon={ArrowLeft01Icon} iconSize={14} size={24} label="All frames" className="-ml-1 shrink-0" onClick={onBack} />
        <span id={titleId} className="min-w-0 truncate text-label font-medium text-text">{frame.title}</span>
        <span className="shrink-0 text-label text-dim">{frame.width} × {frame.height}</span>
        <div className="ml-auto flex shrink-0 gap-0.5">
          {/* Undo and Redo only once a frame has a second version. */}
          {frame.undo || frame.redo ? (
            <>
              <IconButton icon={UndoIcon} iconSize={14} size={24} label="Undo" aria-describedby={titleId} disabled={!connected || !frame.undo} onClick={() => onStep('undo')} />
              <IconButton icon={RedoIcon} iconSize={14} size={24} label="Redo" aria-describedby={titleId} disabled={!connected || !frame.redo} onClick={() => onStep('redo')} />
            </>
          ) : null}
          {/* The editor opens once the listed revision's body is here; an unreadable frame has nothing to edit. */}
          <IconButton icon={PencilEdit02Icon} iconSize={14} size={24} label="Edit" aria-describedby={titleId} disabled={!connected || held === null || tree === null} onClick={onEdit} />
          <IconButton icon={Delete02Icon} iconSize={14} size={24} label="Remove frame" aria-describedby={titleId} disabled={!connected} onClick={onRemove} />
        </div>
      </div>
      {/* The agent's colours stay as drawn; the surface and hairline keep a white or a dark frame visible in either theme. */}
      <div className="relative overflow-hidden bg-surface-2 ring-1 ring-line" style={{ width: frame.width * scale, height: frame.height * scale }}>
        {held === undefined || tree === undefined ? null : held === null || tree === null ? (
          <p className="m-0 px-3 py-2 text-label text-dim">This frame could not be drawn.</p>
        ) : (
          <div className="origin-top-left" style={{ transform: `scale(${scale})` }}>
            <CanvasFrameView frame={{ width: frame.width, height: frame.height, style: held.style, tree }} selectedId={pointedId} onSelect={point} scale={scale} />
          </div>
        )}
      </div>
    </div>
  )
}

interface CanvasPanelProps {
  chatId: string
  /** This chat's frames, oldest first, as the server lists them. */
  frames: readonly CanvasFrameSummary[]
  /** Every body this client holds, keyed by frame id. */
  bodies: FrameBodies
  connected: boolean
  /** Asks for one frame's body; the answer lands in `bodies`. */
  onAsk: (chatId: string | null, frameId: string) => boolean
  /** Undo or Redo of one frame. Nothing changes here until the pushed list moves the frame. */
  onStep: (chatId: string | null, frameId: string, direction: 'undo' | 'redo') => void
  /** Makes an empty frame in this chat; the new frame's id comes on `requestEvents` under the request id. */
  onCreate: (chatId: string, requestId: string) => boolean
  /** Removes one frame; the pushed list then leaves it out. */
  onRemove: (chatId: string, frameId: string) => boolean
  /** A layer the user pressed, to be quoted in this chat's composer. */
  onPoint: (quote: LayerQuote) => void
  /** Stores a frame edited by hand; the answer comes on `requestEvents` under the request id. */
  onSave: (edit: CanvasHandEditRequest, requestId: string) => boolean
  requestEvents: RequestEvents
  width: number
  overlay?: boolean
  revealed?: boolean
  resizing: boolean
  resizeProps: ComponentPropsWithoutRef<'div'>
  onClose: () => void
}

/**
 * This chat's design frames, newest first, and one of them on its own once it is picked.
 * The list is pushed after every canvas write and every Undo or Redo; the bodies of all
 * the chat's frames are kept, one request at a time, see `useFrameBodies`.
 */
export function CanvasPanel({ chatId, frames, bodies, connected, onAsk, onStep, onCreate, onRemove, onPoint, onSave, requestEvents, width, overlay = false, revealed = true, resizing, resizeProps, onClose }: CanvasPanelProps) {
  const body = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState(0)
  useLayoutEffect(() => {
    const element = body.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setAvailable(entry.contentRect.width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const wanted = useMemo(() => frames.map((frame) => ({ chatId, frame })), [chatId, frames])
  useFrameBodies(wanted, bodies, connected, onAsk)
  const newestFirst = useMemo(() => [...frames].reverse(), [frames])

  // A frame that leaves the list, removed here or elsewhere, takes the panel back to the list.
  const [shown, setShown] = useState<Picked | null>(null)
  const shownFrame = shown?.chatId === chatId ? frames.find((frame) => frame.id === shown.frameId) : undefined
  const [editing, setEditing] = useState<Picked | null>(null)
  const editedId = editing?.chatId === chatId ? editing.frameId : null
  const closeEditor = useCallback(() => setEditing(null), [])
  const [removing, setRemoving] = useState<Picked & { title: string } | null>(null)

  // Kept with its chat, so another chat in the same panel starts with nothing outlined.
  const [pointed, setPointed] = useState<{ chatId: string; frameId: string; layerId: string } | null>(null)
  const pointAt = (quote: LayerQuote | null) => {
    setPointed(quote === null ? null : { chatId, frameId: quote.frameId, layerId: quote.layerId })
    if (quote !== null) onPoint(quote)
  }

  // A new frame is shown here and opened in the editor at once, which waits until it is listed.
  const [creating, setCreating] = useState(false)
  const create = () => {
    setCreating(true)
    canvasRequest(
      requestEvents,
      (requestId) => onCreate(chatId, requestId),
      (response) => (response.type === 'canvas_frame_created' ? response.frameId : undefined),
      { unanswered: 'The server did not answer. The frame may not have been made.', offline: 'Not connected. No frame was made.' },
    ).then((frameId) => {
      setShown({ chatId, frameId })
      setEditing({ chatId, frameId })
    }, (error: unknown) => {
      toast.error('Could not make a frame', error instanceof Error ? error.message : undefined)
    }).finally(() => setCreating(false))
  }
  const canCreate = connected && !creating

  // A frame drawn while the panel is open lands at the top of the list, so it is brought into view.
  const list = useRef<HTMLUListElement>(null)
  const seen = useRef({ chatId, frames })
  useEffect(() => {
    const last = frames.at(-1)
    const added = last !== undefined && seen.current.chatId === chatId && !seen.current.frames.some((frame) => frame.id === last.id)
    if (added) list.current?.firstElementChild?.scrollIntoView({ block: 'nearest' })
    seen.current = { chatId, frames }
  }, [chatId, frames])

  return (
    <aside
      style={{ '--side-width': `${width}px` } as CSSProperties}
      data-open={overlay ? revealed : undefined}
      className={`grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] ${DOCK_PANEL_SHELL} ${dockPanelLayoutClass('w-[calc(var(--side-width)-8px)]', false, overlay)}`}
      aria-label="Design"
    >
      <div
        {...resizeProps}
        className="group absolute inset-y-0 left-0 z-30 w-2 touch-none cursor-col-resize outline-none max-[760px]:hidden"
      >
        <div
          className={`pointer-events-none absolute inset-y-0 left-[3px] w-0.5 bg-primary transition-opacity duration-150 group-hover:opacity-40 group-focus-visible:opacity-60 ${
            resizing ? 'opacity-60' : 'opacity-0'
          }`}
        />
      </div>
      <div className="flex h-11 min-w-0 items-center gap-1 border-b border-line px-3.5 pr-2">
        <h2 className="m-0 mr-auto text-label font-medium text-muted">Design</h2>
        <IconButton icon={PlusSignIcon} label="New frame" disabled={!canCreate} onClick={create} />
        <IconButton icon={Cancel01Icon} label="Hide design" onClick={onClose} />
      </div>
      <div ref={body} className="min-h-0 overflow-y-auto p-3.5">
        {shownFrame !== undefined ? (
          <CanvasFrameDetail
            key={shownFrame.id}
            frame={shownFrame}
            held={bodies[shownFrame.id]?.frame}
            available={available}
            pointedId={pointed?.chatId === chatId && pointed.frameId === shownFrame.id ? pointed.layerId : null}
            onPoint={pointAt}
            onBack={() => setShown(null)}
            onStep={(direction) => onStep(chatId, shownFrame.id, direction)}
            onEdit={() => setEditing({ chatId, frameId: shownFrame.id })}
            onRemove={() => setRemoving({ chatId, frameId: shownFrame.id, title: shownFrame.title })}
            connected={connected}
          />
        ) : frames.length === 0 ? (
          <EmptyState
            icon={PaintBoardIcon}
            title="No designs yet"
            description="Design with your agents beside the chat. Ask one for a layout, or start one yourself."
            action={{ label: 'New design', onClick: create, disabled: !canCreate }}
          />
        ) : (
          <ul ref={list} className="m-0 flex list-none flex-col gap-1 p-0">
            {newestFirst.map((frame) => (
              <li key={frame.id} className="min-w-0">
                <button
                  type="button"
                  className="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent p-1.5 text-left [font:inherit] hover:bg-surface-2"
                  onClick={() => setShown({ chatId, frameId: frame.id })}
                >
                  <FramePreview frame={frame} held={bodies[frame.id]?.frame} width={96} height={64} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-label font-medium text-text">{frame.title}</span>
                    <span className="text-label text-dim">{frame.width} × {frame.height}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {editedId === null ? null : (
        <FrameEditorHost
          key={editedId}
          chatId={chatId}
          frameId={editedId}
          frame={frames.find((frame) => frame.id === editedId)}
          held={bodies[editedId]?.frame}
          onSave={onSave}
          requestEvents={requestEvents}
          onClose={closeEditor}
        />
      )}
      {removing === null ? null : (
        <ConfirmModal
          title={`Remove ${removing.title}?`}
          confirmLabel="Remove"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            setRemoving(null)
            if (!onRemove(removing.chatId, removing.frameId)) toast.error('Not connected', 'The frame was not removed.')
          }}
        />
      )}
    </aside>
  )
}
