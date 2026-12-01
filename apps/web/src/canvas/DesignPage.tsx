import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Delete02Icon, PaintBoardIcon } from '@hugeicons/core-free-icons'
import type { CanvasFrame, CanvasOverviewFrame } from '@manor/contracts'
import { ConfirmModal } from '../components/Confirm'
import { BARE_ROWS, HEADED_ROWS } from '../components/TopBar'
import { WorkspaceHeader } from '../components/WorkspaceHeader'
import { Button } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { IconButton } from '../components/ui/IconButton'
import { toast } from '../notices'
import { withSessionTitle } from '../state'
import type { Manor } from '../useWorkspace'
import { FrameEditorHost } from './FrameEditorHost'
import { canvasRequest } from './canvasRequest'
import { FramePreview, useFrameBodies } from './frameBodies'

/** A frame named with the chat it belongs to, null for one that belongs to none. */
type Picked = { chatId: string | null; frameId: string }

/** What a card says a frame belongs to: a DM by its agent, a project thread by its project, anything else by its title. */
function chatNames({ chats, agents, projects }: Pick<Manor['workspace'], 'chats' | 'agents' | 'projects'>) {
  const names = new Map<string, string>()
  for (const chat of chats) {
    const agent = chat.kind === 'dm' ? agents.find((entry) => entry.id === chat.memberIds[0]) : undefined
    const project = projects.find((entry) => entry.threadChatId === chat.id)
    names.set(chat.id, agent?.name ?? project?.name ?? withSessionTitle(chat).title)
  }
  return names
}

/** One frame's card. It tells the page once it has been on screen, so its body is asked for only then. */
function DesignCard({ frame, held, chatName, seen, onSeen, onOpen, onRemove, connected }: {
  frame: CanvasOverviewFrame
  held: CanvasFrame | null | undefined
  chatName: string
  seen: boolean
  onSeen: (frameId: string) => void
  onOpen: () => void
  onRemove: () => void
  connected: boolean
}) {
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = card.current
    if (seen || element === null) return
    if (typeof IntersectionObserver === 'undefined') {
      onSeen(frame.id)
      return
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting === true) onSeen(frame.id)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [seen, frame.id, onSeen])
  return (
    <div ref={card} className="group relative min-w-0">
      <button
        type="button"
        className="flex w-full min-w-0 cursor-pointer flex-col gap-2 rounded-lg border-0 bg-transparent p-0 text-left [font:inherit]"
        onClick={onOpen}
      >
        <FramePreview frame={frame} held={held} width={240} height={160} />
        <span className="flex min-w-0 flex-col gap-0.5 px-0.5">
          <span className="truncate text-label font-medium text-text">{frame.title}</span>
          <span className="truncate text-label text-dim">{chatName}</span>
        </span>
      </button>
      {/* Beside the card's button rather than inside it, shown while the card is hovered or holds focus. */}
      <div className="absolute top-1.5 right-1.5 rounded-button bg-surface opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
        <IconButton icon={Delete02Icon} iconSize={15} size={28} label="Remove frame" disabled={!connected} onClick={onRemove} />
      </div>
    </div>
  )
}

/**
 * Every design frame in the house, newest first, from every chat and from none. A card
 * opens its frame in the editor; a frame made here belongs to no chat. The list is asked
 * for on arrival and again after a reconnect; in between, every canvas write pushes it.
 */
export function DesignPage({ manor, phone, sidebarCollapsed, sidebarToggle }: {
  manor: Manor
  phone: boolean
  sidebarCollapsed: boolean
  sidebarToggle: { onToggleSidebar?: () => void }
}) {
  const { workspace, status, getCanvasOverview, getCanvasFrame, createCanvasFrame, removeCanvasFrame, saveCanvasFrame, requestEvents } = manor
  const connected = status === 'live'
  const overview = workspace.canvasOverview
  useEffect(() => {
    if (connected) getCanvasOverview()
  }, [connected, getCanvasOverview])

  const { chats, agents, projects } = workspace
  const names = useMemo(() => chatNames({ chats, agents, projects }), [chats, agents, projects])

  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set())
  const markSeen = useCallback((frameId: string) => {
    setSeen((current) => (current.has(frameId) ? current : new Set(current).add(frameId)))
  }, [])
  const [editing, setEditing] = useState<Picked | null>(null)
  const closeEditor = useCallback(() => setEditing(null), [])
  const [removing, setRemoving] = useState<Picked & { title: string } | null>(null)

  // Only the cards that have been on screen, and the frame in the editor.
  const wanted = useMemo(() => (overview ?? [])
    .filter((frame) => seen.has(frame.id) || frame.id === editing?.frameId)
    .map((frame) => ({ chatId: frame.chatId, frame })), [overview, seen, editing])
  useFrameBodies(wanted, workspace.canvasBodies, connected, getCanvasFrame)

  // The editor opens on the new frame at once and waits until the overview lists it.
  const [creating, setCreating] = useState(false)
  const create = () => {
    setCreating(true)
    canvasRequest(
      requestEvents,
      (requestId) => createCanvasFrame(null, requestId),
      (response) => (response.type === 'canvas_frame_created' ? response.frameId : undefined),
      { unanswered: 'The server did not answer. The frame may not have been made.', offline: 'Not connected. No frame was made.' },
    ).then((frameId) => setEditing({ chatId: null, frameId }), (error: unknown) => {
      toast.error('Could not make a frame', error instanceof Error ? error.message : undefined)
    }).finally(() => setCreating(false))
  }
  const newFrame = <Button size="small" disabled={!connected || creating} onClick={create}>New frame</Button>

  return (
    <div className={`grid min-h-0 min-w-0 ${phone ? HEADED_ROWS : BARE_ROWS}`}>
      <WorkspaceHeader
        section="design"
        title="Design"
        trailing={newFrame}
        status={status}
        sidebarCollapsed={sidebarCollapsed}
        {...sidebarToggle}
      />
      <div className="min-h-0 overflow-y-auto p-6">
        {overview === null ? null : overview.length === 0 ? (
          <EmptyState
            icon={PaintBoardIcon}
            title="No designs yet"
            description="Design with your agents beside a chat. Every design shows up here, and you can start one yourself."
            action={{ label: 'New design', onClick: create, disabled: !connected || creating }}
          />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,240px)] gap-x-4 gap-y-6">
            {overview.map((frame) => (
              <DesignCard
                key={frame.id}
                frame={frame}
                held={workspace.canvasBodies[frame.id]?.frame}
                chatName={frame.chatId === null ? 'No chat' : names.get(frame.chatId) ?? 'Unknown chat'}
                seen={seen.has(frame.id)}
                onSeen={markSeen}
                onOpen={() => setEditing({ chatId: frame.chatId, frameId: frame.id })}
                onRemove={() => setRemoving({ chatId: frame.chatId, frameId: frame.id, title: frame.title })}
                connected={connected}
              />
            ))}
          </div>
        )}
      </div>
      {editing === null ? null : (
        <FrameEditorHost
          key={editing.frameId}
          chatId={editing.chatId}
          frameId={editing.frameId}
          frame={overview?.find((frame) => frame.id === editing.frameId)}
          held={workspace.canvasBodies[editing.frameId]?.frame}
          onSave={saveCanvasFrame}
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
            if (!removeCanvasFrame(removing.chatId, removing.frameId)) toast.error('Not connected', 'The frame was not removed.')
          }}
        />
      )}
    </div>
  )
}
