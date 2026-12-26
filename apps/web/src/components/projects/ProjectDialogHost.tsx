import { useEffect, useState } from 'react'
import { NEW_SINGLE_CHAT_DEFAULT, runtimeOn, type Project, type ProjectIcon, type ProjectMemoryScope, type ProjectRepoIcon, type SingleRuntime } from '@manor/contracts'
import { readOffModels, readSingleRuntime } from '../../runtimeChoices'
import type { DirBrowse, Notice } from '../../state'
import { useRequest, type RequestEvents } from '../../useRequest'
import { draftMark, sameMark, type ProjectMarkChoice } from '../../projectAppearance'
import { DiscardModal } from '../DiscardModal'
import { draftOf, emptyDraft, normaliseProjectColor, ProjectDialog, type ProjectDraft } from './ProjectDialog'

/**
 * Which project the dialog is about, and therefore what saving it means. `armDelete`
 * opens the edit form with its delete question already up, for a sidebar row's
 * Delete project thread… entry, so that menu shares the dialog's one confirmation.
 */
export type ProjectDialogState =
  | { mode: 'create' }
  | { mode: 'edit'; projectId: string; armDelete?: boolean }

interface ProjectDialogHostProps {
  dialog: ProjectDialogState
  projects: Project[]
  notice: Notice | null
  requestEvents: RequestEvents
  dirs: DirBrowse
  onNewProject: (
    name: string,
    repoPaths: string[],
    icon: ProjectIcon,
    color: string,
    memoryScope: ProjectMemoryScope,
    requestId: string,
    threadRuntime: SingleRuntime,
    letters: boolean,
  ) => boolean
  onUpdateProject: (
    projectId: string,
    name: string,
    repoPaths: string[],
    icon: ProjectIcon,
    color: string,
    memoryScope: ProjectMemoryScope,
    requestId: string,
    mark?: ProjectMarkChoice,
  ) => boolean
  /** The icon each project's folders offer, as last answered (`WorkspaceState.repoIcons`). */
  repoIcons: Record<string, (ProjectRepoIcon & { src: string }) | null>
  onFindRepoIcon: (projectId: string) => boolean
  onListDirs: (path?: string) => void
  onCloseDirs: () => void
  onDismissNotice: () => void
  onClose: () => void
  onDeleteProject: (projectId: string, requestId: string) => boolean
}

/**
 * The project form and the whole life of one opening of it, opened by the sidebar's
 * New project and by a project row's Edit and Delete entries. Mounted only
 * while a dialog is open and keyed on which project it is about, so every opening
 * starts from a freshly seeded draft instead of the last one's leftovers. Escape and
 * the backdrop ask before they drop an edited form; Cancel is the explicit no and does not.
 */
export function ProjectDialogHost({
  dialog,
  projects,
  notice,
  requestEvents,
  dirs,
  onNewProject,
  onUpdateProject,
  repoIcons,
  onFindRepoIcon,
  onListDirs,
  onCloseDirs,
  onDismissNotice,
  onClose,
  onDeleteProject,
}: ProjectDialogHostProps) {
  const editing = dialog.mode === 'edit' ? projects.find((project) => project.id === dialog.projectId) : undefined
  const [draft, setDraft] = useState<ProjectDraft>(() =>
    dialog.mode === 'create' || editing === undefined ? emptyDraft : draftOf(editing),
  )
  const [opened] = useState(draft)
  const [asking, setAsking] = useState(false)
  const request = useRequest(requestEvents)
  const editingId = dialog.mode === 'edit' ? dialog.projectId : undefined

  // Each opening looks at the folders again, so a favicon added since shows up.
  useEffect(() => {
    if (editingId !== undefined) onFindRepoIcon(editingId)
  }, [editingId, onFindRepoIcon])

  const close = () => {
    request.cancel()
    onCloseDirs()
    onClose()
  }
  const leave = () => {
    // Compared by content, so an edit undone by hand has nothing to lose.
    if (request.pending || JSON.stringify(draft) === JSON.stringify(opened)) close()
    else setAsking(true)
  }

  useEffect(() => {
    // The project being edited was deleted from under the dialog.
    if (dialog.mode === 'edit' && editing === undefined && !request.pending) {
      onCloseDirs()
      onClose()
    }
  }, [dialog, editing, request.pending, onCloseDirs, onClose])

  const finish = () => {
    onCloseDirs()
    onClose()
  }

  const submitDraft = () => {
    const name = draft.name.trim()
    if (name === '') return
    if (dialog.mode === 'create') {
      request.start(
        (requestId) => onNewProject(name, draft.repoPaths, draft.icon, normaliseProjectColor(draft.color), draft.memoryScope, requestId,
          readSingleRuntime(draft.threadRuntime, runtimeOn(NEW_SINGLE_CHAT_DEFAULT, readOffModels())), draft.mark === 'letters'),
        { onAck: finish },
      )
      return
    }
    if (editing === undefined) return
    // Sent only when it changed since the dialog opened: an untouched icon whose file went
    // missing must not refuse a rename, nor may it undo a choice made meanwhile on another device.
    const mark = draftMark(draft)
    const changed = !sameMark(mark, draftMark(opened))
    request.start(
      (requestId) => onUpdateProject(
        dialog.projectId,
        name,
        draft.repoPaths,
        draft.icon,
        normaliseProjectColor(draft.color),
        draft.memoryScope,
        requestId,
        ...(changed ? [mark] : []),
      ),
      { onAck: finish },
    )
  }

  const offer = editingId === undefined ? undefined : repoIcons[editingId]
  return (
    <>
      <ProjectDialog
        mode={dialog.mode}
        draft={draft}
        onDraft={(next) => {
          onDismissNotice()
          setDraft(next)
        }}
        dirs={dirs}
        notice={notice}
        busy={request.pending}
        onListDirs={onListDirs}
        onSubmit={submitDraft}
        onCancel={close}
        onClose={leave}
        {...(offer == null ? {} : { repoIconOffer: offer })}
        {...(editing?.repoIconSrc === undefined ? {} : { repoIconSrc: editing.repoIconSrc })}
        {...(dialog.mode === 'edit'
          ? {
              initialArmed: dialog.armDelete === true,
              // The deleted-from-under-us effect above sees the row vanish and closes.
              onDelete: () => request.start(
                (requestId) => onDeleteProject(dialog.projectId, requestId),
                { onAck: finish },
              ),
            }
          : {})}
      />
      {!asking ? null : (
        <DiscardModal onKeep={() => setAsking(false)} onDiscard={close}>This project has edits that are not saved yet. Leaving drops them.</DiscardModal>
      )}
    </>
  )
}
