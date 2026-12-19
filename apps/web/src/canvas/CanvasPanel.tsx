import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties } from 'react'
import { Cancel01Icon, Clock01Icon, Folder01Icon, Message01Icon, PaintBoardIcon, PlusSignIcon } from '@hugeicons/core-free-icons'
import type { CanvasDesignSummary, CanvasFolder, CanvasOverviewDesign, LayerQuote, Project } from '@manor/contracts'
import { ConfirmModal } from '../components/Confirm'
import { Icon } from '../components/Icon'
import { EmptyState } from '../components/ui/EmptyState'
import { IconButton } from '../components/ui/IconButton'
import { Select } from '../components/ui/Select'
import { DOCK_PANEL_SHELL, dockPanelLayoutClass } from '../components/ui/dockPanel'
import { toast } from '../notices'
import type { RequestEvents } from '../useRequest'
import type { CanvasCommands } from '../useWorkspace'
import { DesignEditorHost } from './FrameEditorHost'
import { canvasRequest } from './canvasRequest'
import { CARD_WIDTH, DesignCard } from './DesignCard'
import { setShownDesign, takeOpenRequest, useOpenRequest } from './designPanelStore'
import { PanelHeader, type PanelChrome } from './editor/PanelEditor'
import { useDesignBodies, type DesignBodies } from './frameBodies'

/** A design named together with the chat it was picked in, so another chat in the same panel starts clean. */
type Picked = { chatId: string; designId: string }

/** Which designs the list shows: this chat's, every design newest first, or one folder's. */
type Section = 'chat' | 'recent' | { folderId: string }

