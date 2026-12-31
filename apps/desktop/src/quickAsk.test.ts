import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerComputerStopIpc } from './computerStop'
import { QuickAsk, quickAskKey } from './quickAsk'
import { shotFrom, takePicture, type PictureRequest, type TakenShot } from './quickAskCapture'
import {
  QUICK_ASK_BOT_CHANNEL, QUICK_ASK_CLOSED_CHANNEL, QUICK_ASK_LEAVE_CHANNEL, QUICK_ASK_OPEN_CHANNEL, QUICK_ASK_PICTURE_CHANNEL,
  QUICK_ASK_SETTINGS_CHANNEL, QUICK_ASK_SHORTCUT_CHANNEL, QUICK_ASK_UNPROTECT_CHANNEL,
} from './quickAskChannels'
import { DEFAULT_PROTECTED_APPS, DEFAULT_SHORTCUT, isShortcut, parseQuickAskSettings, quickAskStore } from './quickAskSettings'

type Listener = (event: { sender: { id: number } }, ...args: unknown[]) => unknown
const host = vi.hoisted(() => ({
  handlers: new Map<string, Listener>(),
  shortcuts: new Map<string, () => void>(),
  refused: new Set<string>(),
  windows: [] as unknown[],
  order: [] as string[],
}))

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  class BrowserWindow extends Emitter {
    static next = 20
    shown = false
    gone = false
    bounds = { x: 0, y: 0, width: 10, height: 10 }
    sent: { channel: string; payload: unknown }[] = []
    webContents = Object.assign(new Emitter(), {
      id: BrowserWindow.next++,
      setWindowOpenHandler: () => undefined,
      getZoomFactor: () => 2,
      loadURL: async () => { host.order.push('page') },
      send: (channel: string, payload: unknown) => { this.sent.push({ channel, payload }) },
    })
    constructor(readonly options: unknown) { super(); host.windows.push(this) }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    getMediaSourceId() { return 'window:77:0' }
    setBounds(bounds: BrowserWindow['bounds']) { this.bounds = bounds }
    getBounds() { return this.bounds }
    isDestroyed() { return this.gone }
    isVisible() { return this.shown }
    show() { this.shown = true; host.order.push('show') }
    hide() { this.shown = false }
    destroy() { this.gone = true; this.shown = false; this.emit('closed') }
  }
  const second = { id: 2, bounds: { x: 1000, y: 0, width: 800, height: 600 } }
  return {
    BrowserWindow,
    dialog: {},
    shell: { openExternal: async () => undefined },
    screen: { getDisplayMatching: () => second, getDisplayNearestPoint: () => second, getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    ipcMain: {
      handle: (channel: string, handler: Listener) => { host.handlers.set(channel, handler) },
      on: (channel: string, handler: Listener) => { host.handlers.set(channel, handler) },
    },
    globalShortcut: {
      register: (key: string, callback: () => void) => {
        if (host.refused.has(key)) return false
        host.shortcuts.set(key, callback)
        return true
      },
      unregister: (key: string) => { host.shortcuts.delete(key) },
    },
  }
})

interface Panel { shown: boolean; gone: boolean; sent: { channel: string; payload: unknown }[]; webContents: EventEmitter & { id: number } }
const MANOR = 7
const PICTURE: TakenShot = {
  state: 'picture', picture: { dataUrl: 'data:image/jpeg;base64,aGk=', over: { kind: 'window', app: 'Preview' } },
  bounds: { x: 1100, y: 50, width: 400, height: 300 },
}

