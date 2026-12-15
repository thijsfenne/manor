import { execFile, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { ipcMain, type BrowserWindow } from 'electron'

/** Written out again in the preload; `smoke:preload` proves the two agree. */
export const COMPOSER_SUGGESTION_CHANNEL = 'manor:composer:suggest'

export type ComposerSuggestionInput = {
  messages: { role: 'user' | 'assistant'; text: string }[]
  draft: string
}

/** `window.manorSuggestions`: the whole proposed user message, draft included, or null. */
export type ManorSuggestions = {
  suggest(input: ComposerSuggestionInput): Promise<string | null>
}

const MAX_MESSAGES = 6
const MAX_MESSAGE_LENGTH = 600
const MAX_DRAFT_LENGTH = 200
const TIMEOUT_MS = 8_000
/** Far above one chat sentence; a helper that writes more is killed. */
const MAX_OUTPUT_BYTES = 16 * 1024
const MIN_MACOS = 26

/** A copy holding only the known fields, or null for anything malformed or over a limit. */
export function parseSuggestionInput(value: unknown): ComposerSuggestionInput | null {
  if (typeof value !== 'object' || value === null) return null
  const { messages, draft } = value as Record<string, unknown>
  if (typeof draft !== 'string' || draft.length > MAX_DRAFT_LENGTH) return null
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) return null
  const parsed: ComposerSuggestionInput['messages'] = []
  for (const message of messages as unknown[]) {
    if (typeof message !== 'object' || message === null) return null
    const { role, text } = message as Record<string, unknown>
    if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string' || text.length > MAX_MESSAGE_LENGTH) return null
    parsed.push({ role, text })
  }
  return { messages: parsed, draft }
}

/** The compiled helper, or null where it cannot run or the build skipped it. */
export function composerSuggestionHelper(host: {
  platform: NodeJS.Platform
  systemVersion: string
  packaged: boolean
  resourcesPath: string
  distPath: string
}): string | null {
  if (host.platform !== 'darwin' || !(Number.parseInt(host.systemVersion, 10) >= MIN_MACOS)) return null
  const helper = path.join(host.packaged ? host.resourcesPath : host.distPath, 'native', 'composer-suggestion')
  return existsSync(helper) ? helper : null
}

/**
 * Runs the on-device helper, one process per request. A newer request kills the one
 * before it. Every failure is null and nothing is logged: the input is chat content,
 * and a missing suggestion needs no explanation.
 */
export class ComposerSuggester {
  private current: ChildProcess | null = null

  constructor(private readonly helper: string | null, private readonly timeoutMs = TIMEOUT_MS) {}

  suggest(input: ComposerSuggestionInput): Promise<string | null> {
    this.stop()
    const { helper } = this
    if (helper === null) return Promise.resolve(null)
    return new Promise((resolve) => {
      try {
        const child = execFile(helper, [], {
          encoding: 'utf8', timeout: this.timeoutMs, killSignal: 'SIGKILL', maxBuffer: MAX_OUTPUT_BYTES,
        }, (error, stdout) => {
          const superseded = this.current !== child
          if (!superseded) this.current = null
          resolve(superseded || error !== null ? null : stdout.trim() || null)
        })
        this.current = child
        // A helper that exits without reading its input closes the pipe; its exit decides the result.
        child.stdin?.on('error', () => undefined)
        child.stdin?.end(JSON.stringify(input))
      } catch {
        resolve(null)
      }
    })
  }

  stop(): void {
    this.current?.kill('SIGKILL')
    this.current = null
  }
}

export function registerComposerSuggestionIpc(owner: () => BrowserWindow | null, suggester: Pick<ComposerSuggester, 'suggest'>): void {
  ipcMain.handle(COMPOSER_SUGGESTION_CHANNEL, (event, value: unknown) => {
    const window = owner()
    if (
      window === null || window.isDestroyed() ||
      event.sender.id !== window.webContents.id || event.senderFrame !== window.webContents.mainFrame
    ) {
      throw new Error('Composer suggestion IPC came from outside the Manor window.')
    }
    const input = parseSuggestionInput(value)
    return input === null ? null : suggester.suggest(input)
  })
}
