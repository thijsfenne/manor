import { parseLayerTree } from '@manor/canvas'
import type { CanvasFrame, CanvasFrameSummary } from '@manor/contracts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from '../notices'
import type { RequestEvents } from '../useRequest'
import type { CanvasHandEditRequest } from '../useWorkspace'
import { canvasRequest } from './canvasRequest'
import { CanvasEditor } from './editor/CanvasEditor'
import type { Draft } from './editor/editorModel'

interface FrameEditorHostProps {
  /** The chat the frame belongs to, or null for a frame that belongs to none. */
  chatId: string | null
  frameId: string
  /** The frame as its list names it now; undefined until a frame made just now is listed, and again once it is gone. */
  frame: CanvasFrameSummary | undefined
  /** The newest body this client holds for the frame. The view that opens the editor keeps asking for it. */
  held: CanvasFrame | null | undefined
  /** Stores a frame edited by hand; the answer comes on `requestEvents` under the request id. */
  onSave: (edit: CanvasHandEditRequest, requestId: string) => boolean
  requestEvents: RequestEvents
  onClose: () => void
}

/**
 * The full screen editor on one frame, from whichever list it was opened. It opens once
 * the body of the listed revision is here, so a frame made a moment ago opens as soon as
 * it is listed, and Load latest opens it again on the newest revision.
 */
export function FrameEditorHost({ chatId, frameId, frame, held, onSave, requestEvents, onClose }: FrameEditorHostProps) {
  /** `session` remounts the editor after Load latest; `opened` is null while it waits for the body. */
  const [state, setState] = useState<{ opened: ({ revision: number } & Draft) | null; session: number }>({ opened: null, session: 0 })
  const listed = useRef(false)
  useEffect(() => {
    if (frame === undefined) {
      // Listed before and gone now: the frame was removed while it was open.
      if (listed.current) onClose()
      return
    }
    listed.current = true
    if (state.opened !== null || held === undefined) return
    if (held !== null && held.revision !== frame.revision) return
    try {
      if (held === null) throw new Error('unreadable')
      const { revision, title, width, height, style } = held
      setState({ opened: { revision, title, width, height, style, tree: parseLayerTree(held.tree) }, session: state.session })
    } catch {
      toast.error(`${frame.title} could not be opened.`)
      onClose()
    }
  }, [frame, held, state, onClose])

  const save = useCallback((draft: Draft, baseRevision: number, editId: string) => canvasRequest(
    requestEvents,
    (requestId) => onSave({ chatId, frameId, editId, baseRevision, ...draft }, requestId),
    (response) => (response.type === 'canvas_frame_saved' ? response.revision : undefined),
    { unanswered: 'The server did not answer. Your latest edits may not be saved.', offline: 'Not connected. Your latest edits were not saved.' },
  ), [chatId, frameId, onSave, requestEvents])

  if (state.opened === null || frame === undefined) return null
  return (
    <CanvasEditor
      key={state.session}
      revision={frame.revision}
      opened={state.opened}
      save={save}
      onClose={onClose}
      onReload={() => setState({ opened: null, session: state.session + 1 })}
    />
  )
}
