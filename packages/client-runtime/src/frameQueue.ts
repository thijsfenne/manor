/** `requestAnimationFrame` and its cancel, injected so tests can drive the clock. */
export interface FrameScheduler {
  request: (run: () => void) => number
  cancel: (handle: number) => void
}

export type Urgent<T> = (item: T) => boolean

const MAX_WAITING = 512

export interface FrameQueue<T> {
  push: (item: T) => void
  flush: () => void
}

/**
 * Applies incoming transport messages at most once per visible frame while
 * preserving their exact arrival order. A capped backlog and urgent escape hatch
 * keep the queue safe when a platform suspends its animation clock.
 */
export function createFrameQueue<T>(
  apply: (items: T[]) => void,
  scheduler: FrameScheduler,
  urgent: Urgent<T> = () => false,
): FrameQueue<T> {
  let waiting: T[] = []
  let frame: number | null = null

  const flush = () => {
    if (frame !== null) {
      scheduler.cancel(frame)
      frame = null
    }
    if (waiting.length === 0) return
    const batch = waiting
    waiting = []
    apply(batch)
  }

  return {
    push: (item) => {
      waiting.push(item)
      if (waiting.length >= MAX_WAITING || urgent(item)) {
        flush()
        return
      }
      if (frame === null) frame = scheduler.request(flush)
    },
    flush,
  }
}

export const animationFrames: FrameScheduler = {
  request: (run) => requestAnimationFrame(run),
  cancel: (handle) => cancelAnimationFrame(handle),
}

/**
 * Animation frames with a timer behind them while `wanted` says so. A hidden window gets
 * no frames, so its queue holds everything until the next urgent message. That is right
 * for a repaint nobody sees, and wrong for a status drawn outside the window: the notch
 * shows what runs while the window is hidden, so with it on a batch waits `ms` at most.
 */
export function framesWithDeadline(frames: FrameScheduler, ms: number, wanted: () => boolean): FrameScheduler {
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  const settle = (handle: number) => {
    clearTimeout(timers.get(handle))
    timers.delete(handle)
  }
  return {
    request: (run) => {
      const handle = frames.request(() => {
        settle(handle)
        run()
      })
      if (wanted()) {
        timers.set(handle, setTimeout(() => {
          timers.delete(handle)
          frames.cancel(handle)
          run()
        }, ms))
      }
      return handle
    },
    cancel: (handle) => {
      settle(handle)
      frames.cancel(handle)
    },
  }
}
