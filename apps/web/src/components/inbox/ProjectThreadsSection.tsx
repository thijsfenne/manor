import { Fragment, useState, type MouseEvent } from 'react'
import { Delete02Icon, FolderAddIcon, PencilEdit02Icon, PlusSignIcon, ViewOffSlashIcon } from '@hugeicons/core-free-icons'
import type { Project } from '@manor/contracts'
import { markLetters, projectIcon } from '../../projectAppearance'
import { ProjectMark } from '../ProjectMark'
import { relativeTime } from '../../relativeTime'
import { threadCount, type ProjectThreadRow } from '../../state'
import { useMinuteClock } from '../../useMinuteClock'
import { Icon } from '../Icon'
import { EmptyState } from '../ui/EmptyState'
import { Branches } from '../ui/Branches'
import { ContextMenu, type ContextMenuItem } from '../ui/ContextMenu'
import { IconButton } from '../ui/IconButton'

/** "1 running", "2 running": what a project row says while its sessions run. */
export const runningLabel = (count: number): string => `${count} running`

interface ProjectThreadsSectionProps {
  rows: ProjectThreadRow[]
  /** False until the first directory lands, so "empty" is never guessed. */
  hasDirectory: boolean
  /** Hidden projects (no thread), offered by the + menu so a re-add reuses them. */
  available: Project[]
  mobile?: boolean
  /** A row stays lit while its thread is on the stage or in a pane. */
  showSelection: boolean
  occupiedChatIds?: ReadonlySet<string>
  onOpen: (chatId: string) => void
  onPrefetch?: (chatId: string) => void
  onCreate: (projectId: string) => void
  onNewProject: () => void
  /** The row's menu: the Edit project dialog, plain or already asking to delete. */
  onEdit: (projectId: string) => void
  onDelete: (projectId: string) => void
  onRemove: (projectId: string) => void
}

/**
 * The Projects section above the Sessions list (decided 2026-10-10): one row per
 * project with a thread, which opens that thread. The row carries what its sessions
 * are doing, because those sessions stay out of the list below on the Mac. Being
 * listed here is having a thread (2026-10-14): Hide project thread archives the
 * thread, and + lists the hidden projects to bring one back.
 */
