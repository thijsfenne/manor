import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties } from 'react'
import { ArrowLeft01Icon, Cancel01Icon, Delete02Icon, PaintBoardIcon, PencilEdit02Icon, PlusSignIcon, RedoIcon, UndoIcon } from '@hugeicons/core-free-icons'
import { nameLayer } from '@manor/canvas'
import type { CanvasDesign, CanvasDesignSummary, LayerQuote } from '@manor/contracts'
import { ConfirmModal } from '../components/Confirm'
import { EmptyState } from '../components/ui/EmptyState'
import { IconButton } from '../components/ui/IconButton'
import { DOCK_PANEL_SHELL, dockPanelLayoutClass } from '../components/ui/dockPanel'
import { toast } from '../notices'
import type { RequestEvents } from '../useRequest'
import type { CanvasCommands } from '../useWorkspace'
import { CanvasFrameView } from './CanvasFrameView'
import { DesignEditorHost } from './FrameEditorHost'
import { canvasRequest } from './canvasRequest'
import { CARD_WIDTH, DesignCard } from './DesignCard'
import { useDesignBodies, useDesignFrames, type DesignBodies } from './frameBodies'

/** A design named together with the chat it was picked in, so another chat in the same panel starts clean. */
type Picked = { chatId: string; designId: string }

