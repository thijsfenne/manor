import { execFile } from 'node:child_process'
import path from 'node:path'
import type { QuickAskOpening, QuickAskProtectedApp, QuickAskRect, QuickAskSettings, QuickAskShot } from '@manor/contracts'
import { BrowserWindow, dialog, globalShortcut, ipcMain, screen, shell, type Input, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { externalOpenUrl } from './browserValues'
import { macShortcuts, rectFrom, requestScreenAccess, takePicture, type PictureRequest } from './quickAskCapture'
import {
  QUICK_ASK_BOT_CHANNEL, QUICK_ASK_CHAT_CHANNEL, QUICK_ASK_CLOSED_CHANNEL, QUICK_ASK_LEAVE_CHANNEL, QUICK_ASK_OPEN_CHANNEL,
  QUICK_ASK_PERMISSION_CHANNEL, QUICK_ASK_PICTURE_CHANNEL, QUICK_ASK_PROTECT_CHANNEL, QUICK_ASK_REACH_CHANNEL,
  QUICK_ASK_SETTINGS_CHANNEL, QUICK_ASK_SHORTCUT_CHANNEL, QUICK_ASK_UNPROTECT_CHANNEL,
} from './quickAskChannels'
import { isShortcut, type QuickAskStore } from './quickAskSettings'
import { isAllowedRendererNavigation } from './rendererUrl'
import { PERMISSION_PANES } from './systemPermissions'

/** How often the pointer is compared with the parts of the page that take the mouse. */
const POINTER_MS = 30
/** The page puts itself away within this, or the window goes without it. */
const LEAVE_MS = 600
/** A closed window holds about 50 MB and opens some 60 ms sooner, so it goes when it is not used again. */
const IDLE_MS = 10 * 60_000
/** Command keys that belong to typing; every other one is Manor's menu, which is not in front. */
const EDITING_KEYS = new Set(['a', 'c', 'v', 'x', 'z', 'arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'backspace', 'enter'])

/**
 * What a key does before the page sees it. While a bot drives the Mac, Escape is the
 * computer stop and nothing else, so this window never closes on that press. ⌘Q and ⌘W
 * would reach Manor's own menu and close what is behind.
 */
export function quickAskKey(input: Pick<Input, 'type' | 'key' | 'meta'>, stopArmed: boolean): 'page' | 'ignore' | 'leave' {
  if (input.key === 'Escape') return stopArmed ? 'ignore' : 'page'
  if (!input.meta) return 'page'
  const key = input.key.toLowerCase()
  if (key === 'meta' || EDITING_KEYS.has(key)) return 'page'
  return key === 'w' && input.type === 'keyDown' ? 'leave' : 'ignore'
}

export interface QuickAskOptions {
  rendererUrl: string
  preload: string
  store: QuickAskStore
  /** The capture helper, or null where the app has none. */
  helper: string | null
  owner: () => BrowserWindow | null
  /** Whether Escape belongs to the computer stop right now. */
  stopArmed: () => boolean
  showChat: (chatId: string) => Promise<void>
  /** Shows Manor itself, for when the page cannot be loaded because its server is away. */
  showManor: () => void
  take?: typeof takePicture
  macShortcuts?: typeof macShortcuts
}

/**
 * The quick ask window: a see-through panel over the display the user is looking at. It
 * takes the keyboard without making Manor the active app, so closing it leaves the user
 * exactly where they were, also in a full screen Space.
 */
export class QuickAsk {
  window: BrowserWindow | null = null
  private loaded: Promise<boolean> | null = null
  private opening = false
  /** The shortcut was refused, because another app holds it. */
  private refused = false
  /** The app in front when Screen Recording was missing, so allowing it does not picture System Settings. */
  private refusedFor: number | null = null
  private pending: QuickAskOpening | null = null
  private reach: 'everything' | QuickAskRect[] = []
  private pointer: ReturnType<typeof setInterval> | null = null
  private leaving: ReturnType<typeof setTimeout> | null = null
  private idle: ReturnType<typeof setTimeout> | null = null
  private ending = false
  private readonly take: typeof takePicture

  constructor(private readonly options: QuickAskOptions) {
    this.take = options.take ?? takePicture
    this.registerIpc()
    this.bind(options.store.read().shortcut)
  }

  /** Whether the window is on screen. */
  get visible(): boolean {
    return this.window !== null && !this.window.isDestroyed() && this.window.isVisible()
  }

  toggle(): void {
    if (this.visible) this.leave()
    else void this.open()
  }

  end(): void {
    this.ending = true
    this.stopPointer()
    this.stopIdle()
    this.unbind()
    if (this.window !== null && !this.window.isDestroyed()) this.window.destroy()
  }

  private async open(): Promise<void> {
    if (this.opening) return
    this.opening = true
    this.refusedFor = null
    this.stopIdle()
    try {
      // The picture is asked for before anything of Manor is on screen.
      const shot = this.picture('window')
      const page = this.ready()
      const taken = await shot
      if (!(await page) || this.window === null || this.window.isDestroyed()) {
        this.options.showManor()
        return
      }
      const window = this.window
      const display = taken.state === 'picture' && taken.bounds !== undefined
        ? screen.getDisplayMatching(taken.bounds)
        : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      window.setBounds(display.bounds)
      this.reach = []
      window.setIgnoreMouseEvents(true)
      this.pending = { shot: this.onPage(taken), botId: this.options.store.read().botId }
      window.webContents.send(QUICK_ASK_OPEN_CHANNEL, this.pending)
      window.show()
      this.startPointer()
    } finally {
      this.opening = false
    }
  }

  /** The window with its page loaded, made on first use and kept hidden after that. */
  private ready(): Promise<boolean> {
    if (this.loaded !== null && this.window !== null && !this.window.isDestroyed()) return this.loaded
    const window = new BrowserWindow({
      type: 'panel',
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      enableLargerThanScreen: true,
      title: 'Quick ask',
      webPreferences: { preload: this.options.preload, nodeIntegration: false, contextIsolation: true, sandbox: true },
    })
    this.window = window
    // Above other apps and the Dock, on every Space, beside a full screen app too. Turning
    // Manor into a background app for that, Electron's default, would drop its Dock icon.
    window.setAlwaysOnTop(true, 'pop-up-menu')
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    window.webContents.setWindowOpenHandler(({ url }) => {
      const safe = externalOpenUrl(url)
      if (safe !== null) void shell.openExternal(safe)
      return { action: 'deny' }
    })
    window.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedRendererNavigation(url, this.options.rendererUrl)) event.preventDefault()
    })
    window.webContents.on('before-input-event', (event, input) => {
      const answer = quickAskKey(input, this.options.stopArmed())
      if (answer === 'page') return
      event.preventDefault()
      if (answer === 'leave') this.leave()
    })
    window.on('blur', () => { if (this.visible) window.webContents.send(QUICK_ASK_LEAVE_CHANNEL, 'elsewhere') })
    window.on('close', (event) => {
      if (this.ending) return
      event.preventDefault()
      this.leave()
    })
    window.on('closed', () => {
      if (this.window !== window) return
      this.stopPointer()
      this.window = null
      this.loaded = null
    })
    window.webContents.on('render-process-gone', () => window.destroy())
    this.loaded = window.webContents.loadURL(new URL('quick-ask.html', this.options.rendererUrl).href).then(
      () => true,
      () => {
        if (!window.isDestroyed()) window.destroy()
        return false
      },
    )
    return this.loaded
  }

  /** Asks the page to put itself away, so it can end its turn and its recording first. */
  private leave(): void {
    const window = this.window
    if (window === null || window.isDestroyed()) return
    window.webContents.send(QUICK_ASK_LEAVE_CHANNEL, 'shortcut')
    // A page that does not answer goes with its window, which closes its socket and ends the turn.
    this.leaving ??= setTimeout(() => {
      this.leaving = null
      if (this.window !== window || window.isDestroyed() || !window.isVisible()) return
      this.hide()
      window.destroy()
    }, LEAVE_MS)
  }

  private hide(): void {
    if (this.leaving !== null) clearTimeout(this.leaving)
    this.leaving = null
    this.pending = null
    this.stopPointer()
    if (this.window !== null && !this.window.isDestroyed()) this.window.hide()
    this.stopIdle()
    this.idle = setTimeout(() => this.window?.destroy(), IDLE_MS)
  }

  private stopIdle(): void {
    if (this.idle !== null) clearTimeout(this.idle)
    this.idle = null
  }

  /** Every picture goes through here, so none is asked for without the protected list. */
  private async picture(kind: PictureRequest['kind'], rect?: QuickAskRect): Promise<QuickAskShot> {
    const window = this.window
    const own = window === null || window.isDestroyed() ? null : window
    const shot = await this.take(this.options.helper, {
      kind,
      protected: this.options.store.read().protectedApps.map((app) => app.id),
      hostPid: process.pid,
      hideWindows: own === null ? [] : windowNumbers(own),
      ...(own === null ? {} : { display: screen.getDisplayMatching(own.getBounds()).id }),
      ...(rect === undefined ? {} : { rect }),
      ...(kind !== 'window' || this.refusedFor === null ? {} : { pid: this.refusedFor }),
    })
    if (shot.state !== 'no-permission') {
      this.refusedFor = null
      return shot
    }
    this.refusedFor ??= shot.pid ?? null
    return { state: 'no-permission' }
  }

  /** The page draws its outline in its own points, which start at the window and follow the zoom. */
  private onPage(shot: QuickAskShot): QuickAskShot {
    if (shot.state !== 'picture' || shot.bounds === undefined || this.window === null) return shot
    const origin = this.window.getBounds()
    const zoom = this.window.webContents.getZoomFactor()
    const { x, y, width, height } = shot.bounds
    return { ...shot, bounds: { x: (x - origin.x) / zoom, y: (y - origin.y) / zoom, width: width / zoom, height: height / zoom } }
  }

  private onDesktop(rect: QuickAskRect): QuickAskRect {
    const origin = this.window?.getBounds() ?? { x: 0, y: 0 }
    const zoom = this.window?.webContents.getZoomFactor() ?? 1
    return { x: origin.x + rect.x * zoom, y: origin.y + rect.y * zoom, width: rect.width * zoom, height: rect.height * zoom }
  }

  /**
   * The mouse belongs to the app below wherever the page shows nothing. macOS has no such
   * rule for a see-through window, so the pointer decides it here.
   */
  private startPointer(): void {
    this.stopPointer()
    let through = true
    this.pointer = setInterval(() => {
      const window = this.window
      if (window === null || window.isDestroyed()) return
      const point = screen.getCursorScreenPoint()
      const inside = this.reach === 'everything' || this.reach.some((part) => {
        const { x, y, width, height } = this.onDesktop(part)
        return point.x >= x && point.x < x + width && point.y >= y && point.y < y + height
      })
      if (inside !== through) return
      through = !inside
      window.setIgnoreMouseEvents(through)
    }, POINTER_MS)
  }

  private stopPointer(): void {
    if (this.pointer !== null) clearInterval(this.pointer)
    this.pointer = null
  }

  private bind(shortcut: string | null): void {
    this.refused = false
    if (shortcut === null) return
    let registered = false
    try {
      registered = globalShortcut.register(shortcut, () => this.toggle())
    } catch {
      // Electron throws on a key this keyboard layout does not have.
    }
    this.refused = !registered
  }

  private unbind(): void {
    const { shortcut } = this.options.store.read()
    if (shortcut !== null && !this.refused) globalShortcut.unregister(shortcut)
  }

  private async settings(): Promise<QuickAskSettings> {
    const macos = await (this.options.macShortcuts ?? macShortcuts)(this.options.helper)
    const { shortcut, protectedApps } = this.options.store.read()
    const taken = shortcut === null ? null : this.refused ? 'app' : macos.includes(shortcut) ? 'macos' : null
    return { shortcut, taken, protectedApps }
  }

  private setShortcut(shortcut: unknown): Promise<QuickAskSettings> {
    if (shortcut !== null && !isShortcut(shortcut)) throw new Error('That key cannot open quick ask.')
    this.unbind()
    this.options.store.write({ shortcut })
    this.bind(shortcut)
    return this.settings()
  }

  private async addProtectedApp(parent: BrowserWindow): Promise<QuickAskSettings> {
    const choice = await dialog.showOpenDialog(parent, {
      defaultPath: '/Applications', buttonLabel: 'Protect', properties: ['openFile'], filters: [{ name: 'Apps', extensions: ['app'] }],
    })
    const picked = choice.canceled ? undefined : choice.filePaths[0]
    const app = picked === undefined ? null : await appAt(picked)
    const { protectedApps } = this.options.store.read()
    if (app !== null && !protectedApps.some(({ id }) => id === app.id)) this.options.store.write({ protectedApps: [...protectedApps, app] })
    return this.settings()
  }

  private registerIpc(): void {
    const from = (event: IpcMainInvokeEvent | IpcMainEvent, window: BrowserWindow | null, name: string) => {
      if (window === null || window.isDestroyed() || event.sender.id !== window.webContents.id) {
        throw new Error(`Quick ask IPC came from outside the ${name} window.`)
      }
      return window
    }
    const manor = (event: IpcMainInvokeEvent) => from(event, this.options.owner(), 'Manor')
    const own = (event: IpcMainInvokeEvent) => from(event, this.window, 'quick ask')
    const fromOwn = (event: IpcMainEvent) => this.window !== null && !this.window.isDestroyed() && event.sender.id === this.window.webContents.id

    ipcMain.handle(QUICK_ASK_SETTINGS_CHANNEL, (event) => {
      manor(event)
      return process.platform === 'darwin' ? this.settings() : null
    })
    ipcMain.handle(QUICK_ASK_SHORTCUT_CHANNEL, (event, shortcut: unknown) => {
      manor(event)
      return this.setShortcut(shortcut)
    })
    ipcMain.handle(QUICK_ASK_PROTECT_CHANNEL, (event) => this.addProtectedApp(manor(event)))
    ipcMain.handle(QUICK_ASK_UNPROTECT_CHANNEL, (event, id: unknown) => {
      manor(event)
      this.options.store.write({ protectedApps: this.options.store.read().protectedApps.filter((app) => app.id !== id) })
      return this.settings()
    })

    // The page asks as it starts to listen, because its first opening was sent before it could.
    ipcMain.handle(QUICK_ASK_OPEN_CHANNEL, (event) => {
      own(event)
      return this.pending
    })
    ipcMain.handle(QUICK_ASK_PICTURE_CHANNEL, async (event, kind: unknown, area: unknown): Promise<QuickAskShot> => {
      own(event)
      if (kind === 'window' || kind === 'screen') return this.onPage(await this.picture(kind))
      const rect = kind === 'area' ? rectFrom(area) : null
      if (rect === null) throw new Error('A picture needs its kind, and an area its place.')
      return this.picture('area', this.onDesktop(rect))
    })
    ipcMain.on(QUICK_ASK_REACH_CHANNEL, (event, reach: unknown) => {
      if (!fromOwn(event)) return
      if (reach === 'everything') this.reach = reach
      else if (Array.isArray(reach)) this.reach = reach.map(rectFrom).filter((rect) => rect !== null)
    })
    ipcMain.on(QUICK_ASK_BOT_CHANNEL, (event, botId: unknown) => {
      if (fromOwn(event) && typeof botId === 'string' && botId !== '' && botId.length <= 200) this.options.store.write({ botId })
    })
    ipcMain.handle(QUICK_ASK_PERMISSION_CHANNEL, async (event) => {
      own(event)
      await requestScreenAccess(this.options.helper)
      await shell.openExternal(PERMISSION_PANES['screen-recording'])
    })
    ipcMain.on(QUICK_ASK_CLOSED_CHANNEL, (event) => { if (fromOwn(event)) this.hide() })
    ipcMain.handle(QUICK_ASK_CHAT_CHANNEL, async (event, chatId: unknown) => {
      own(event)
      if (typeof chatId !== 'string' || chatId === '') throw new Error('Quick ask needs the chat to open.')
      this.hide()
      await this.options.showChat(chatId)
    })
  }
}

/** The number the window server knows a window by, which `window:<number>:<tab>` carries. */
function windowNumbers(window: BrowserWindow): number[] {
  const number = Number(window.getMediaSourceId().split(':')[1])
  return Number.isInteger(number) && number > 0 ? [number] : []
}

/** An app's bundle id, from its own Info.plist. */
function appAt(file: string): Promise<QuickAskProtectedApp | null> {
  return new Promise((resolve) => {
    execFile('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', path.join(file, 'Contents', 'Info.plist')], { timeout: 3_000 }, (error, stdout) => {
      const id = stdout.trim()
      resolve(error === null && /^[\w.-]{1,200}$/.test(id) ? { id, name: path.basename(file, '.app') } : null)
    })
  })
}
