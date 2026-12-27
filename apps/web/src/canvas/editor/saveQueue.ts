import { UnansweredError } from '../canvasRequest'
import type { DesignDraft } from './editorModel'

/** How long the editor waits after the last change before it stores the frame. */
export const SAVE_IDLE_MS = 1200

/** How long a save that got no answer waits before it is tried again. */
export const SAVE_RETRY_MS = 5000

export type SaveState = 'saved' | 'saving' | 'unsaved' | 'failed'

type SaveQueueOptions = {
  /** The revision the editor opened on. */
  baseRevision: number
  /** Sends one save over the given revision; resolves with the revision it made, rejects with the reason it was refused. */
  send: (draft: DesignDraft, baseRevision: number) => Promise<number>
  onState: (state: SaveState, reason?: string) => void
  idleMs?: number
}

/**
 * Turns the editor's many small changes into few stored revisions. A change waits for a
 * pause, then the newest draft is sent; one save is on its way at a time, and a change
 * made meanwhile goes in the next. The server keeps every save of one editor opening as
 * one revision, so this only sets how often the stored frame catches up. A refused save
 * stops the queue: the frame changed under the editor, and saving again would overwrite it.
 * One that got no answer, as on a lost connection, is tried again until it does.
 */
export function createSaveQueue({ baseRevision, send, onState, idleMs = SAVE_IDLE_MS }: SaveQueueOptions) {
  let base = baseRevision
  let pending: DesignDraft | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight: Promise<void> | null = null
  let failed = false
  let retrying = false

  function clearTimer() {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  function run(): Promise<void> {
    clearTimer()
    if (inFlight !== null || pending === null || failed) return inFlight ?? Promise.resolve()
    const draft = pending
    pending = null
    if (!retrying) onState('saving')
    inFlight = send(draft, base).then(
      (revision) => {
        base = revision
        inFlight = null
        retrying = false
        if (pending === null) onState('saved')
        else return run()
        return undefined
      },
      (error: unknown) => {
        inFlight = null
        const reason = error instanceof Error ? error.message : String(error)
        if (error instanceof UnansweredError) {
          pending ??= draft
          if (!retrying) onState('failed', reason)
          retrying = true
          timer = setTimeout(() => void run(), SAVE_RETRY_MS)
          return
        }
        failed = true
        onState('failed', reason)
      },
    )
    return inFlight
  }

  return {
    /** The draft to store once the user pauses. */
    change(draft: DesignDraft) {
      if (failed) return
      pending = draft
      if (retrying) return
      onState('unsaved')
      clearTimer()
      if (inFlight === null) timer = setTimeout(() => void run(), idleMs)
    },
    /** Stores what is waiting now, and resolves once nothing is on its way, or once only a retry is left. */
    async flush() {
      do {
        if (failed || (pending === null && inFlight === null)) return
        await run()
      } while (!retrying)
    },
    /** The revision the next save goes over: the newest this editor stored, or the one it opened on. */
    get baseRevision() {
      return base
    },
  }
}
