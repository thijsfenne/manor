import { QUICK_ASK_PATH, QuickAskServerMessageSchema, type QuickAskClientMessage, type QuickAskLast, type QuickAskServerMessage } from '@manor/contracts'
import { desktopLocalAccess } from '../desktopBrowser'
import { resolveWebSocketUrl } from '../webSocketUrl'

const RETRY_MS = 500
const MAX_RETRY_MS = 10_000

export type QuickAskHouse = Omit<Extract<QuickAskServerMessage, { type: 'house' }>, 'type'>

export interface ConnectionState {
  online: boolean
  /** Kept through a lost connection, so the window still knows whose face to show. */
  house: QuickAskHouse | null
  last: QuickAskLast | null
}

/**
 * The quick ask window's own socket, open for as long as the page is loaded. The server
 * holds the conversations; this holds none, and what it carries it hands straight on.
 */
export class QuickAskConnection {
  private state: ConnectionState = { online: false, house: null, last: null }
  private readonly watchers = new Set<() => void>()
  private readonly listeners = new Set<(message: QuickAskServerMessage) => void>()
  private socket: WebSocket | null = null
  private retry: ReturnType<typeof setTimeout> | undefined
  private attempt = 0

  readonly subscribe = (watcher: () => void): (() => void) => {
    this.watchers.add(watcher)
    return () => { this.watchers.delete(watcher) }
  }

  readonly getState = (): ConnectionState => this.state

  onMessage(listener: (message: QuickAskServerMessage) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** The window opened. Bots, settings and the kept conversation may have changed since. */
  hello(): void {
    if (!this.send({ type: 'hello' })) {
      this.attempt = 0
      this.connect()
    }
  }

  /** False when there is no server to send to. */
  send(message: QuickAskClientMessage): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false
    this.socket.send(JSON.stringify(message))
    return true
  }

  private connect(): void {
    if (this.socket !== null) return
    clearTimeout(this.retry)
    const url = new URL(resolveWebSocketUrl(import.meta.env.VITE_MANOR_WS, window.location))
    url.pathname = QUICK_ASK_PATH
    // Held by the first await, so a second call cannot open a second socket.
    const pending = {} as WebSocket
    this.socket = pending
    void (desktopLocalAccess()?.() ?? Promise.resolve(null)).catch(() => null).then((token) => {
      if (this.socket !== pending) return
      if (token !== null) url.searchParams.set('token', token)
      const socket = new WebSocket(url)
      this.socket = socket
      socket.onopen = () => {
        this.attempt = 0
        this.set({ online: true })
        this.send({ type: 'hello' })
      }
      socket.onmessage = (event) => this.heard(String(event.data))
      socket.onclose = () => {
        this.socket = null
        this.set({ online: false })
        this.retry = setTimeout(() => this.connect(), Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** this.attempt))
        this.attempt += 1
      }
    })
  }

  private heard(raw: string): void {
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      return
    }
    const parsed = QuickAskServerMessageSchema.safeParse(json)
    if (!parsed.success) return
    const message = parsed.data
    if (message.type === 'house') this.set({ house: { bots: message.bots, dictation: message.dictation } })
    else if (message.type === 'last') this.set({ last: message.last })
    for (const listener of this.listeners) listener(message)
  }

  private set(change: Partial<ConnectionState>): void {
    this.state = { ...this.state, ...change }
    for (const watcher of this.watchers) watcher()
  }
}
