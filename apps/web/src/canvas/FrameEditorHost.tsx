import { parseDesignBody } from '@manor/canvas'
import type { CanvasDesign, CanvasDesignSummary } from '@manor/contracts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from '../notices'
import type { RequestEvents } from '../useRequest'
import type { CanvasHandEditRequest } from '../useWorkspace'
import { canvasRequest } from './canvasRequest'
import { CanvasEditor } from './editor/CanvasEditor'
import type { DesignDraft } from './editor/editorModel'

interface DesignEditorHostProps {
  designId: string
  /** The design as its list names it now; undefined until a design made just now is listed, and again once it is gone. */
  design: CanvasDesignSummary | undefined
  /** The newest body this client holds for the design. The view that opens the editor keeps asking for it. */
  held: CanvasDesign | null | undefined
  /** Stores a design edited by hand; the answer comes on `requestEvents` under the request id. */
  onSave: (edit: CanvasHandEditRequest, requestId: string) => boolean
  requestEvents: RequestEvents
  onClose: () => void
}

/**
 * The full screen editor on one design, from whichever list it was opened. It opens once
 * the body of the listed revision is here, so a design made a moment ago opens as soon as
 * it is listed, and Load latest opens it again on the newest revision.
 */
export function DesignEditorHost({ designId, design, held, onSave, requestEvents, onClose }: DesignEditorHostProps) {
  /** `session` remounts the editor after Load latest; `opened` is null while it waits for the body. */
  const [state, setState] = useState<{ opened: ({ revision: number } & DesignDraft) | null; session: number }>({ opened: null, session: 0 })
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
      setState({ opened: { revision: held.revision, frames: parseDesignBody(held).frames }, session: state.session })
    } catch {
      toast.error(`${design.title} could not be opened.`)
      onClose()
    }
  }, [design, held, state, onClose])

  const save = useCallback((draft: DesignDraft, baseRevision: number, editId: string) => canvasRequest(
    requestEvents,
    (requestId) => onSave({ designId, editId, baseRevision, frames: [...draft.frames] }, requestId),
    (response) => (response.type === 'canvas_design_saved' ? response.revision : undefined),
    { unanswered: 'The server did not answer. Your latest edits may not be saved.', offline: 'Not connected. Your latest edits were not saved.' },
  ), [designId, onSave, requestEvents])

  if (state.opened === null || design === undefined) return null
  return (
    <CanvasEditor
      key={state.session}
      title={design.title}
      revision={design.revision}
      opened={state.opened}
      save={save}
      onClose={onClose}
      onReload={() => setState({ opened: null, session: state.session + 1 })}
    />
  )
}
