import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { CanvasDesignSummary, CanvasFolder, CanvasOverviewDesign, Project } from '@manor/contracts'
import { Button } from '../components/ui/Button'
import { DialogBoundary, retryableLazy } from '../components/RecoveryBoundary'
import type { RequestEvents } from '../useRequest'
import type { CanvasHandEditRequest } from '../useWorkspace'
import { requestOpenDesign, useShownDesign } from './designPanelStore'
import { DesignPreview, useDesignBodies, type DesignBodies } from './frameBodies'

const DesignEditorHost = retryableLazy(() => import('./FrameEditorHost').then((module) => module.DesignEditorHost))

interface DesignCardSource {
  chatId: string
  /** This chat's designs, as the server lists them. */
  designs: readonly CanvasDesignSummary[]
  /** Whether this chat's list has come, so a design missing from it is gone rather than on its way. */
  loaded: boolean
  overview: { designs: readonly CanvasOverviewDesign[]; folders: readonly CanvasFolder[] } | null
  projects: readonly Pick<Project, 'id' | 'name'>[]
  bodies: DesignBodies
  /** A card on screen: its design's body is asked for, and the folders once. */
  seen: (designId: string) => void
  /** Open on a card, or absent where the chat has no place to edit a design. */
  open: ((designId: string) => void) | null
}

/** Where a card's Open edits its design: the chat's Design panel, or full screen over the chat where the chat has no panel. */
export type DesignCardOpen =
  | { kind: 'panel' }
  | {
    kind: 'full'
    onSave: (edit: CanvasHandEditRequest, requestId: string) => boolean
    onRename: (designId: string, title: string) => boolean
    requestEvents: RequestEvents
  }
  | null

const DesignCardContext = createContext<DesignCardSource | null>(null)

const NO_DESIGNS: readonly CanvasDesignSummary[] = []

/**
 * Feeds the design cards of one chat's transcript: the chat's designs, their folders and the
 * bodies for the pictures. Only designs a card has shown are asked for, one body at a time.
 * Without it the cards stand down.
 */
export function DesignCardProvider({ chatId, designs: listedDesigns, overview, projects, bodies, connected, getDesign, getOverview, opens, children }: {
  chatId: string
  designs: readonly CanvasDesignSummary[] | undefined
  overview: DesignCardSource['overview']
  projects: DesignCardSource['projects']
  bodies: DesignBodies
  connected: boolean
  getDesign: (designId: string) => boolean
  getOverview: () => boolean
  opens: DesignCardOpen
  children: ReactNode
}) {
  const designs = listedDesigns ?? NO_DESIGNS
  const loaded = listedDesigns !== undefined
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set())
  const seen = useCallback((designId: string) => {
    setShown((current) => (current.has(designId) ? current : new Set(current).add(designId)))
  }, [])
  const [editing, setEditing] = useState<string | null>(null)
  // A card finds its design in this chat's list or, filed from another chat, in the overview.
  const wanted = useMemo(() => {
    const own = new Set(designs.map((design) => design.id))
    const filed = (overview?.designs ?? []).filter((design) => !own.has(design.id))
    return [...designs, ...filed].filter((design) => shown.has(design.id) || design.id === editing)
  }, [designs, overview, shown, editing])
  useDesignBodies(wanted, bodies, connected, getDesign, editing)
  // The folder a card names comes from the overview, asked for once a card shows.
  const anyShown = shown.size > 0
  useEffect(() => {
    if (connected && anyShown && overview === null) getOverview()
  }, [connected, anyShown, overview, getOverview])
  const kind = opens?.kind ?? null
  const open = useMemo(() => (
    kind === 'panel' ? (designId: string) => requestOpenDesign(chatId, designId)
      : kind === 'full' ? setEditing
        : null
  ), [kind, chatId])
  const closeEditor = useCallback(() => setEditing(null), [])
  const value = useMemo(() => ({ chatId, designs, loaded, overview, projects, bodies, seen, open }), [chatId, designs, loaded, overview, projects, bodies, seen, open])
  return (
    <DesignCardContext.Provider value={value}>
      {children}
      {editing === null || opens?.kind !== 'full' ? null : (
        <DialogBoundary onClose={closeEditor}>
          <DesignEditorHost
            key={editing}
            designId={editing}
            design={designs.find((design) => design.id === editing) ?? overview?.designs.find((design) => design.id === editing)}
            held={bodies[editing]}
            onSave={opens.onSave}
            onRename={opens.onRename}
            requestEvents={opens.requestEvents}
            onClose={closeEditor}
          />
        </DialogBoundary>
      )}
    </DesignCardContext.Provider>
  )
}

const PICTURE = { width: 96, height: 64 }

function DesignChangeCard({ designId, source, bubble }: { designId: string; source: DesignCardSource; bubble: boolean }) {
  const { chatId, designs, loaded, overview, projects, bodies, seen, open } = source
  useEffect(() => seen(designId), [designId, seen])
  const listed = designs.find((design) => design.id === designId)
  const inOverview = overview?.designs.find((design) => design.id === designId)
  const design = listed ?? inOverview
  const folderId = inOverview?.folderId ?? null
  const folder = folderId === null ? undefined : overview?.folders.find((each) => each.id === folderId)
  const folderName = folder === undefined ? null : projects.find((project) => project.id === folder.projectId)?.name ?? folder.name
  const opened = useShownDesign(chatId) === designId
  // Removed later, here or elsewhere: the card keeps its place and says so.
  const gone = design === undefined && (loaded || overview !== null)
  return (
    <div className={`min-w-0 ${bubble ? 'max-w-bubble' : 'max-w-[480px]'}`} data-design-card={opened ? 'opened' : 'closed'}>
      <div className={`flex min-w-0 items-center gap-3 overflow-hidden rounded-xl border bg-composer-tray p-1.5 pr-2.5 ${opened ? 'border-busy' : 'border-line'}`}>
        <div className="shrink-0 overflow-hidden rounded-lg" style={{ width: PICTURE.width }}>
          {design === undefined ? <div className="bg-surface-2" style={{ height: PICTURE.height }} /> : <DesignPreview design={design} held={bodies[designId]} width={PICTURE.width} height={PICTURE.height} />}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="min-w-0 truncate text-card text-text">{design?.title ?? (gone ? 'Removed design' : 'Design')}</span>
          <span className="flex min-w-0 gap-2 text-meta text-dim">
            {design === undefined ? (gone ? 'No longer on the canvas' : '') : (
              <>
                <span className="shrink-0">{design.frames.length === 1 ? '1 frame' : `${design.frames.length} frames`}</span>
                {folderName === null ? null : <span className="min-w-0 truncate">{folderName}</span>}
              </>
            )}
          </span>
        </div>
        {design === undefined || open === null ? null : opened ? (
          <span className="shrink-0 px-1.5 text-label text-muted">Opened</span>
        ) : (
          <Button size="compact" className="shrink-0" onClick={() => open(designId)}>Open</Button>
        )}
      </div>
    </div>
  )
}

/**
 * The designs an agent made or changed in a turn, under its answer: the whole canvas small,
 * the name, the frame count and the folder, with Open for the Design panel beside the chat,
 * or for the full screen editor in a chat without that panel. The card of the design the
 * panel shows reads Opened.
 */
export function DesignChangeCards({ designIds, bubble = false }: { designIds: readonly string[]; bubble?: boolean }) {
  const source = useContext(DesignCardContext)
  if (source === null || designIds.length === 0) return null
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {designIds.map((designId) => <DesignChangeCard key={designId} designId={designId} source={source} bubble={bubble} />)}
    </div>
  )
}
