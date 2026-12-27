import { parseDesignBody } from '@manor/canvas'
import type { CanvasDesign, CanvasDesignSummary } from '@manor/contracts'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toast } from '../notices'
import type { RequestEvents } from '../useRequest'
import type { CanvasHandEditRequest } from '../useWorkspace'
import { canvasRequest } from './canvasRequest'
import { CanvasEditor } from './editor/CanvasEditor'
import type { DesignDraft } from './editor/editorModel'
import { PanelEditor, type PanelChrome } from './editor/PanelEditor'
import { useEditorSession } from './editor/useEditorSession'

interface DesignEditorHostProps {
  designId: string
  /** The design as its list names it now; undefined until a design made just now is listed, and again once it is gone. */
  design: CanvasDesignSummary | undefined
  /** The newest body this client holds for the design. The view that opens the editor keeps asking for it. */
  held: CanvasDesign | null | undefined
  /** Stores a design edited by hand; the answer comes on `requestEvents` under the request id. */
  onSave: (edit: CanvasHandEditRequest, requestId: string) => boolean
  /** Renames the design; false when it could not be sent. */
  onRename: (designId: string, title: string) => boolean
  requestEvents: RequestEvents
  /** The design went, or could not be opened, or the full screen editor of a page closed. */
  onClose: () => void
  /**
   * Where the design is drawn: inside the Design panel, with its header, or full screen.
   * Without `panel` only the full screen editor is offered, and closing it closes the host.
   */
  panel?: {
    chrome: PanelChrome
    /** Steps the stored design back or forward, offered as Undo and Redo before the first edit by hand. */
    onStep: (direction: 'undo' | 'redo') => void
    /** What stands in the panel while the body is on its way. */
    waiting: ReactNode
  }
}

type Opened = { revision: number } & DesignDraft

/**
 * One design open for editing, from whichever list it was opened. It opens once the body of
 * the listed revision is here, so a design made a moment ago opens as soon as it is listed.
 * In the panel the editor goes full screen and back on the same session, so every edit and
 * Undo step stays. A bot's change under a session the user has not touched is loaded at
 * once; under one the user edited, Load latest offers it.
 */
export function DesignEditorHost({ designId, design, held, onSave, onRename, requestEvents, onClose, panel }: DesignEditorHostProps) {
  /** `session` remounts the editor after Load latest; `opened` is null while it waits for the body. */
  const [state, setState] = useState<{ opened: Opened | null; session: number }>({ opened: null, session: 0 })
  const [full, setFull] = useState(panel === undefined)
  const listed = useRef(false)
  useEffect(() => {
    if (design === undefined) {
      // Listed before and gone now: the design was removed while it was open.
      if (listed.current) onClose()
      return
    }
    listed.current = true
    if (state.opened !== null || held === undefined) return
    if (held !== null && held.revision !== design.revision) return
    try {
      if (held === null) throw new Error('unreadable')
      setState({ opened: { revision: held.revision, ...parseDesignBody(held) }, session: state.session })
    } catch {
      toast.error(`${design.title} could not be opened.`)
      onClose()
    }
  }, [design, held, state, onClose])

  const save = useCallback((draft: DesignDraft, baseRevision: number, editId: string) => canvasRequest(
    requestEvents,
    (requestId) => onSave({ designId, editId, baseRevision, frames: [...draft.frames], ...(draft.background === undefined ? {} : { background: draft.background }) }, requestId),
    (response) => (response.type === 'canvas_design_saved' ? response.revision : undefined),
    { unanswered: 'The server did not answer. Your latest edits may not be saved.', offline: 'Not connected. Your latest edits were not saved.' },
  ), [designId, onSave, requestEvents])

  const reload = useCallback(() => setState((current) => ({ opened: null, session: current.session + 1 })), [])
  const rename = useCallback((title: string) => {
    if (!onRename(designId, title)) toast.error('Not connected', 'The design was not renamed.')
  }, [designId, onRename])

  if (state.opened === null || design === undefined) return panel === undefined ? null : <>{panel.waiting}</>
  return (
    <EditingSession
      key={state.session}
      design={design}
      opened={state.opened}
      save={save}
      onRename={rename}
      full={full}
      onFull={setFull}
      onClose={onClose}
      onReload={reload}
      panel={panel}
    />
  )
}

function EditingSession({ design, opened, save, onRename, full, onFull, onClose, onReload, panel }: {
  design: CanvasDesignSummary
  opened: Opened
  save: (draft: DesignDraft, baseRevision: number, editId: string) => Promise<number>
  onRename: (title: string) => void
  full: boolean
  onFull: (full: boolean) => void
  onClose: () => void
  onReload: () => void
  panel: DesignEditorHostProps['panel']
}) {
  const onStep = panel?.onStep
  const stepRevision = useMemo(
    () => (onStep === undefined ? undefined : { undo: design.undo, redo: design.redo, step: onStep }),
    [design.undo, design.redo, onStep],
  )
  const session = useEditorSession({ title: design.title, onRename, revision: design.revision, opened, save, ...(stepRevision === undefined ? {} : { stepRevision }) })

  // Nothing of the user's would be lost, so the newest revision is loaded without asking.
  const follow = session.stale && !session.touched && session.editingText === null && session.saveState.state === 'saved'
  useEffect(() => {
    if (follow) onReload()
  }, [follow, onReload])

  const closeFull = useCallback(() => onFull(false), [onFull])
  if (panel === undefined) return <CanvasEditor session={session} closeLabel="Close editor" onClose={onClose} onReload={onReload} />
  return (
    <>
      <PanelEditor session={session} chrome={panel.chrome} paused={full} onFull={() => onFull(true)} onReload={onReload} />
      {full ? <CanvasEditor session={session} closeLabel="Back to panel" onClose={closeFull} onReload={onReload} /> : null}
    </>
  )
}