const dirs: string[] = []
const made: QuickAsk[] = []
beforeEach(() => {
  host.handlers.clear(); host.shortcuts.clear(); host.refused.clear(); host.windows.length = 0; host.order.length = 0
})
afterEach(() => {
  for (const ask of made.splice(0)) ask.end()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function setup(options: { shot?: (request: PictureRequest) => TakenShot; stopArmed?: () => boolean; macos?: string[] } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'manor-quick-'))
  dirs.push(dir)
  const store = quickAskStore(path.join(dir, 'quick-ask.json'))
  const requests: PictureRequest[] = []
  const ask = new QuickAsk({
    rendererUrl: 'http://127.0.0.1:43180/', preload: '/preload.js', store, helper: '/helper',
    owner: () => ({ isDestroyed: () => false, webContents: { id: MANOR } }) as never,
    stopArmed: options.stopArmed ?? (() => false), showChat: async () => undefined, showManor: () => undefined,
    macShortcuts: async () => options.macos ?? [],
    take: async (_helper, request) => {
      requests.push(request)
      host.order.push('picture')
      return (options.shot ?? (() => PICTURE))(request)
    },
  })
  made.push(ask)
  const panel = () => host.windows.at(-1) as Panel
  const call = (channel: string, sender: number, ...args: unknown[]) => host.handlers.get(channel)!({ sender: { id: sender } }, ...args)
  const open = async () => {
    host.shortcuts.get(store.read().shortcut!)!()
    await vi.waitFor(() => expect(ask.visible).toBe(true))
  }
  return { ask, store, requests, panel, open, call, own: (channel: string, ...args: unknown[]) => call(channel, panel().webContents.id, ...args) }
}

describe('opening quick ask', () => {
  it('asks for the picture before anything of Manor is on screen, on the display of that window', async () => {
    const { open, panel, requests } = setup()
    await open()
    expect(host.order).toEqual(['picture', 'page', 'show'])
    expect(requests).toEqual([expect.objectContaining({ kind: 'window', hideWindows: [] })])
    // Bounds go to the page in its own points: from the window's corner, at its zoom.
    expect(panel().sent.at(-1)).toMatchObject({ channel: QUICK_ASK_OPEN_CHANNEL, payload: { shot: { bounds: { x: 50, y: 25, width: 200, height: 150 } } } })
  })

  it('closes on the second press through the page, and without it when the page hangs', async () => {
    const { ask, open, panel, own } = setup()
    await open()
    ask.toggle()
    expect(panel().sent.at(-1)).toEqual({ channel: QUICK_ASK_LEAVE_CHANNEL, payload: 'shortcut' })
    own(QUICK_ASK_CLOSED_CHANNEL)
    expect(ask.visible).toBe(false)
    expect(panel().gone).toBe(false)

    await open()
    vi.useFakeTimers()
    ask.toggle()
    vi.advanceTimersByTime(1_000)
    // Gone with its window, which closes its socket and stops the turn.
    expect(panel().gone).toBe(true)
  })

  it('drops the hidden window when it is not used again', async () => {
    const { open, own, panel } = setup()
    await open()
    vi.useFakeTimers()
    own(QUICK_ASK_CLOSED_CHANNEL)
    vi.advanceTimersByTime(9 * 60_000)
    expect(panel().gone).toBe(false)
    vi.advanceTimersByTime(60_000)
    expect(panel().gone).toBe(true)
  })
})

