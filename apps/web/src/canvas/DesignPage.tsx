import { useCallback, useEffect, useMemo, useState, type FormEvent, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { Clock01Icon, Delete02Icon, Folder01Icon, FolderTransferIcon, PaintBoardIcon, PencilEdit02Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { CANVAS_NAME_CHARS, type CanvasFolder, type CanvasOverviewDesign } from '@manor/contracts'
import { ConfirmModal } from '../components/Confirm'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { BARE_ROWS, HEADED_ROWS } from '../components/TopBar'
import { WorkspaceHeader } from '../components/WorkspaceHeader'
import { Button } from '../components/ui/Button'
import { ContextMenu, type ContextMenuItem } from '../components/ui/ContextMenu'
import { EmptyState } from '../components/ui/EmptyState'
import { IconButton } from '../components/ui/IconButton'
import { formInputClass } from '../components/ui/FormField'
import { toast } from '../notices'
import { withSessionTitle } from '../state'
import type { Manor } from '../useWorkspace'
import { DesignEditorHost } from './FrameEditorHost'
import { canvasRequest } from './canvasRequest'
import { CARD_WIDTH, DesignCard } from './DesignCard'
import { useDesignBodies } from './frameBodies'

/** Which list the page shows: every design, newest first, or one folder's. */
type View = 'recent' | { folderId: string }

/** What a card says a design was made in: a DM by its agent, a project thread by its project, anything else by its title. */
function chatNames({ chats, agents, projects }: Pick<Manor['workspace'], 'chats' | 'agents' | 'projects'>) {
  const names = new Map<string, string>()
  for (const chat of chats) {
    const agent = chat.kind === 'dm' ? agents.find((entry) => entry.id === chat.memberIds[0]) : undefined
    const project = projects.find((entry) => entry.threadChatId === chat.id)
    names.set(chat.id, agent?.name ?? project?.name ?? withSessionTitle(chat).title)
  }
  return names
}

/** A name typed for a new folder, or a new name for a design or a folder. */
function NameModal({ title, initial, confirmLabel, onSave, onCancel }: {
  title: string
  initial: string
  confirmLabel: string
  onSave: (name: string) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(initial)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const typed = name.trim()
    if (typed !== '') onSave(typed)
  }
  return (
    <Modal title={title} onClose={onCancel}>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <input
          aria-label="Name"
          className={formInputClass}
          value={name}
          maxLength={CANVAS_NAME_CHARS}
          autoFocus
          onFocus={(event) => event.target.select()}
          onChange={(event) => setName(event.target.value)}
        />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={name.trim() === ''}>{confirmLabel}</Button>
        </div>
      </form>
    </Modal>
  )
}

/** A row of the sidebar: Recent or one folder. */
function SideRow({ icon, label, count, selected, onSelect, onMenu }: {
  icon: typeof Folder01Icon
  label: string
  count: number
  selected: boolean
  onSelect: () => void
  onMenu?: (event: MouseEvent) => void
}) {
  return (
    // Styled as a row of the Sessions sidebar's project threads, so both sidebars read alike.
    <button
      type="button"
      aria-current={selected ? 'page' : undefined}
      onClick={onSelect}
      onContextMenu={onMenu}
      className={`flex h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border-0 px-3 text-left [font:inherit] ${
        selected ? 'bg-user-bg text-text' : 'bg-transparent text-muted hover:bg-surface-2 hover:text-text'
      }`}
    >
      <Icon icon={icon} size={16} className="shrink-0" />
      {/* Sized on the spans: `[font:inherit]` on the button outranks a text-size utility there. */}
      <span className="min-w-0 flex-1 truncate text-[14px]">{label}</span>
      <span className="shrink-0 text-[12px] text-dim tabular-nums">{count}</span>
    </button>
  )
}

type Menu =
  | { kind: 'design'; x: number; y: number; design: CanvasOverviewDesign }
  | { kind: 'move'; x: number; y: number; design: CanvasOverviewDesign }
  | { kind: 'folder'; x: number; y: number; folder: CanvasFolder }

type Asking =
  | { kind: 'new-folder' }
  | { kind: 'rename-design'; design: CanvasOverviewDesign }
  | { kind: 'rename-folder'; folder: CanvasFolder }
  | { kind: 'remove-design'; design: CanvasOverviewDesign }
  | { kind: 'remove-folder'; folder: CanvasFolder }

/**
 * Every design in the house: Recent lists them all, newest first, and each folder its own.
 * A project's folder follows the project's name; the user's own folders can be renamed and
 * deleted. A click selects a design, a double click opens it, and a right click moves,
 * renames or deletes it. A design made here goes
 * into the folder on view, or into none from Recent. The overview is asked for on arrival
 * and after a reconnect; in between, every canvas change pushes it.
 */
export function DesignPage({ manor, phone, sidebarSlot, sidebarCollapsed, sidebarToggle }: {
  manor: Manor
  phone: boolean
  /** Where Recent and the folders mount, in the workspace sidebar. */
  sidebarSlot: HTMLDivElement | null
  sidebarCollapsed: boolean
  sidebarToggle: { onToggleSidebar?: () => void }
}) {
  const { workspace, status, canvas, requestEvents } = manor
  const connected = status === 'live'
  const overview = workspace.canvasOverview
  useEffect(() => {
    if (connected) canvas.getOverview()
  }, [connected, canvas])

  const { chats, agents, projects } = workspace
  const names = useMemo(() => chatNames({ chats, agents, projects }), [chats, agents, projects])
  // A project's folder shows the project's name as this client knows it, so a rename shows at once.
  const folders = useMemo(() => (overview?.folders ?? []).map((folder) => {
    const project = folder.projectId === null ? undefined : projects.find((entry) => entry.id === folder.projectId)
    return project === undefined ? folder : { ...folder, name: project.name }
  }), [overview, projects])
  const folderName = useMemo(() => new Map(folders.map((folder) => [folder.id, folder.name])), [folders])

  const [view, setView] = useState<View>('recent')
  // A folder that went, deleted here or emptied after its project was removed, takes the page back to Recent.
  const openFolder = view === 'recent' ? undefined : folders.find((folder) => folder.id === view.folderId)
  const designs = useMemo(() => {
    const all = overview?.designs ?? []
    return openFolder === undefined ? all : all.filter((design) => design.folderId === openFolder.id)
  }, [overview, openFolder])

  const [visible, setVisible] = useState<ReadonlySet<string>>(() => new Set())
  const markVisible = useCallback((designId: string, shown: boolean) => {
    setVisible((current) => {
      if (shown === current.has(designId)) return current
      const next = new Set(current)
      if (shown) next.add(designId)
      else next.delete(designId)
      return next
    })
  }, [])
  const [editing, setEditing] = useState<string | null>(null)
  const closeEditor = useCallback(() => setEditing(null), [])
  const [menu, setMenu] = useState<Menu | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [asking, setAsking] = useState<Asking | null>(null)

  // Only the cards currently near or on screen, and the design in the editor.
  const wanted = useMemo(() => (overview?.designs ?? []).filter((design) => visible.has(design.id) || design.id === editing), [overview, visible, editing])
  useDesignBodies(wanted, workspace.canvasBodies, connected, canvas.getDesign, editing)

  // The editor opens on the new design at once and waits until the overview lists it.
  const [creating, setCreating] = useState(false)
  const create = () => {
    setCreating(true)
    canvasRequest(
      requestEvents,
      (requestId) => canvas.create(null, openFolder?.id ?? null, requestId),
      (response) => (response.type === 'canvas_design_created' ? response.designId : undefined),
      { unanswered: 'The server did not answer. The design may not have been made.', offline: 'Not connected. No design was made.' },
    ).then((designId) => setEditing(designId), (error: unknown) => {
      toast.error('Could not make a design', error instanceof Error ? error.message : undefined)
    }).finally(() => setCreating(false))
  }

  /** Sends one change; off the server it says so, and a refusal comes back as a notice. */
  const send = (sent: boolean, what: string) => {
    if (!sent) toast.error('Not connected', what)
  }
  const at = (event: MouseEvent) => {
    event.preventDefault()
    return { x: event.clientX, y: event.clientY }
  }

  const menuItems = (open: Menu): ContextMenuItem[] => {
    if (open.kind === 'design') {
      const { design } = open
      return [
        { label: 'Move to folder', icon: FolderTransferIcon, disabled: !connected, onSelect: () => setMenu({ ...open, kind: 'move' }) },
        { label: 'Rename', icon: PencilEdit02Icon, disabled: !connected, onSelect: () => setAsking({ kind: 'rename-design', design }) },
        { label: 'Delete', icon: Delete02Icon, tone: 'danger', separatorBefore: true, disabled: !connected, onSelect: () => setAsking({ kind: 'remove-design', design }) },
      ]
    }
    if (open.kind === 'move') {
      const { design } = open
      const moveTo = (folderId: string | null) => () => {
        if (folderId !== design.folderId) send(canvas.move(design.id, folderId), 'The design was not moved.')
      }
      return [
        { label: 'No folder', checked: design.folderId === null, onSelect: moveTo(null) },
        ...folders.map((folder, index) => ({
          label: folder.name, icon: Folder01Icon, checked: design.folderId === folder.id, separatorBefore: index === 0, onSelect: moveTo(folder.id),
        })),
      ]
    }
    const { folder } = open
    return [
      { label: 'Rename', icon: PencilEdit02Icon, disabled: !connected, onSelect: () => setAsking({ kind: 'rename-folder', folder }) },
      { label: 'Delete', icon: Delete02Icon, tone: 'danger', separatorBefore: true, disabled: !connected, onSelect: () => setAsking({ kind: 'remove-folder', folder }) },
    ]
  }

  const count = (folderId: string) => overview?.designs.filter((design) => design.folderId === folderId).length ?? 0
  const subtitle = (design: CanvasOverviewDesign) => {
    const made = design.chatId === null ? 'No chat' : names.get(design.chatId) ?? 'Unknown chat'
    const folder = design.folderId === null ? undefined : folderName.get(design.folderId)
    return openFolder === undefined && folder !== undefined ? `${folder} · ${made}` : made
  }

  return (
    <div className={`grid min-h-0 min-w-0 ${phone ? HEADED_ROWS : BARE_ROWS}`}>
      {/* On the desktop the workspace sidebar's Design title names the page, so the top bar carries no crumb. */}
      {phone ? (
        <WorkspaceHeader
          section="design"
          title="Design"
          status={status}
          sidebarCollapsed={sidebarCollapsed}
          {...sidebarToggle}
        />
      ) : null}
      {sidebarSlot === null ? null : createPortal(
        // Styled as the Sessions sidebar's sections, which share this panel.
        <nav aria-label="Design folders" className="flex flex-col gap-0.5 pt-2">
          <SideRow icon={Clock01Icon} label="Recent" count={overview?.designs.length ?? 0} selected={openFolder === undefined} onSelect={() => setView('recent')} />
          <div className="mt-2 flex h-8 items-center gap-1 pl-2">
            <h3 className="m-0 min-w-0 flex-1 truncate text-[12px] font-medium text-dim">Folders</h3>
            <IconButton icon={PlusSignIcon} iconSize={15} size={28} label="New folder" disabled={!connected} onClick={() => setAsking({ kind: 'new-folder' })} />
          </div>
          {folders.map((folder) => (
            <SideRow
              key={folder.id}
              icon={Folder01Icon}
              label={folder.name}
              count={count(folder.id)}
              selected={openFolder?.id === folder.id}
              onSelect={() => setView({ folderId: folder.id })}
              // A project's folder follows its project, so it has nothing to rename or delete.
              {...(folder.projectId === null ? { onMenu: (event: MouseEvent) => setMenu({ kind: 'folder', ...at(event), folder }) } : {})}
            />
          ))}
        </nav>,
        sidebarSlot,
      )}
      {/* A click beside the cards lets go of the selected one. */}
      <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)]" onClick={(event) => { if (event.target instanceof Element && event.target.closest('button') === null) setSelected(null) }}>
        {/* The height of the sidebar's title row, so the two titles share a line. */}
        <div className="box-content flex h-10 items-center gap-3 px-6 pt-2">
          <h2 className="m-0 min-w-0 flex-1 truncate text-[16px] font-medium">{openFolder?.name ?? 'Recent'}</h2>
          <Button size="small" variant="primary" className="shrink-0" disabled={!connected || creating} onClick={create}>Create design</Button>
        </div>
        <div className="min-h-0 overflow-y-auto px-6 pt-3 pb-6">
          {overview === null ? null : designs.length === 0 ? (
            <EmptyState
              icon={PaintBoardIcon}
              title={openFolder === undefined ? 'No designs yet' : 'This folder is empty'}
              description={openFolder === undefined
                ? 'Design with your agents beside a chat. Every design shows up here, and you can start one yourself.'
                : 'Move a design here with a right click on it, or start a new one in this folder.'}
              action={{ label: 'Create design', onClick: create, disabled: !connected || creating }}
            />
          ) : (
            <div className="grid gap-4" style={{ gridTemplateColumns: `repeat(auto-fill, ${CARD_WIDTH}px)` }}>
              {designs.map((design) => (
                <DesignCard
                  key={design.id}
                  design={design}
                  held={workspace.canvasBodies[design.id]}
                  subtitle={subtitle(design)}
                  width={CARD_WIDTH}
                  selected={selected === design.id}
                  onSelect={() => setSelected(design.id)}
                  onOpen={() => setEditing(design.id)}
                  onMenu={(event) => setMenu({ kind: 'design', ...at(event), design })}
                  onVisible={markVisible}
                />
              ))}
            </div>
          )}
        </div>
      </div>
      {/* A menu closes after its pick; Move to folder has opened the folder list by then, which stays. */}
      {menu === null ? null : <ContextMenu key={menu.kind} x={menu.x} y={menu.y} items={menuItems(menu)} onClose={() => setMenu((current) => (current?.kind === menu.kind ? null : current))} />}
      {editing === null ? null : (
        <DesignEditorHost
          key={editing}
          designId={editing}
          design={overview?.designs.find((design) => design.id === editing)}
          held={workspace.canvasBodies[editing]}
          onSave={canvas.save}
          onRename={canvas.rename}
          requestEvents={requestEvents}
          onClose={closeEditor}
        />
      )}
      {asking?.kind === 'new-folder' ? (
        <NameModal title="New folder" initial="" confirmLabel="Create" onCancel={() => setAsking(null)} onSave={(name) => {
          setAsking(null)
          send(canvas.createFolder(name), 'No folder was made.')
        }} />
      ) : asking?.kind === 'rename-design' ? (
        <NameModal title="Rename design" initial={asking.design.title} confirmLabel="Rename" onCancel={() => setAsking(null)} onSave={(name) => {
          setAsking(null)
          send(canvas.rename(asking.design.id, name), 'The design was not renamed.')
        }} />
      ) : asking?.kind === 'rename-folder' ? (
        <NameModal title="Rename folder" initial={asking.folder.name} confirmLabel="Rename" onCancel={() => setAsking(null)} onSave={(name) => {
          setAsking(null)
          send(canvas.renameFolder(asking.folder.id, name), 'The folder was not renamed.')
        }} />
      ) : asking?.kind === 'remove-design' ? (
        <ConfirmModal title={`Delete ${asking.design.title}?`} onCancel={() => setAsking(null)} onConfirm={() => {
          setAsking(null)
          send(canvas.remove(asking.design.id), 'The design was not deleted.')
        }} />
      ) : asking?.kind === 'remove-folder' ? (
        <ConfirmModal title={`Delete ${asking.folder.name}?`} onCancel={() => setAsking(null)} onConfirm={() => {
          setAsking(null)
          send(canvas.removeFolder(asking.folder.id), 'The folder was not deleted.')
        }}>
          Its designs stay, in no folder.
        </ConfirmModal>
      ) : null}
    </div>
  )
}
