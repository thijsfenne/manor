import { useCallback, useEffect, useRef, useState } from 'react'
import type { ServerMessage } from '@manor/contracts'

export type RequestResponse =
  | Extract<ServerMessage, { type: 'ack' }>
  | (Extract<ServerMessage, { type: 'project_memory' }> & { requestId: string })
  | (Extract<ServerMessage, { type: 'chat_summary' }> & { requestId: string })
  | (Extract<ServerMessage, { type: 'bot_notes' }> & { requestId: string })
  | (Extract<ServerMessage, { type: 'notice' }> & { requestId: string })
  | Extract<ServerMessage, { type: 'reply_prediction' }>
  | Extract<ServerMessage, { type: 'search_results' }>
  | Extract<ServerMessage, { type: 'chat_find_results' }>
  | (Extract<ServerMessage, { type: 'project_created' }> & { requestId: string })
  | (Extract<ServerMessage, { type: 'canvas_design_saved' }> & { requestId: string })
  | (Extract<ServerMessage, { type: 'canvas_design_created' }> & { requestId: string })

export interface RequestEvents {
  /** A listener returns true for a notice it shows in place, so the workspace toast stays quiet. */
  subscribe: (listener: (response: RequestResponse) => boolean | void) => () => void
  /** Requests still owed an answer. A connection that drops refuses each of them. */
  waiting?: Set<string>
}

interface RequestCallbacks {
  onAck?: () => void
  onNotice?: (notice: Extract<ServerMessage, { type: 'notice' }>) => void
  /** The caller shows the notice itself; the workspace does not toast it too. */
  noticeInPlace?: boolean
}

interface PendingRequest extends RequestCallbacks {
  requestId: string
}

export const requestOutcome = (
  requestId: string,
  response: RequestResponse,
): 'ack' | 'notice' | null =>
  response.requestId === requestId && (response.type === 'ack' || response.type === 'notice')
    ? response.type
    : null

/**
 * Owns one UI request from send through its explicit server answer. Broadcast state
 * still updates the view, but it no longer doubles as the completion signal.
 */
export function useRequest(events: RequestEvents) {
  const current = useRef<PendingRequest | null>(null)
  const [pending, setPending] = useState(false)

  useEffect(
    () => events.subscribe((response) => {
      const request = current.current
      if (request === null || requestOutcome(request.requestId, response) === null) return
      current.current = null
      events.waiting?.delete(request.requestId)
      setPending(false)
      if (response.type === 'ack') request.onAck?.()
      else if (response.type === 'notice') {
        request.onNotice?.(response)
        return request.noticeInPlace === true
      }
      return undefined
    }),
    [events],
  )

  const cancel = useCallback(() => {
    if (current.current !== null) events.waiting?.delete(current.current.requestId)
    current.current = null
    setPending(false)
  }, [events])

  // Nothing is left to hear the answer once the asking view is gone.
  useEffect(() => () => {
    if (current.current !== null) events.waiting?.delete(current.current.requestId)
  }, [events])

  const start = useCallback(
    (send: (requestId: string) => boolean, callbacks: RequestCallbacks = {}) => {
      if (current.current !== null) return false
      const requestId = crypto.randomUUID()
      current.current = { requestId, ...callbacks }
      setPending(true)
      if (send(requestId)) {
        events.waiting?.add(requestId)
        return true
      }
      current.current = null
      setPending(false)
      return false
    },
    [events],
  )

  return { pending, start, cancel }
}
