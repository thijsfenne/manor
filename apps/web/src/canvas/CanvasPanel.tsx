import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties } from 'react'
import { Cancel01Icon, PencilEdit02Icon, RedoIcon, UndoIcon } from '@hugeicons/core-free-icons'
import { nameLayer, parseLayerTree, type CanvasLayerTree } from '@manor/canvas'
import type { CanvasFrame, CanvasFrameSummary, LayerQuote } from '@manor/contracts'
import { IconButton } from '../components/ui/IconButton'
import { DOCK_PANEL_SHELL, dockPanelLayoutClass } from '../components/ui/dockPanel'
import type { RequestEvents } from '../useRequest'
import type { CanvasHandEditRequest } from '../useWorkspace'
import { CanvasFrameView } from './CanvasFrameView'
import { CanvasEditor } from './editor/CanvasEditor'
import type { Draft } from './editor/editorModel'

/** How long a save waits for the server's answer before the editor says it was not stored. */
const SAVE_TIMEOUT_MS = 15_000

type Opened = { revision: number } & Draft

/** One frame under its caption, scaled down to the column and never above its own size. */
function CanvasFrameItem({ frame, held, available, pointedId, onPoint, onStep, onEdit, connected }: {
  frame: CanvasFrameSummary
  /** The newest answer this client holds: a body that may be a revision behind, null for an unreadable frame, undefined before the first answer. */
  held: CanvasFrame | null | undefined
  available: number
  /** The layer of this frame the user last pressed, outlined until another one is. */
  pointedId: string | null
  /** A press on a layer with the quote for it, or null for a press on no layer. */
  onPoint: (quote: LayerQuote | null) => void
  onStep: (direction: 'undo' | 'redo') => void
  /** Opens the editor on the revision drawn here. */
  onEdit: (opened: Opened) => void
  /** Off the server a step cannot be sent, so Undo and Redo wait. */
  connected: boolean
}) {
  const titleId = useId()
  // Parsed once per body received, which is once per listed revision.
  const tree = useMemo(() => {
    if (held === undefined) return undefined
    try {
      return held === null ? null : parseLayerTree(held.tree)
    } catch {
      return null
    }
  }, [held])
  const scale = available > 0 ? Math.min(1, available / frame.width) : 0
  const point = (layerId: string | null) => {
    // Between a new listing and its body the frame still shows the version before; a press then would quote that one.
    if (held?.revision !== frame.revision) return
    const name = layerId === null || !tree ? undefined : nameLayer(tree, layerId)
    onPoint(layerId === null || name === undefined ? null : { frameId: frame.id, layerId, frameTitle: frame.title.slice(0, 200), ...name })
  }
  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-baseline gap-2">
        <span id={titleId} className="min-w-0 truncate text-label font-medium text-text">{frame.title}</span>
        <span className="shrink-0 text-label text-dim">{frame.width} × {frame.height}</span>
        {/* The negative margin keeps the caption's height; Undo and Redo only once a frame has a second version. */}
        <div className="-my-1 ml-auto flex shrink-0 gap-0.5 self-center">
          {frame.undo || frame.redo ? (
            <>
              <IconButton icon={UndoIcon} iconSize={14} size={24} label="Undo" aria-describedby={titleId} disabled={!connected || !frame.undo} onClick={() => onStep('undo')} />
              <IconButton icon={RedoIcon} iconSize={14} size={24} label="Redo" aria-describedby={titleId} disabled={!connected || !frame.redo} onClick={() => onStep('redo')} />
            </>
          ) : null}
          <IconButton
            icon={PencilEdit02Icon}
            iconSize={14}
            size={24}
            label="Edit"
            aria-describedby={titleId}
            // Only the listed revision, drawn: editing one a step behind would be refused on the first save.
            disabled={!connected || !held || !tree || held.revision !== frame.revision}
            onClick={() => {
              if (held && tree && held.revision === frame.revision) onEdit({ revision: held.revision, style: held.style, tree })
            }}
          />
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
    </li>
  )
}

