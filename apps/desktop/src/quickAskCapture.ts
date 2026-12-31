import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { QuickAskOver, QuickAskRect, QuickAskShot } from '@manor/contracts'

/** Legible text on a full screen, and well inside what one message may carry. */
const MAX_SIDE = 2_000
const TAKE_TIMEOUT_MS = 8_000
const FAILED = 'Manor could not take a picture.'

export interface PictureRequest {
  kind: QuickAskOver['kind']
  /** Bundle ids that may be in no picture. */
  protected: string[]
  hostPid: number
  /** Manor's own windows that take the picture and must not be in it. */
  hideWindows: number[]
  /** The app to picture instead of the one in front, for `window`. */
  pid?: number
  display?: number
  /** In points of the whole desktop, for `area`. */
  rect?: QuickAskRect
}

/** A missing permission also says which app was in front, to picture once it is granted. */
export type TakenShot = Exclude<QuickAskShot, { state: 'no-permission' }> | { state: 'no-permission'; pid?: number }

/** The helper this app carries, or null off macOS and in a build without one. */
export function captureHelperPath(options: { packaged: boolean; resourcesPath: string; appPath: string; platform?: NodeJS.Platform }): string | null {
  if ((options.platform ?? process.platform) !== 'darwin') return null
  const helper = options.packaged
    ? path.join(options.resourcesPath, 'capture', 'manor-capture')
    : path.join(options.appPath, '.capture-helper', 'manor-capture')
  return existsSync(helper) ? helper : null
}

type SpawnHelper = (helper: string, args: string[]) => ChildProcess
const spawnHelper: SpawnHelper = (helper, args) => spawn(helper, args, { stdio: ['pipe', 'pipe', 'ignore'] })

/**
 * One picture from one helper process, over its pipes and never through a file. The
 * bounds that come with a window are in points of the whole desktop.
 */
export function takePicture(helper: string | null, request: PictureRequest, spawnFn: SpawnHelper = spawnHelper): Promise<TakenShot> {
  if (helper === null) return Promise.resolve({ state: 'none' })
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = spawnFn(helper, [])
    } catch {
      resolve({ state: 'failed', message: FAILED })
      return
    }
    const heard: Buffer[] = []
    const timer = setTimeout(() => child.kill('SIGKILL'), TAKE_TIMEOUT_MS)
    child.once('error', () => undefined)
    child.stdin?.on('error', () => undefined)
    child.stdout?.on('data', (chunk: Buffer) => heard.push(chunk))
    child.once('close', () => {
      clearTimeout(timer)
      resolve(shotFrom(request.kind, Buffer.concat(heard).toString('utf8')))
    })
    child.stdin?.end(`${JSON.stringify({ ...request, maxSide: MAX_SIDE })}\n`)
  })
}

/** Puts Manor in System Settings' Screen Recording list, where the user turns it on. */
export function requestScreenAccess(helper: string | null, spawnFn: SpawnHelper = spawnHelper): Promise<void> {
  if (helper === null) return Promise.resolve()
  return new Promise((resolve) => {
    const child = spawnFn(helper, ['--request-access'])
    const timer = setTimeout(resolve, 1_500)
    child.once('error', () => undefined)
    child.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/** The shortcuts macOS answers itself, spelled as Manor stores one; none when they cannot be read. */
export function macShortcuts(helper: string | null): Promise<string[]> {
  if (helper === null) return Promise.resolve([])
  return new Promise((resolve) => {
    execFile(helper, ['--macos-shortcuts'], { timeout: 3_000 }, (error, stdout) => {
      try {
        const names: unknown = error === null ? JSON.parse(stdout) : []
        resolve(Array.isArray(names) ? names.filter((name) => typeof name === 'string') : [])
      } catch {
        resolve([])
      }
    })
  })
}

/** Reads the helper's one line. Anything but a whole picture is no picture. */
export function shotFrom(kind: QuickAskOver['kind'], line: string): TakenShot {
  let answer: Record<string, unknown>
  try {
    answer = JSON.parse(line) as Record<string, unknown>
  } catch {
    return { state: 'failed', message: FAILED }
  }
  const app = typeof answer.app === 'string' ? answer.app.slice(0, 200) : ''
  switch (answer.state) {
    case 'no-permission': return { state: 'no-permission', ...(typeof answer.pid === 'number' ? { pid: answer.pid } : {}) }
    case 'no-window': return { state: 'none' }
    case 'protected': return { state: 'protected', app: app === '' ? 'this app' : app }
    case 'picture': break
    default: return { state: 'failed', message: FAILED }
  }
  const data = (answer.image as { data?: unknown } | undefined)?.data
  if (typeof data !== 'string' || data === '') return { state: 'failed', message: FAILED }
  const title = typeof answer.title === 'string' ? answer.title.trim().slice(0, 400) : ''
  const bounds = rectFrom(answer.bounds)
  return {
    state: 'picture',
    picture: {
      dataUrl: `data:image/jpeg;base64,${data}`,
      over: { kind, ...(app === '' ? {} : { app }), ...(title === '' ? {} : { title }) },
    },
    ...(kind === 'window' && bounds !== null ? { bounds } : {}),
  }
}

export function rectFrom(value: unknown): QuickAskRect | null {
  if (typeof value !== 'object' || value === null) return null
  const { x, y, width, height } = value as Record<string, unknown>
  if (![x, y, width, height].every((part) => typeof part === 'number' && Number.isFinite(part))) return null
  if ((width as number) <= 0 || (height as number) <= 0) return null
  return { x: x as number, y: y as number, width: width as number, height: height as number }
}
