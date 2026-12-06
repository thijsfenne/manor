import type { ServerMessage } from '@manor/contracts'
import { WebSocket } from 'ws'

export const MAX_SOCKET_BACKLOG_BYTES = 8 * 1024 * 1024

/** A chat's transcript, whole or a stretch of it, is one large reply; anything else is a live frame. */
export const socketKind = (message: ServerMessage): 'frame' | 'snapshot' =>
  message.type === 'snapshot' || message.type === 'older_events' ? 'snapshot' : 'frame'

/** Snapshots can be large; live frames still disconnect a client that cannot drain. */
export function sendSocketPayload(
  socket: Pick<WebSocket, 'readyState' | 'bufferedAmount' | 'send' | 'terminate'>,
  payload: string,
  kind: 'frame' | 'snapshot' = 'frame',
): void {
  if (socket.readyState !== WebSocket.OPEN) return
  if (kind !== 'snapshot' && socket.bufferedAmount > 0 && socket.bufferedAmount + Buffer.byteLength(payload) > MAX_SOCKET_BACKLOG_BYTES) {
    // terminate frees the queued bytes immediately. The normal reconnect requests
    // a snapshot; it does not replay user actions or hold up other clients.
    socket.terminate()
    return
  }
  socket.send(payload)
}