describe('protected apps', () => {
  it('go with every request, for the window, the screen, an area and the retry after permission', async () => {
    let granted = false
    const { open, own, requests, store } = setup({ shot: () => granted ? PICTURE : { state: 'no-permission', pid: 501 } })
    store.write({ protectedApps: [...DEFAULT_PROTECTED_APPS, { id: 'com.example.bank', name: 'Example Bank' }] })
    await open()
    granted = true
    await own(QUICK_ASK_PICTURE_CHANNEL, 'window')
    await own(QUICK_ASK_PICTURE_CHANNEL, 'screen')
    await own(QUICK_ASK_PICTURE_CHANNEL, 'area', { x: 10, y: 20, width: 30, height: 40 })
    const ids = ['com.apple.Passwords', 'com.apple.keychainaccess', 'com.1password.1password', 'com.example.bank']
    expect(requests.map(({ kind, protected: apps, pid }) => ({ kind, apps, pid }))).toEqual([
      { kind: 'window', apps: ids, pid: undefined },
      // System Settings is in front by now, so it asks for the app the user came from.
      { kind: 'window', apps: ids, pid: 501 },
      { kind: 'screen', apps: ids, pid: undefined },
      { kind: 'area', apps: ids, pid: undefined },
    ])
    expect(requests.slice(1).every(({ hideWindows, display }) => hideWindows[0] === 77 && display === 2)).toBe(true)
    // An area is where the page drew it, in points of the whole desktop.
    expect(requests.at(-1)!.rect).toEqual({ x: 1020, y: 40, width: 60, height: 80 })
  })

  // Which windows the helper then leaves out is its own self test, which every build runs.
  it('reach the helper as its request, on standard input and never as a file', async () => {
    let written = ''
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => true })
    child.stdin.on('data', (chunk: Buffer) => { written += chunk.toString('utf8') })
    const args: string[][] = []
    const taking = takePicture('/helper', { kind: 'screen', protected: ['com.apple.Passwords'], hostPid: 1, hideWindows: [] },
      ((_helper: string, given: string[]) => { args.push(given); return child }) as never)
    child.stdout.write('{"state":"protected","app":"Passwords"}\n')
    await new Promise((resolve) => setImmediate(resolve))
    child.emit('close')
    expect(await taking).toEqual({ state: 'protected', app: 'Passwords' })
    expect(JSON.parse(written)).toMatchObject({ kind: 'screen', protected: ['com.apple.Passwords'] })
    expect(args).toEqual([[]])
  })

  it('fall back to the default list when the file is damaged, never to none', () => {
    for (const raw of [null, 'x', {}, { protectedApps: 'none' }, { protectedApps: [{ id: 3 }] }]) {
      expect(parseQuickAskSettings(raw).protectedApps).toEqual(DEFAULT_PROTECTED_APPS)
    }
    expect(parseQuickAskSettings({ protectedApps: [] }).protectedApps).toEqual([])
  })
})

describe('Escape', () => {
  const escape = { type: 'keyDown' as const, key: 'Escape', meta: false }

  it('belongs to the computer stop while a bot drives the Mac', async () => {
    const contents = Object.assign(new EventEmitter(), { id: MANOR })
    const armed = registerComputerStopIpc(() => ({ webContents: contents }) as never, async () => undefined)
    const { open, panel, ask } = setup({ stopArmed: armed })
    await open()
    const press = () => {
      const event = { preventDefault: vi.fn() }
      panel().webContents.emit('before-input-event', event, escape)
      return event.preventDefault.mock.calls.length
    }
    expect(press()).toBe(0)
    await host.handlers.get('manor:computer:stop-armed')!({ sender: contents } as never, true, { token: 'a'.repeat(32), url: 'http://127.0.0.1:1/internal/computer-stop' })
    const stop = host.shortcuts.get('Escape')
    expect(stop).toBeDefined()
    // The window swallows the key and stays, and never touches the stop's registration.
    expect(press()).toBe(1)
    expect(ask.visible).toBe(true)
    ask.end()
    expect(host.shortcuts.get('Escape')).toBe(stop)
  })

  it('can never be the shortcut that opens the window', () => {
    for (const shortcut of ['Escape', 'Command+Escape', 'Shift+Command+Escape', 'Esc']) expect(isShortcut(shortcut), shortcut).toBe(false)
  })

  it('leaves typing alone and keeps menu shortcuts from the window behind', () => {
    expect(quickAskKey(escape, false)).toBe('page')
    expect(quickAskKey({ type: 'keyDown', key: 'v', meta: true }, false)).toBe('page')
    expect(quickAskKey({ type: 'keyDown', key: 'q', meta: true }, false)).toBe('ignore')
    expect(quickAskKey({ type: 'keyDown', key: 'w', meta: true }, false)).toBe('leave')
  })
})

