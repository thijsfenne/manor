import { randomUUID } from 'node:crypto'
import { CANVAS_PICTURE_MAX_CHARS, type CanvasFrame, type ServerMessage } from '@manor/contracts'

/** Below the canvas MCP server's 15 seconds for its broker call, so this message reaches the model. */
const DEFAULT_TIMEOUT_MS = 10_000
const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/

export const NO_CANVAS_WINDOW = 'No Manor window is open to draw the picture. Work from the outline of read_canvas.'

/** A frame drawn by a web window: a PNG data URL and its size relative to the frame. */
export type CanvasPicture = { picture: string; scale: number }

export interface CanvasPictureHost {
  send(payload: string): void
}

interface PendingPicture {
  host: CanvasPictureHost
  resolve(picture: CanvasPicture): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

const notDrawn = (reason: string) => new Error(`The picture could not be drawn: ${reason.trim().replace(/\.+$/, '')}.`)

/**
 * Asks one open web window to draw a canvas frame, because the server cannot. Every web
 * window registers on connect; the most recent one is asked, and only its answer counts.
 */
export class CanvasPictures {
  private readonly hosts: CanvasPictureHost[] = []
  private readonly pending = new Map<string, PendingPicture>()

  constructor(private readonly timeoutMs = DEFAULT_TIMEOUT_MS) {}

  register(host: CanvasPictureHost): void {
    const at = this.hosts.indexOf(host)
    if (at !== -1) this.hosts.splice(at, 1)
    this.hosts.push(host)
  }

  unregister(host: CanvasPictureHost): void {
    const at = this.hosts.indexOf(host)
    if (at !== -1) this.hosts.splice(at, 1)
    for (const [requestId, pending] of this.pending) {
      if (pending.host !== host) continue
      this.finish(requestId, pending)
      pending.reject(notDrawn('the Manor window closed before it answered'))
    }
  }

  settle(host: CanvasPictureHost, answer: { requestId: string; ok: boolean; picture?: string; scale?: number; error?: string }): void {
    const pending = this.pending.get(answer.requestId)
    if (pending === undefined || pending.host !== host) return
    this.finish(answer.requestId, pending)
    if (!answer.ok) {
      pending.reject(notDrawn(answer.error ?? 'the Manor window gave no reason'))
      return
    }
    const { picture, scale } = answer
    if (picture === undefined || picture.length > CANVAS_PICTURE_MAX_CHARS || !PNG_DATA_URL.test(picture)) {
      pending.reject(notDrawn('the Manor window did not send a PNG picture'))
      return
    }
    if (scale === undefined || !Number.isFinite(scale) || scale <= 0 || scale > 1) {
      pending.reject(notDrawn('the Manor window sent an invalid scale'))
      return
    }
    pending.resolve({ picture, scale })
  }

  picture(frame: CanvasFrame): Promise<CanvasPicture> {
    const host = this.hosts.at(-1)
    if (host === undefined) return Promise.reject(new Error(NO_CANVAS_WINDOW))
    const requestId = randomUUID()
    const message: ServerMessage = { type: 'canvas_picture_request', requestId, frame }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(notDrawn('the Manor window did not answer in time'))
      }, this.timeoutMs)
      timer.unref?.()
      this.pending.set(requestId, { host, resolve, reject, timer })
      try {
        host.send(JSON.stringify(message))
      } catch {
        this.finish(requestId, { host, resolve, reject, timer })
        reject(notDrawn('the request could not reach the Manor window'))
      }
    })
  }

  private finish(requestId: string, pending: PendingPicture): void {
    clearTimeout(pending.timer)
    this.pending.delete(requestId)
  }
}