interface CanvasPanelProps {
  chatId: string
  frames: readonly CanvasFrameSummary[]
  /** Every body this client holds, keyed by frame id. */
  bodies: Readonly<Record<string, { chatId: string; frame: CanvasFrame | null }>>
  connected: boolean
  /** Asks for one frame's body; the answer lands in `bodies`. */
  onAsk: (chatId: string, frameId: string) => boolean
  /** Undo or Redo of one frame. Nothing changes here until the pushed list moves the frame. */
  onStep: (chatId: string, frameId: string, direction: 'undo' | 'redo') => void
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
 * The design frames an agent drew in this chat, stacked in the order they were made. The
 * list is pushed after every canvas write and every Undo or Redo; a body is asked for once
 * per listed revision, and again after a reconnect, since an answer in flight then may never
 * arrive. One body is asked for at a time: a body can be a megabyte, and the server drops a
 * client whose unsent answers pile up.
 */
export function CanvasPanel({ chatId, frames, bodies, connected, onAsk, onStep, onPoint, onSave, requestEvents, width, overlay = false, revealed = true, resizing, resizeProps, onClose }: CanvasPanelProps) {
  const column = useRef<HTMLUListElement>(null)
  const [available, setAvailable] = useState(0)
  useLayoutEffect(() => {
    const element = column.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setAvailable(entry.contentRect.width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  /**
   * The listed summary each frame's last request was for. Every list that changes brings new
   * summaries, so a frame that went back to a revision it was asked for before, after an
   * Undo, is asked for again; a list that did not change asks nothing.
   */
  const asked = useRef(new Map<string, CanvasFrameSummary>())
  /** The one request on its way, with the answer held when it left; a different one means it was answered. */
  const waiting = useRef<{ frameId: string; before: (typeof bodies)[string] | undefined } | null>(null)
  useEffect(() => {
    if (!connected) {
      asked.current.clear()
      waiting.current = null
      return
    }
    const sent = waiting.current
    if (sent !== null && bodies[sent.frameId] === sent.before && frames.some((frame) => frame.id === sent.frameId)) return
    waiting.current = null
    for (const frame of frames) {
      if (bodies[frame.id]?.frame?.revision === frame.revision || asked.current.get(frame.id) === frame) continue
      if (!onAsk(chatId, frame.id)) return
      asked.current.set(frame.id, frame)
      waiting.current = { frameId: frame.id, before: bodies[frame.id] }
      return
    }
  }, [chatId, frames, bodies, connected, onAsk])

  // Kept with its chat, so another chat in the same panel starts with nothing outlined.
  const [pointed, setPointed] = useState<{ chatId: string; frameId: string; layerId: string } | null>(null)
  const pointAt = (quote: LayerQuote | null) => {
    setPointed(quote === null ? null : { chatId, frameId: quote.frameId, layerId: quote.layerId })
    if (quote !== null) onPoint(quote)
  }

  /**
   * The frame open in the editor, kept with its chat. `opened` is null while the editor
   * waits for the newest revision's body after Load latest; `session` remounts it then.
   */
  const [editing, setEditing] = useState<{ chatId: string; frameId: string; opened: Opened | null; session: number } | null>(null)
  const editedFrame = editing?.chatId === chatId ? frames.find((frame) => frame.id === editing.frameId) : undefined
  const editedBody = editedFrame === undefined ? undefined : bodies[editedFrame.id]?.frame
  useEffect(() => {
    if (editing === null || editing.opened !== null || editedFrame === undefined || editedBody?.revision !== editedFrame.revision) return
    try {
      const tree: CanvasLayerTree = parseLayerTree(editedBody.tree)
      setEditing({ ...editing, opened: { revision: editedBody.revision, style: editedBody.style, tree } })
    } catch {
      setEditing(null)
    }
  }, [editing, editedFrame, editedBody])

  const save = useCallback((frameId: string) => (draft: Draft, baseRevision: number, editId: string) => new Promise<number>((resolve, reject) => {
    const requestId = crypto.randomUUID()
    const settle = () => {
      stop()
      clearTimeout(timer)
    }
    const stop = requestEvents.subscribe((response) => {
      if (response.requestId !== requestId) return undefined
      settle()
      if (response.type === 'canvas_frame_saved') resolve(response.revision)
      else if (response.type === 'notice') {
        reject(new Error(response.text))
        // The editor shows the reason where the edit was made.
        return true
      }
      return undefined
    })
    const timer = setTimeout(() => {
      stop()
      reject(new Error('The server did not answer. Your latest edits may not be saved.'))
    }, SAVE_TIMEOUT_MS)
    if (!onSave({ chatId, frameId, editId, baseRevision, style: draft.style, tree: draft.tree }, requestId)) {
      settle()
      reject(new Error('Not connected. Your latest edits were not saved.'))
    }
  }), [chatId, onSave, requestEvents])

  // A frame drawn while the panel is open lands at the end of the column, so it is brought into view.
  const seen = useRef({ chatId, frames })
  useEffect(() => {
    const last = frames.at(-1)
    const added = last !== undefined && seen.current.chatId === chatId && !seen.current.frames.some((frame) => frame.id === last.id)
    if (added) column.current?.lastElementChild?.scrollIntoView({ block: 'nearest' })
    seen.current = { chatId, frames }
  }, [chatId, frames])

  return (
    <aside
      style={{ '--side-width': `${width}px` } as CSSProperties}
      data-open={overlay ? revealed : undefined}
      className={`grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] ${DOCK_PANEL_SHELL} ${dockPanelLayoutClass('w-[calc(var(--side-width)-8px)]', false, overlay)}`}
      aria-label="Canvas"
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
      <div className="flex h-11 min-w-0 items-center justify-between gap-2 border-b border-line px-3.5 pr-2">
        <h2 className="m-0 text-label font-medium text-muted">Canvas</h2>
        <IconButton icon={Cancel01Icon} label="Hide canvas" onClick={onClose} />
      </div>
      <ul ref={column} className="m-0 flex min-h-0 list-none flex-col gap-5 overflow-y-auto p-3.5">
        {frames.length === 0 ? (
          <li className="text-dim">No frames on this canvas.</li>
        ) : frames.map((frame) => (
          <CanvasFrameItem
            key={frame.id}
            frame={frame}
            held={bodies[frame.id]?.frame}
            available={available}
            pointedId={pointed?.chatId === chatId && pointed.frameId === frame.id ? pointed.layerId : null}
            onPoint={pointAt}
            onStep={(direction) => onStep(chatId, frame.id, direction)}
            onEdit={(opened) => setEditing({ chatId, frameId: frame.id, opened, session: (editing?.session ?? 0) + 1 })}
            connected={connected}
          />
        ))}
      </ul>
      {editing?.opened && editedFrame !== undefined ? (
        <CanvasEditor
          key={editing.session}
          frame={editedFrame}
          opened={editing.opened}
          save={save(editedFrame.id)}
          onClose={() => setEditing(null)}
          onReload={() => setEditing({ ...editing, opened: null, session: editing.session + 1 })}
        />
      ) : null}
    </aside>
  )
}
