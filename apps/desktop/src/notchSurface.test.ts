import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NotchStatus } from '@manor/contracts'
import { checkedNotchStatus, NOTCH_AVAILABLE_CHANNEL, NOTCH_SET_CHANNEL, notchHelperPath, NotchSurface, registerNotchIpc } from './notchSurface'

const host = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      host.handlers.set(channel, handler)
    },
  },
}))

const STATUS: NotchStatus = {
  rest: { kind: 'needs', count: 1 },
  groups: [{ id: 'needs', label: 'Needs you', rows: [{ chatId: 'chat_1', title: 'Fix the login flow', detail: 'Website relaunch' }] }],
  more: 0,
}
const QUIET: NotchStatus = { rest: null, groups: [], more: 0 }

/** A stand-in helper process: what main wrote to it, and a way to speak and to die. */
function fakeHelper() {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough; stdout: PassThrough; kill: (signal: string) => boolean
    written: string[]; killed: string[]; stdinEnded: boolean
  }
  child.written = []
  child.killed = []
  child.stdinEnded = false
  child.stdin = new PassThrough()
  child.stdin.on('data', (chunk: Buffer) => child.written.push(...chunk.toString().split('\n').filter(Boolean)))
  child.stdin.on('end', () => { child.stdinEnded = true })
  child.stdout = new PassThrough()
  child.kill = (signal) => {
    child.killed.push(signal)
    return true
  }
  return child
}

function setUp() {
  const spawned: ReturnType<typeof fakeHelper>[] = []
  const opened: string[] = []
  const surface = new NotchSurface('/helper', (chatId) => opened.push(chatId), () => {
    const child = fakeHelper()
    spawned.push(child)
    return child as never
  })
  return { surface, spawned, opened }
}

describe('the notch surface', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('runs no helper until the switch hands over a status, and none after it is turned off', async () => {
    const { surface, spawned } = setUp()
    expect(surface.active).toBe(false)
    expect(spawned).toHaveLength(0)

    surface.set(QUIET)
    expect(surface.active).toBe(true)
    expect(spawned).toHaveLength(1)

    surface.set(null)
    await vi.runAllTimersAsync()
    expect(surface.active).toBe(false)
    expect(spawned[0]!.killed).toEqual(['SIGTERM'])
    expect(spawned[0]!.stdinEnded).toBe(true)
    // The helper's own exit after that is expected and starts nothing.
    spawned[0]!.emit('close')
    await vi.runAllTimersAsync()
    expect(spawned).toHaveLength(1)
  })

  it('writes every status to the one helper as a JSON line', () => {
    const { surface, spawned } = setUp()
    surface.set(QUIET)
    surface.set(STATUS)
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.written.map((line) => JSON.parse(line))).toEqual([
      { type: 'state', state: QUIET },
      { type: 'state', state: STATUS },
    ])
  })

  it('opens the chat of a clicked row, also when the line arrives in pieces', () => {
    const { surface, spawned, opened } = setUp()
    surface.set(STATUS)
    spawned[0]!.stdout.write('{"type":"ready"}\n{"chatId":"cha')
    spawned[0]!.stdout.write('t_1","type":"open"}\nnot json\n{"type":"open"}\n')
    expect(opened).toEqual(['chat_1'])
  })

  it('starts a helper that died again with the latest status', async () => {
    const { surface, spawned } = setUp()
    surface.set(QUIET)
    spawned[0]!.emit('close')
    surface.set(STATUS)
    expect(spawned).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(spawned).toHaveLength(2)
    expect(spawned[1]!.written.map((line) => JSON.parse(line))).toEqual([{ type: 'state', state: STATUS }])
  })

  it('gives up on a helper that keeps dying at once, until the switch is turned off and on', async () => {
    const { surface, spawned } = setUp()
    surface.set(STATUS)
    for (let round = 0; round < 5; round += 1) {
      spawned.at(-1)!.emit('close')
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(spawned).toHaveLength(3)
    surface.set(STATUS)
    expect(spawned).toHaveLength(3)

    surface.set(null)
    surface.set(STATUS)
    expect(spawned).toHaveLength(4)
  })

  it('is absent without a helper: nothing starts and the switch has nothing to show', () => {
    const spawn = vi.fn()
    const surface = new NotchSurface(null, () => undefined, spawn as never)
    surface.set(STATUS)
    expect(surface.available).toBe(false)
    expect(surface.active).toBe(false)
    expect(spawn).not.toHaveBeenCalled()
  })
})

