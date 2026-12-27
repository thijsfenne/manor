import type { Socket } from 'node:net'
import type { WebSocket } from 'ws'

/**
 * Hangs up on half-open sockets: each round pings every client and drops one whose
 * connection brought in no byte since the round before. Bytes count, not the pong alone:
 * a pong waits behind the message the client is sending, and a large attachment on a slow
 * uplink takes longer than a round.
 */
export function createSocketPings(clients: Set<WebSocket>) {
  const heard = new WeakMap<WebSocket, { connection: Pick<Socket, 'bytesRead'>; bytes: number }>()
  return {
    watch(client: WebSocket, connection: Pick<Socket, 'bytesRead'>) {
      heard.set(client, { connection, bytes: -1 })
    },
    round() {
      for (const client of clients) {
        const held = heard.get(client)
        if (held === undefined || held.connection.bytesRead === held.bytes) {
          client.terminate()
          clients.delete(client)
          continue
        }
        held.bytes = held.connection.bytesRead
        client.ping()
      }
    },
  }
}
