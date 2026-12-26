import type { WebContents } from 'electron'
import { BrowserCursor } from './browserCursor'
import type { BrowserCursorFrame } from './browserCursorRenderer'
import { withBrowserPainting } from './browserPainting'
import { BROWSER_AGENT_STOPPED_MESSAGE, BROWSER_HUMAN_INTERRUPTED_MESSAGE } from './browserValues'

const NATIVE_INPUT_GRACE_MS = 1_000

interface ExpectedMouseEvent {
  type: 'mouseDown' | 'mouseUp'
  button: 'left'
  x: number
  y: number
  expiresAt: number
}

interface ExpectedKeyEvent {
  type: string
  key: string
  expiresAt: number
}

/** Native events may arrive after the CDP acknowledgement and the next dispatch, so they queue. */
interface HumanInputWatcher {
  expectedMouse: ExpectedMouseEvent[]
  expectedKey: ExpectedKeyEvent[]
  dispose(): void
}

const sessions = new WeakMap<WebContents, BrowserInputAction>()
const watchers = new WeakMap<WebContents, HumanInputWatcher>()
const viewportScales = new WeakMap<WebContents, number>()
const stopGenerations = new WeakMap<WebContents, number>()
const humanInterrupts = new WeakMap<WebContents, number>()
const layouts = new WeakMap<WebContents, Promise<void>>()
const activeInputs = new WeakMap<WebContents, Set<Promise<void>>>()

const bump = (counts: WeakMap<WebContents, number>, contents: WebContents): void => {
  counts.set(contents, (counts.get(contents) ?? 0) + 1)
}

/** Takes the event the agent itself dispatched off the queue; false means a person made it. */
function takeExpected<T extends { expiresAt: number }>(queue: T[], matches: (expected: T) => boolean): boolean {
  const now = Date.now()
  while (queue.length > 0 && queue[0]!.expiresAt <= now) queue.shift()
  const index = queue.findIndex((expected) => expected.expiresAt > now && matches(expected))
  if (index === -1) return false
  queue.splice(index, 1)
  return true
}

function forget<T>(queue: T[], expected: T | undefined): void {
  const index = expected === undefined ? -1 : queue.indexOf(expected)
  if (index !== -1) queue.splice(index, 1)
}

/**
 * Watches human mouse, wheel and keyboard events until a person acts or input is stopped,
 * independent of individual BrowserInputAction lifetimes (which retire on navigation).
 * That ensures human input between steps of a multi-step run always advances the counter.
 */
function ensureHumanInputWatcher(contents: WebContents): HumanInputWatcher {
  const existing = watchers.get(contents)
  if (existing !== undefined) return existing
  const expectedMouse: ExpectedMouseEvent[] = []
  const expectedKey: ExpectedKeyEvent[] = []

  const recordHumanInput = () => {
    bump(stopGenerations, contents)
    if (!contents.isDestroyed()) bump(humanInterrupts, contents)
    watcher.dispose()
    sessions.get(contents)?.interrupt()
  }

  const mouse = (_event: Electron.Event, event: Electron.MouseInputEvent) => {
    if (!['mouseDown', 'mouseUp', 'mouseWheel'].includes(event.type)) return
    const own = takeExpected(expectedMouse, (expected) =>
      event.type === expected.type && event.button === expected.button &&
      Math.abs(event.x - expected.x) <= 1 && Math.abs(event.y - expected.y) <= 1)
    if (!own) recordHumanInput()
  }

  const key = (_event: Electron.Event, input: Electron.Input) => {
    const own = takeExpected(expectedKey, (expected) =>
      input.type === expected.type && input.key === expected.key &&
      !input.shift && !input.control && !input.alt && !input.meta && !input.isAutoRepeat)
    if (!own) recordHumanInput()
  }

  const destroyed = () => {
    watcher.dispose()
    const session = sessions.get(contents)
    if (session === undefined) return
    bump(stopGenerations, contents)
    session.interrupt()
  }

  const watcher: HumanInputWatcher = {
    expectedMouse,
    expectedKey,
    dispose() {
      if (watchers.get(contents) === watcher) watchers.delete(contents)
      contents.off('before-mouse-event', mouse)
      contents.off('before-input-event', key)
      contents.off('destroyed', destroyed)
    },
  }
  watchers.set(contents, watcher)
  contents.on('before-mouse-event', mouse)
  contents.on('before-input-event', key)
  contents.on('destroyed', destroyed)
  return watcher
}

/** Monotonic count of human input interruptions on this page, for multi-step run guards. */
export function humanInterruptGeneration(contents: WebContents): number {
  if (!contents.isDestroyed()) ensureHumanInputWatcher(contents)
  return humanInterrupts.get(contents) ?? 0
}

/** CDP mouse coordinates address Electron's scaled surface; DOM targets remain in CSS pixels. */
export function setBrowserInputScale(contents: WebContents, scale: number): void {
  viewportScales.set(contents, scale)
}

/** Keep the measured target in place until dispatched input has finished. */
export async function waitForBrowserInputIdle(contents: WebContents): Promise<void> {
  const pending = activeInputs.get(contents)
  while (pending?.size) await Promise.all(pending)
}

/** Reserve layout before waiting, so the next input cannot measure a half-applied viewport. */
export async function withBrowserLayout(contents: WebContents, work: () => void | Promise<void>): Promise<void> {
  const previous = layouts.get(contents)
  const task = (async () => {
    await previous
    await waitForBrowserInputIdle(contents)
    if (!contents.isDestroyed()) await work()
  })()
  const settled = task.catch(() => {})
  layouts.set(contents, settled)
  try { await task }
  finally { if (layouts.get(contents) === settled) layouts.delete(contents) }
}