/** One design on its own: its frames one under another, each scaled down to the column and never above its own size. */
function CanvasDesignDetail({ design, held, available, pointed, onPoint, onBack, onStep, onEdit, onRemove, connected }: {
  design: CanvasDesignSummary
  /** The newest answer this client holds: a body that may be a revision behind, null for an unreadable design, undefined before the first answer. */
  held: CanvasDesign | null | undefined
  available: number
  /** The layer the user last pressed, outlined until another one is. */
  pointed: { frameId: string; layerId: string } | null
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
  const frames = useDesignFrames(held)
  // Between a new listing and its body the design still shows the version before; a press then would quote that one.
  const current = held?.revision === design.revision
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <IconButton icon={ArrowLeft01Icon} iconSize={14} size={24} label="All designs" className="-ml-1 shrink-0" onClick={onBack} />
        <span id={titleId} className="min-w-0 truncate text-label font-medium text-text">{design.title}</span>
        <div className="ml-auto flex shrink-0 gap-0.5">
          {/* Undo and Redo only once a design has a second version. */}
          {design.undo || design.redo ? (
            <>
              <IconButton icon={UndoIcon} iconSize={14} size={24} label="Undo" aria-describedby={titleId} disabled={!connected || !design.undo} onClick={() => onStep('undo')} />
              <IconButton icon={RedoIcon} iconSize={14} size={24} label="Redo" aria-describedby={titleId} disabled={!connected || !design.redo} onClick={() => onStep('redo')} />
            </>
          ) : null}
          {/* The editor opens once the listed revision's body is here; an unreadable design has nothing to edit. */}
          <IconButton icon={PencilEdit02Icon} iconSize={14} size={24} label="Edit" aria-describedby={titleId} disabled={!connected || held === null || frames === null} onClick={onEdit} />
          <IconButton icon={Delete02Icon} iconSize={14} size={24} label="Remove design" aria-describedby={titleId} disabled={!connected} onClick={onRemove} />
        </div>
      </div>
      {frames === null ? <p className="m-0 py-2 text-label text-dim">This design could not be drawn.</p> : design.frames.map((place) => {
        const body = frames?.find((frame) => frame.id === place.id)
        const scale = available > 0 ? Math.min(1, available / place.width) : 0
        const point = (layerId: string | null) => {
          if (!current || body === undefined) return
          const name = layerId === null ? undefined : nameLayer(body.tree, layerId)
          onPoint(layerId === null || name === undefined ? null : {
            designId: design.id, frameId: place.id, layerId, frameTitle: place.title.slice(0, 200), ...name,
          })
        }
        return (
          <div key={place.id} className="flex min-w-0 flex-col gap-1 pt-1.5">
            <div className="flex min-w-0 gap-2 text-label">
              <span className="min-w-0 truncate text-muted">{place.title}</span>
              <span className="ml-auto shrink-0 text-dim">{place.width} × {place.height}</span>
            </div>
            {/* The agent's colours stay as drawn; the surface and hairline keep a white or a dark frame visible in either theme. */}
            <div className="relative overflow-hidden bg-surface-2 ring-1 ring-line" style={{ width: place.width * scale, height: place.height * scale }}>
              {body === undefined ? null : (
                <div className="origin-top-left" style={{ transform: `scale(${scale})` }}>
                  <CanvasFrameView
                    frame={{ width: place.width, height: place.height, style: body.style, tree: body.tree }}
                    selectedId={pointed?.frameId === place.id ? pointed.layerId : null}
                    onSelect={point}
                    scale={scale}
                  />
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

interface CanvasPanelProps {
  chatId: string
  /** The designs made in this chat, oldest first, as the server lists them. */
  designs: readonly CanvasDesignSummary[]
  /** Every body this client holds, keyed by design id. */
  bodies: DesignBodies
  connected: boolean
  /** Asks, steps, makes, removes and stores designs; each change comes back in the pushed list. */
  canvas: Pick<CanvasCommands, 'getDesign' | 'step' | 'create' | 'remove' | 'save'>
  /** A layer the user pressed, to be quoted in this chat's composer. */
  onPoint: (quote: LayerQuote) => void
  requestEvents: RequestEvents
  width: number
  overlay?: boolean
  revealed?: boolean
  resizing: boolean
  resizeProps: ComponentPropsWithoutRef<'div'>
  onClose: () => void
}

const CARD_GAP = 12
const NARROWEST_CARD = 200

/** The panel's cards: at least two side by side, more once each still gets its narrowest width. Until the column is measured, the overview's card width stands in. */
function panelCards(available: number) {
  if (available <= 0) return { columns: 2, width: CARD_WIDTH }
  const columns = Math.max(2, Math.floor((available + CARD_GAP) / (NARROWEST_CARD + CARD_GAP)))
  return { columns, width: Math.floor((available - CARD_GAP * (columns - 1)) / columns) }
}

/**
 * The designs made in this chat, newest first, and one of them on its own once it is picked.
 * The list is pushed after every canvas write and every Undo or Redo; the bodies of all
 * the chat's designs are kept, one request at a time, see `useDesignBodies`.
 */
export function CanvasPanel({ chatId, designs, bodies, connected, canvas, onPoint, requestEvents, width, overlay = false, revealed = true, resizing, resizeProps, onClose }: CanvasPanelProps) {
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

  useDesignBodies(designs, bodies, connected, canvas.getDesign)
  const cards = panelCards(available)
  const newestFirst = useMemo(() => [...designs].reverse(), [designs])

  // A design that leaves the list, removed here or elsewhere, takes the panel back to the list.
  const [shown, setShown] = useState<Picked | null>(null)
  const shownDesign = shown?.chatId === chatId ? designs.find((design) => design.id === shown.designId) : undefined
  const [editing, setEditing] = useState<Picked | null>(null)
  // The card a click selected, kept with its chat like the design on view.
  const [picked, setPicked] = useState<Picked | null>(null)
  const editedId = editing?.chatId === chatId ? editing.designId : null
  const closeEditor = useCallback(() => setEditing(null), [])
  const [removing, setRemoving] = useState<Picked & { title: string } | null>(null)

  // Kept with its chat, so another chat in the same panel starts with nothing outlined.
  const [pointed, setPointed] = useState<{ chatId: string; designId: string; frameId: string; layerId: string } | null>(null)
  const pointAt = (quote: LayerQuote | null) => {
    setPointed(quote === null ? null : { chatId, designId: quote.designId ?? '', frameId: quote.frameId, layerId: quote.layerId })
    if (quote !== null) onPoint(quote)
  }

  // A new design is shown here and opened in the editor at once, which waits until it is listed.
  const [creating, setCreating] = useState(false)
  const create = () => {
    setCreating(true)
    canvasRequest(
      requestEvents,
      (requestId) => canvas.create(chatId, undefined, requestId),
      (response) => (response.type === 'canvas_design_created' ? response.designId : undefined),
      { unanswered: 'The server did not answer. The design may not have been made.', offline: 'Not connected. No design was made.' },
    ).then((designId) => {
      setShown({ chatId, designId })
      setEditing({ chatId, designId })
    }, (error: unknown) => {
      toast.error('Could not make a design', error instanceof Error ? error.message : undefined)
    }).finally(() => setCreating(false))
  }
  const canCreate = connected && !creating

  // A design made while the panel is open lands at the top of the list, so it is brought into view.
  const list = useRef<HTMLUListElement>(null)
  const seen = useRef({ chatId, designs })
  useEffect(() => {
    const last = designs.at(-1)
    const added = last !== undefined && seen.current.chatId === chatId && !seen.current.designs.some((design) => design.id === last.id)
    if (added) list.current?.firstElementChild?.scrollIntoView({ block: 'nearest' })
    seen.current = { chatId, designs }
  }, [chatId, designs])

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
        <IconButton icon={PlusSignIcon} label="Create design" disabled={!canCreate} onClick={create} />
        <IconButton icon={Cancel01Icon} label="Hide design" onClick={onClose} />
      </div>
      <div ref={body} className="min-h-0 overflow-y-auto p-3.5">
        {shownDesign !== undefined ? (
          <CanvasDesignDetail
            key={shownDesign.id}
            design={shownDesign}
            held={bodies[shownDesign.id]}
            available={available}
            pointed={pointed?.chatId === chatId && pointed.designId === shownDesign.id ? pointed : null}
            onPoint={pointAt}
            onBack={() => setShown(null)}
            onStep={(direction) => canvas.step(shownDesign.id, direction)}
            onEdit={() => setEditing({ chatId, designId: shownDesign.id })}
            onRemove={() => setRemoving({ chatId, designId: shownDesign.id, title: shownDesign.title })}
            connected={connected}
          />
        ) : designs.length === 0 ? (
          <EmptyState
            icon={PaintBoardIcon}
            title="No designs yet"
            description="Design with your agents beside the chat. Ask one for a layout, or start one yourself."
            action={{ label: 'Create design', onClick: create, disabled: !canCreate }}
          />
        ) : (
          <ul ref={list} className="m-0 grid list-none p-0" style={{ gap: CARD_GAP, gridTemplateColumns: `repeat(${cards.columns}, ${cards.width}px)` }}>
            {newestFirst.map((design) => (
              <li key={design.id} className="min-w-0">
                <DesignCard
                  design={design}
                  held={bodies[design.id]}
                  subtitle={design.frames.length === 1 ? '1 frame' : `${design.frames.length} frames`}
                  width={cards.width}
                  selected={picked?.chatId === chatId && picked.designId === design.id}
                  onSelect={() => setPicked({ chatId, designId: design.id })}
                  onOpen={() => setShown({ chatId, designId: design.id })}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      {editedId === null ? null : (
        <DesignEditorHost
          key={editedId}
          designId={editedId}
          design={designs.find((design) => design.id === editedId)}
          held={bodies[editedId]}
          onSave={canvas.save}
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
            if (!canvas.remove(removing.designId)) toast.error('Not connected', 'The design was not removed.')
          }}
        />
      )}
    </aside>
  )
}