export function ProjectThreadsSection({
  rows,
  hasDirectory,
  available,
  mobile = false,
  showSelection,
  occupiedChatIds,
  onOpen,
  onPrefetch,
  onCreate,
  onNewProject,
  onEdit,
  onDelete,
  onRemove,
}: ProjectThreadsSectionProps) {
  const now = useMinuteClock()
  const [addMenu, setAddMenu] = useState<{ x: number; y: number } | null>(null)
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; row: ProjectThreadRow } | null>(null)
  const addItems: ContextMenuItem[] = [
    ...available.map((project) => ({
      label: project.name,
      ...(project.repoIconSrc === undefined && markLetters(project) === undefined
        ? { icon: projectIcon(project.icon) }
        : { mark: <ProjectMark icon={project.icon} color={project.color} src={project.repoIconSrc} letters={markLetters(project)} size={14} /> }),
      onSelect: () => onCreate(project.id),
    })),
    { label: 'New project thread…', icon: FolderAddIcon, onSelect: onNewProject },
  ]

  return (
    <section aria-label="Project threads" className="flex-none pt-2">
      <div className={`flex items-center gap-1 pl-2 ${mobile ? 'h-11' : 'h-8'}`}>
        <h3 className="m-0 min-w-0 flex-1 truncate text-[12px] font-medium text-dim">Project threads</h3>
        <IconButton
          icon={PlusSignIcon}
          iconSize={15}
          size={mobile ? 44 : 28}
          label="Add a project thread"
          aria-haspopup="menu"
          aria-expanded={addMenu !== null}
          onClick={(event) => {
            const bounds = event.currentTarget.getBoundingClientRect()
            setAddMenu({ x: bounds.left, y: bounds.bottom + 4 })
          }}
        />
      </div>
      {rows.length === 0 ? !hasDirectory ? null : (
        <EmptyState
          compact
          icon={FolderAddIcon}
          title="No project threads yet"
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {rows.map((row) => {
            const selected = occupiedChatIds !== undefined ? occupiedChatIds.has(row.chat.id) : showSelection && row.selected
            return (
              <Fragment key={row.chat.id}>
              <li
                className={`relative rounded-lg ${selected ? 'bg-user-bg text-text' : 'text-muted hover:bg-surface-2 hover:text-text'}`}
                onContextMenu={(event: MouseEvent<HTMLLIElement>) => {
                  event.preventDefault()
                  setRowMenu({ x: event.clientX, y: event.clientY, row })
                }}
              >
                <button
                  type="button"
                  className={`flex w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-3 text-left text-inherit [font:inherit] ${mobile ? 'h-11' : 'h-9'}`}
                  aria-label={`Open project thread ${row.project.name}`}
                  aria-current={selected ? 'page' : undefined}
                  data-sidebar-section="projects"
                  onPointerDown={(event) => {
                    if (event.button === 0) onPrefetch?.(row.chat.id)
                  }}
                  onClick={() => onOpen(row.chat.id)}
                >
                  <ProjectMark icon={row.project.icon} color={row.project.color} src={row.project.repoIconSrc} letters={markLetters(row.project)} size={16} />
                  {/* Sized on the span: `[font:inherit]` on the button outranks a text-size utility there. */}
                  <span className="min-w-0 flex-1 truncate text-[14px]">{row.project.name}</span>
                  {row.waiting ? (
                    <span className="flex-none text-[12px] font-medium text-warn">Needs you</span>
                  ) : row.running > 0 ? (
                    <span className="flex-none text-[12px] text-dim">{runningLabel(row.running)}</span>
                  ) : (
                    <span className="flex-none text-[12px] tabular-nums text-dim">{relativeTime(row.lastActivityAt, now)}</span>
                  )}
                </button>
              </li>
              {row.threads.map((entry, index) => {
                const { thread } = entry
                const lit = occupiedChatIds !== undefined ? occupiedChatIds.has(entry.chat.id) : showSelection && entry.selected
                return (
                  // Under the project it belongs to, on the line a Session hangs from its group.
                  <li key={thread.id} className="relative pl-8">
                    <Branches className="left-[13px]" rows={[mobile ? 22 : 18]} onward={index < row.threads.length - 1} />
                    <button
                      type="button"
                      className={`flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border-0 px-3 text-left [font:inherit] ${mobile ? 'h-11' : 'h-9'} ${lit ? 'bg-user-bg text-text' : 'bg-transparent text-muted hover:bg-surface-2 hover:text-text'}`}
                      aria-label={`Open work thread ${thread.title}, ${entry.done} of ${entry.total} Sessions done${entry.waiting ? ', needs you' : ''}`}
                      aria-current={lit ? 'page' : undefined}
                      data-sidebar-section="projects"
                      onPointerDown={(event) => {
                        if (event.button === 0) onPrefetch?.(entry.chat.id)
                      }}
                      onClick={() => onOpen(entry.chat.id)}
                    >
                      <Icon icon={projectIcon(thread.icon)} size={16} className="flex-none" />
                      <span className="min-w-0 flex-1 truncate text-[14px]">{thread.title}</span>
                      {entry.waiting ? <span title="Needs you" className="size-1.5 flex-none rounded-full bg-warn" /> : null}
                      <span className="flex-none text-[12px] text-dim tabular-nums">{threadCount(entry)}</span>
                    </button>
                  </li>
                )
              })}
              </Fragment>
            )
          })}
        </ul>
      )}
      {addMenu === null ? null : <ContextMenu x={addMenu.x} y={addMenu.y} items={addItems} onClose={() => setAddMenu(null)} />}
      {rowMenu === null ? null : (
        <ContextMenu
          x={rowMenu.x}
          y={rowMenu.y}
          items={[
            { label: 'Edit project thread…', icon: PencilEdit02Icon, onSelect: () => onEdit(rowMenu.row.project.id) },
            { label: 'Hide project thread', icon: ViewOffSlashIcon, onSelect: () => onRemove(rowMenu.row.project.id) },
            { label: 'Delete project thread…', icon: Delete02Icon, tone: 'danger' as const, onSelect: () => onDelete(rowMenu.row.project.id) },
          ]}
          onClose={() => setRowMenu(null)}
        />
      )}
    </section>
  )
}