describe('the notch bridge', () => {
  const window = { isDestroyed: () => false, webContents: { id: 7 } }
  const call = (channel: string, event: unknown, ...args: unknown[]) => host.handlers.get(channel)!(event, ...args)

  it('takes a status only from the Manor window', () => {
    const { surface, spawned } = setUp()
    registerNotchIpc(() => window as never, surface)
    expect(call(NOTCH_AVAILABLE_CHANNEL, { sender: { id: 7 } })).toBe(true)
    expect(() => call(NOTCH_SET_CHANNEL, { sender: { id: 99 } }, STATUS)).toThrow(/outside the Manor window/)
    expect(spawned).toHaveLength(0)

    call(NOTCH_SET_CHANNEL, { sender: { id: 7 } }, STATUS)
    expect(surface.active).toBe(true)
    call(NOTCH_SET_CHANNEL, { sender: { id: 7 } }, null)
    expect(surface.active).toBe(false)
  })

  it('refuses a status that is not one, and cuts text that is too long', () => {
    expect(checkedNotchStatus(STATUS)).toEqual(STATUS)
    expect(() => checkedNotchStatus({ ...STATUS, groups: [{ id: 'other', label: 'x', rows: [] }] })).toThrow(/known id/)
    expect(() => checkedNotchStatus({ ...STATUS, groups: [{ id: 'needs', label: 'x', rows: [{ chatId: '', title: 'a', detail: '' }] }] })).toThrow(/chat id/)
    expect(() => checkedNotchStatus({ ...STATUS, more: -1 })).toThrow(/number/)
    const many = Array.from({ length: 17 }, (_, index) => ({ chatId: `c${index}`, title: 'a', detail: '' }))
    expect(() => checkedNotchStatus({ ...STATUS, groups: [{ id: 'needs', label: 'x', rows: many }] })).toThrow(/too many/)
    const long = checkedNotchStatus({ ...STATUS, groups: [{ id: 'needs', label: 'x', rows: [{ chatId: 'c', title: 'a'.repeat(500), detail: '' }] }] })
    expect(long.groups[0]!.rows[0]!.title).toHaveLength(200)
  })
})

describe('the notch helper', () => {
  it('is found in the app\'s resources when packaged, beside the checkout otherwise, and only on macOS', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'manor-notch-test-'))
    for (const folder of ['resources/notch', 'app/.notch-helper']) {
      mkdirSync(path.join(root, folder), { recursive: true })
      writeFileSync(path.join(root, folder, 'manor-notch'), '')
    }
    const paths = { resourcesPath: path.join(root, 'resources'), appPath: path.join(root, 'app') }
    expect(notchHelperPath({ ...paths, packaged: true, platform: 'darwin' })).toBe(path.join(root, 'resources/notch/manor-notch'))
    expect(notchHelperPath({ ...paths, packaged: false, platform: 'darwin' })).toBe(path.join(root, 'app/.notch-helper/manor-notch'))
    expect(notchHelperPath({ ...paths, packaged: true, platform: 'linux' })).toBeNull()
    expect(notchHelperPath({ resourcesPath: root, appPath: root, packaged: true, platform: 'darwin' })).toBeNull()
  })

  // The helper checks its own layout, hit testing, accessibility and window rules. It is
  // built by `pnpm --filter @manor/desktop build:notch`, which needs the Xcode tools.
  const built = path.resolve(__dirname, '../.notch-helper/manor-notch')
  it.skipIf(!existsSync(built))('passes its own checks', () => {
    expect(execFileSync(built, ['--selftest'], { encoding: 'utf8' }).trim()).toBe('ok')
  })
})