interface CanvasPanelProps {
  chatId: string
  /** The designs made in this chat, oldest first, as the server lists them. */
  designs: readonly CanvasDesignSummary[]
  /** Every design in the house with the folders, as the Design door lists them; null until asked. */
  overview: { designs: readonly CanvasOverviewDesign[]; folders: readonly CanvasFolder[] } | null
  /** For the names of the projects' folders, which follow their project. */
  projects: readonly Pick<Project, 'id' | 'name'>[]
  /** Every body this client holds, keyed by design id. */
  bodies: DesignBodies
  connected: boolean
  /** Asks, steps, makes, removes and stores designs; each change comes back in the pushed lists. */
  canvas: Pick<CanvasCommands, 'getDesign' | 'getOverview' | 'step' | 'create' | 'remove' | 'save' | 'rename'>
  /** A layer quoted into this chat's composer. */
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
/** From this width of the panel on, the sections stand in a sidebar instead of a picker. */
const SIDEBAR_FROM = 520
/** The sidebar's width, as its grid column draws it. */
const SIDEBAR_WIDTH = 168
const NO_FOLDERS: readonly CanvasFolder[] = []

/** The panel's cards: at least two side by side, more once each still gets its narrowest width. Until the column is measured, the overview's card width stands in. */
function panelCards(available: number) {
  if (available <= 0) return { columns: 2, width: CARD_WIDTH }
  const columns = Math.max(2, Math.floor((available + CARD_GAP) / (NARROWEST_CARD + CARD_GAP)))
  return { columns, width: Math.floor((available - CARD_GAP * (columns - 1)) / columns) }
}

/** A row of the panel's sidebar: this chat, Recent or one folder. Styled as the Design door's rows. */
function SectionRow({ icon, label, count, selected, onSelect }: { icon: typeof Folder01Icon; label: string; count: number; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      aria-current={selected ? 'page' : undefined}
      onClick={onSelect}
      className={`flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border-0 px-2.5 text-left text-label [font:inherit] ${
        selected ? 'bg-user-bg text-text' : 'bg-transparent text-muted hover:bg-surface-2 hover:text-text'
      }`}
    >
      <Icon icon={icon} size={15} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="shrink-0 text-meta text-dim tabular-nums">{count}</span>
    </button>
  )
}

const sectionKey = (section: Section) => (typeof section === 'string' ? section : `folder:${section.folderId}`)

/**
 * The Design panel beside a chat. It opens on a list of designs (this chat's, Recent or a
 * folder's, as the Design door has them) and a picked design opens here for editing, with
 * the full screen editor one press away and the list one press back. A design card in the
 * transcript opens its design here through `designPanelStore`, which also tells the card
 * which design is open.
 */
export function CanvasPanel({ chatId, designs, overview, projects, bodies, connected, canvas, onPoint, requestEvents, width, overlay = false, revealed = true, resizing, resizeProps, onClose }: CanvasPanelProps) {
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

  const { getOverview } = canvas
  useEffect(() => {
    if (connected) getOverview()
  }, [connected, getOverview])

  // A project's folder shows the project's name as this client knows it.
  const folders = useMemo(() => (overview?.folders ?? NO_FOLDERS).map((folder) => {
    const project = folder.projectId === null ? undefined : projects.find((entry) => entry.id === folder.projectId)
    return project === undefined ? folder : { ...folder, name: project.name }
  }), [overview, projects])

  const [sectionOf, setSectionOf] = useState<{ chatId: string; section: Section } | null>(null)
  const chosen = sectionOf?.chatId === chatId ? sectionOf.section : 'chat'
  // A folder that went takes the list back to this chat's designs.
  const openFolder = typeof chosen === 'string' ? undefined : folders.find((folder) => folder.id === chosen.folderId)
  const section: Section = typeof chosen === 'string' || openFolder !== undefined ? chosen : 'chat'
  const choose = (next: Section) => setSectionOf({ chatId, section: next })

  const listed = useMemo<readonly CanvasDesignSummary[]>(() => {
    if (section === 'chat') return [...designs].reverse()
    const all = overview?.designs ?? []
    return section === 'recent' ? all : all.filter((design) => design.folderId === section.folderId)
  }, [section, designs, overview])

  const [shown, setShown] = useState<Picked | null>(null)
  const shownId = shown?.chatId === chatId ? shown.designId : null
  // This chat's list is pushed after every write here; a design from elsewhere follows the overview.
  const shownDesign = shownId === null ? undefined : designs.find((design) => design.id === shownId) ?? overview?.designs.find((design) => design.id === shownId)
  const shownFolder = useMemo(() => {
    const folderId = shownId === null ? null : overview?.designs.find((design) => design.id === shownId)?.folderId ?? null
    return folderId === null ? null : folders.find((folder) => folder.id === folderId)?.name ?? null
  }, [shownId, overview, folders])

  // A card in the transcript asks for its design; the panel shows it and says so back.
  const requested = useOpenRequest(chatId)
  useEffect(() => {
    if (requested === undefined) return
    setShown({ chatId, designId: requested })
    takeOpenRequest(chatId)
  }, [requested, chatId])
  useEffect(() => {
    setShownDesign(chatId, shownId)
    return () => setShownDesign(chatId, null)
  }, [chatId, shownId])

  // Only the cards currently near or on screen from the overview; this chat's designs always.
  const [visible, setVisible] = useState<ReadonlySet<string>>(() => new Set())
  const markVisible = useCallback((designId: string, onScreen: boolean) => {
    setVisible((current) => {
      if (onScreen === current.has(designId)) return current
      const next = new Set(current)
      if (onScreen) next.add(designId)
      else next.delete(designId)
      return next
    })
  }, [])
  const wanted = useMemo(() => {
    const own = new Set(designs.map((design) => design.id))
    const extra = (overview?.designs ?? []).filter((design) => !own.has(design.id) && (visible.has(design.id) || design.id === shownId))
    return [...designs, ...extra]
  }, [designs, overview, visible, shownId])
  useDesignBodies(wanted, bodies, connected, canvas.getDesign, shownId)

  const [picked, setPicked] = useState<Picked | null>(null)
  const [removing, setRemoving] = useState<Picked & { title: string } | null>(null)

  // A new design is made in this chat, in the folder on view, and opened here at once.
  const [creating, setCreating] = useState(false)
  const create = () => {
    setCreating(true)
    canvasRequest(
      requestEvents,
      (requestId) => canvas.create(chatId, openFolder?.id, requestId),
      (response) => (response.type === 'canvas_design_created' ? response.designId : undefined),
      { unanswered: 'The server did not answer. The design may not have been made.', offline: 'Not connected. No design was made.' },
    ).then((designId) => setShown({ chatId, designId }), (error: unknown) => {
      toast.error('Could not make a design', error instanceof Error ? error.message : undefined)
    }).finally(() => setCreating(false))
  }
  const canCreate = connected && !creating

  // A design made while the list is open lands at the top of this chat's list, so it is brought into view.
  const list = useRef<HTMLUListElement>(null)
  const seenList = useRef({ chatId, designs })
  useEffect(() => {
    const last = designs.at(-1)
    const added = last !== undefined && seenList.current.chatId === chatId && !seenList.current.designs.some((design) => design.id === last.id)
    if (added && section === 'chat') list.current?.firstElementChild?.scrollIntoView({ block: 'nearest' })
    seenList.current = { chatId, designs }
  }, [chatId, designs, section])

  const back = useCallback(() => setShown(null), [])
  const step = canvas.step
  const panel = useMemo(() => {
    if (shownId === null) return undefined
    const chrome: PanelChrome = {
      folder: shownFolder,
      onBack: back,
      onRemove: () => setRemoving({ chatId, designId: shownId, title: shownDesign?.title ?? 'this design' }),
      onHide: onClose,
      onQuote: (quote) => onPoint({ designId: shownId, ...quote }),
      connected,
    }
    return {
      chrome,
      onStep: (direction: 'undo' | 'redo') => {
        step(shownId, direction)
      },
      waiting: (
        <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)]">
          <PanelHeader title={shownDesign?.title ?? 'Design'} chrome={chrome} />
          <div className="grid place-items-center text-label text-dim">Opening…</div>
        </div>
      ),
    }
  }, [shownId, shownFolder, shownDesign?.title, back, chatId, onClose, onPoint, connected, step])

  const wide = available >= SIDEBAR_FROM
  // The cards' column: the panel less the sidebar and its line, and the list's padding.
  const listWidth = available <= 0 ? 0 : available - (wide ? SIDEBAR_WIDTH + 1 : 0) - 28
  const cards = panelCards(listWidth)
  const counts = useMemo(() => {
    const byFolder = new Map<string, number>()
    for (const design of overview?.designs ?? []) {
      if (design.folderId !== null) byFolder.set(design.folderId, (byFolder.get(design.folderId) ?? 0) + 1)
    }
    return byFolder
  }, [overview])
  const sections = [
    { key: 'chat', section: 'chat' as Section, icon: Message01Icon, label: 'This chat', count: designs.length },
    { key: 'recent', section: 'recent' as Section, icon: Clock01Icon, label: 'Recent', count: overview?.designs.length ?? 0 },
    ...folders.map((folder) => ({ key: sectionKey({ folderId: folder.id }), section: { folderId: folder.id } as Section, icon: Folder01Icon, label: folder.name, count: counts.get(folder.id) ?? 0 })),
  ]
  const sectionTitle = sections.find((entry) => entry.key === sectionKey(section))?.label ?? 'This chat'

  return (
    <aside
      ref={body}
      style={{ '--side-width': `${width}px` } as CSSProperties}
      data-open={overlay ? revealed : undefined}
      className={`grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)] ${DOCK_PANEL_SHELL} ${dockPanelLayoutClass('w-[calc(var(--side-width)-8px)]', false, overlay)}`}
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
      {shownId !== null && panel !== undefined ? (
        <DesignEditorHost
          key={shownId}
          designId={shownId}
          design={shownDesign}
          held={bodies[shownId]}
          onSave={canvas.save}
          onRename={canvas.rename}
          requestEvents={requestEvents}
          onClose={back}
          panel={panel}
        />
      ) : (
        <div className="grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)]">
          <div className="flex h-11 min-w-0 items-center gap-1 border-b border-line px-3.5 pr-2">
            <h2 className="m-0 mr-auto text-label font-medium text-muted">Design</h2>
            <IconButton icon={PlusSignIcon} label="Create design" disabled={!canCreate} onClick={create} />
            <IconButton icon={Cancel01Icon} label="Hide design" onClick={onClose} />
          </div>
          <div className={`grid min-h-0 min-w-0 ${wide ? 'grid-cols-[168px_minmax(0,1fr)]' : 'grid-rows-[auto_minmax(0,1fr)]'}`}>
            {wide ? (
              <nav aria-label="Design folders" className="flex min-h-0 flex-col gap-0.5 overflow-y-auto border-r border-line p-2">
                {sections.map((entry, index) => (
                  <div key={entry.key} className="contents">
                    {index === 2 && folders.length > 0 ? <h3 className="m-0 mt-2 flex h-7 items-center px-2.5 text-meta font-medium text-dim">Folders</h3> : null}
                    <SectionRow icon={entry.icon} label={entry.label} count={entry.count} selected={entry.key === sectionKey(section)} onSelect={() => choose(entry.section)} />
                  </div>
                ))}
              </nav>
            ) : (
              <div className="px-3.5 pt-3">
                <Select
                  label="Designs"
                  value={sectionKey(section)}
                  options={sections.map((entry) => ({ value: entry.key, label: entry.label }))}
                  onChange={(key) => {
                    const entry = sections.find((each) => each.key === key)
                    if (entry !== undefined) choose(entry.section)
                  }}
                  className="h-8"
                />
              </div>
            )}
            <div className="min-h-0 overflow-y-auto p-3.5">
              {wide ? <h3 className="m-0 mb-3 text-label font-medium text-text">{sectionTitle}</h3> : null}
              {listed.length === 0 ? (
                section !== 'chat' && overview === null ? <p className="m-0 py-2 text-label text-dim">Loading designs…</p> : (
                  <EmptyState
                    icon={openFolder === undefined ? PaintBoardIcon : Folder01Icon}
                    title={openFolder === undefined ? 'No designs yet' : 'This folder is empty'}
                    description={openFolder === undefined ? 'Design with your agents beside the chat. Ask one for a layout, or start one yourself.' : undefined}
                    action={{ label: 'Create design', onClick: create, disabled: !canCreate }}
                  />
                )
              ) : (
                <ul ref={list} className="m-0 grid list-none p-0" style={{ gap: CARD_GAP, gridTemplateColumns: `repeat(${cards.columns}, ${cards.width}px)` }}>
                  {listed.map((design) => (
                    <li key={design.id} className="min-w-0">
                      <DesignCard
                        design={design}
                        held={bodies[design.id]}
                        subtitle={design.frames.length === 1 ? '1 frame' : `${design.frames.length} frames`}
                        width={cards.width}
                        selected={picked?.chatId === chatId && picked.designId === design.id}
                        onSelect={() => setPicked({ chatId, designId: design.id })}
                        onOpen={() => setShown({ chatId, designId: design.id })}
                        {...(section === 'chat' ? {} : { onVisible: markVisible })}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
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