/** Ends cursor ownership and interrupts any input still in flight. */
export async function stopBrowserInput(contents: WebContents): Promise<void> {
  bump(stopGenerations, contents)
  watchers.get(contents)?.dispose()
  await sessions.get(contents)?.stop()
}

/** One action may finish its dispatched input, but never continue after human input. */
export async function withBrowserInput<T>(contents: WebContents, work: (input: BrowserInputAction) => Promise<T>): Promise<T> {
  const generation = stopGenerations.get(contents) ?? 0
  while (layouts.has(contents)) await layouts.get(contents)
  if (generation !== (stopGenerations.get(contents) ?? 0)) throw new Error(BROWSER_AGENT_STOPPED_MESSAGE)
  const watcher = ensureHumanInputWatcher(contents)
  const previous = sessions.get(contents)
  if (previous?.retired) void previous.dispose()
  const input = sessions.get(contents) ?? new BrowserInputAction(contents, watcher)
  sessions.set(contents, input)
  const pending = activeInputs.get(contents) ?? new Set<Promise<void>>()
  activeInputs.set(contents, pending)
  let finish = () => {}
  const done = new Promise<void>((resolve) => { finish = resolve })
  pending.add(done)
  try {
    const result = await withBrowserPainting(contents, () => work(input))
    input.check()
    return result
  } finally {
    pending.delete(done)
    finish()
    if (input.retired) await input.dispose()
  }
}

class BrowserInputAction {
  private readonly controller = new AbortController()
  retired = false
  private readonly cursor: BrowserCursor

  constructor(
    private readonly contents: WebContents,
    private readonly watcher: HumanInputWatcher,
  ) {
    this.cursor = new BrowserCursor(contents)
    contents.on('did-start-navigation', this.navigation)
  }

  /** A person used the page, or the page went away: abort what is in flight and drop the cursor. */
  interrupt(): void {
    this.controller.abort(new Error(BROWSER_HUMAN_INTERRUPTED_MESSAGE))
    void this.dispose()
  }

  private readonly navigation = (_event: Electron.Event, _url: string, _inPlace: boolean, mainFrame: boolean) => {
    if (mainFrame && !_inPlace) {
      this.retired = true
      void this.cursor.clear()
    }
  }

  async showCursor(phase: BrowserCursorFrame['phase'], point: { x: number; y: number }): Promise<void> {
    this.check()
    await this.cursor.show(phase, point)
    this.check()
  }

  check(): void { this.controller.signal.throwIfAborted() }

  async send(method: string, params?: Record<string, unknown>): Promise<unknown> {
    this.check()
    const result = await this.dispatch(method, params)
    this.check()
    return result
  }

  /** Releases held keys/buttons even when the action was interrupted. */
  async dispatch(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const expiresAt = Date.now() + NATIVE_INPUT_GRACE_MS
    if (method === 'Input.dispatchMouseEvent' && params) {
      const scale = viewportScales.get(this.contents) ?? 1
      params = { ...params,
        x: typeof params.x === 'number' && params.x >= 0 ? params.x * scale : params.x,
        y: typeof params.y === 'number' && params.y >= 0 ? params.y * scale : params.y,
      }
    }
    const zoom = this.contents.getZoomFactor()
    const mouse: ExpectedMouseEvent | undefined = method === 'Input.dispatchMouseEvent' && params ? {
      type: params.type === 'mousePressed' ? 'mouseDown' : 'mouseUp',
      button: 'left', x: Number(params.x) * zoom, y: Number(params.y) * zoom, expiresAt,
    } : undefined
    const key: ExpectedKeyEvent | undefined = method === 'Input.dispatchKeyEvent' && params
      ? { type: params.type === 'rawKeyDown' ? 'keyDown' : String(params.type), key: String(params.key), expiresAt }
      : undefined
    if (mouse) this.watcher.expectedMouse.push(mouse)
    if (key) this.watcher.expectedKey.push(key)
    try {
      return await this.contents.debugger.sendCommand(method, params)
    } catch (error) {
      forget(this.watcher.expectedMouse, mouse)
      forget(this.watcher.expectedKey, key)
      throw error
    }
  }

  async evaluate(expression: string): Promise<unknown> {
    const response = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }) as {
      exceptionDetails?: unknown; result?: { value?: unknown }
    }
    if (response.exceptionDetails !== undefined) throw new Error('The browser page rejected the action.')
    return response.result?.value
  }

  async wait(work: Promise<void>): Promise<void> {
    this.check()
    let interrupt = () => {}
    const interrupted = new Promise<never>((_resolve, reject) => {
      interrupt = () => reject(this.controller.signal.reason)
      this.controller.signal.addEventListener('abort', interrupt, { once: true })
    })
    try { await Promise.race([work, interrupted]); this.check() }
    finally { this.controller.signal.removeEventListener('abort', interrupt) }
  }

  get signal(): AbortSignal { return this.controller.signal }

  get interrupted(): boolean { return this.controller.signal.aborted }

  async stop(): Promise<void> {
    this.controller.abort(new Error(BROWSER_AGENT_STOPPED_MESSAGE))
    await this.dispose()
  }

  async dispose(): Promise<void> {
    this.retired = true
    if (sessions.get(this.contents) === this) sessions.delete(this.contents)
    this.contents.off('did-start-navigation', this.navigation)
    await this.cursor.clear()
  }
}