describe('the quick ask settings', () => {
  it('start with a shortcut macOS leaves free, and refuse one that would take over typing', () => {
    expect(DEFAULT_SHORTCUT).toBe('Alt+Shift+Space')
    for (const shortcut of ['Alt+Shift+Space', 'Alt+Space', 'F6', 'Shift+Command+K']) expect(isShortcut(shortcut), shortcut).toBe(true)
    for (const shortcut of ['Command+C', 'Space', 'A', 'Shift+A', 'Command+Space', '', 'Shift+Shift+A', 3]) expect(isShortcut(shortcut), String(shortcut)).toBe(false)
  })

  it('say who else holds the shortcut, and let it go when it changes', async () => {
    // Quick ask has no settings outside macOS, and CI runs this on Linux.
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const { call, store } = setup({ macos: ['Shift+Command+Space'] })
    host.refused.add('Control+Alt+K')
    expect(await call(QUICK_ASK_SETTINGS_CHANNEL, MANOR)).toMatchObject({ shortcut: DEFAULT_SHORTCUT, taken: null })
    expect(await call(QUICK_ASK_SHORTCUT_CHANNEL, MANOR, 'Control+Alt+K')).toMatchObject({ taken: 'app' })
    expect([...host.shortcuts.keys()]).toEqual([])
    expect(await call(QUICK_ASK_SHORTCUT_CHANNEL, MANOR, 'Shift+Command+Space')).toMatchObject({ taken: 'macos' })
    expect(await call(QUICK_ASK_SHORTCUT_CHANNEL, MANOR, null)).toMatchObject({ shortcut: null, taken: null })
    expect([...host.shortcuts.keys()]).toEqual([])
    expect(store.read().shortcut).toBeNull()
    expect(() => call(QUICK_ASK_SHORTCUT_CHANNEL, MANOR, 'Command+C')).toThrow('cannot open quick ask')
  })

  it('remember the bot and the list on disk', async () => {
    const { open, own, call, store } = setup()
    await open()
    own(QUICK_ASK_BOT_CHANNEL, 'sage')
    await call(QUICK_ASK_UNPROTECT_CHANNEL, MANOR, 'com.1password.1password')
    const file = path.join(dirs.at(-1)!, 'quick-ask.json')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(store.read())
    expect(quickAskStore(file).read()).toMatchObject({ botId: 'sage', protectedApps: DEFAULT_PROTECTED_APPS.slice(0, 2) })
    writeFileSync(file, '{')
    expect(quickAskStore(file).read()).toMatchObject({ shortcut: DEFAULT_SHORTCUT, botId: null })
  })

  it('answer only their own window', async () => {
    const { open, call, panel } = setup()
    await open()
    expect(() => call(QUICK_ASK_SETTINGS_CHANNEL, panel().webContents.id)).toThrow('outside the Manor window')
    await expect(call(QUICK_ASK_PICTURE_CHANNEL, MANOR, 'screen')).rejects.toThrow('outside the quick ask window')
  })
})

describe('what the capture helper answered', () => {
  it('is a whole picture or none', () => {
    expect(shotFrom('window', '{"state":"picture","app":"Preview","title":" A ","bounds":{"x":1,"y":2,"width":3,"height":4},"image":{"data":"aGk="}}')).toEqual({
      state: 'picture', picture: { dataUrl: 'data:image/jpeg;base64,aGk=', over: { kind: 'window', app: 'Preview', title: 'A' } }, bounds: { x: 1, y: 2, width: 3, height: 4 },
    })
    expect(shotFrom('window', '{"state":"no-permission","pid":501}')).toEqual({ state: 'no-permission', pid: 501 })
    for (const line of ['', '{', '{"state":"picture"}', '{"state":"picture","image":{"data":""}}', '{"state":"new"}']) {
      expect(shotFrom('screen', line), line).toMatchObject({ state: 'failed' })
    }
  })
})
