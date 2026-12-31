import type { BrowserSavedPasswords, ImportBrowserId, SecretLoginAnswer } from '@manor/contracts'
import path from 'node:path'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  powerMonitor,
  safeStorage,
  session,
  shell,
  systemPreferences,
  utilityProcess,
  webContents,
  type IpcMainInvokeEvent,
  type Session,
} from 'electron'
import { BrowserAdblock } from './browserAdblock'
import { ADBLOCK_PRELOAD_PATH, buildAdblockEngine, loadAdblockEngine } from './browserAdblockRuntime'
import { BROWSER_PREVIEW_CHANNEL, BROWSER_STATE_CHANNEL, GUEST_UNHANDLED_KEY_CHANNEL, HOUSE_KEY_CHANNEL } from './browserChannels'
import { browserKeyForwarding } from './browserKeyForwarding'
import { BrowserBookmarksStore } from './browserBookmarks'
import { BrowserHistoryStore } from './browserHistory'
import { PasswordAutofill } from './browserPasswordAutofill'
import { BrowserPasswordStore } from './browserPasswords'
import { BROWSER_PROFILE_PARTITION, BrowserManager } from './browserManager'
import { guardWebviewAttachments } from './browserWebviews'
import { chromeUserAgent, externalOpenUrl } from './browserValues'
import { createFileDmTabMemory, type DmTabMemory } from './dmTabMemory'
import { DICTATION_CATALOG } from './dictationCatalog'
import { pushDictationModels, registerDictationIpc } from './dictationIpc'
import { DictationModelStore } from './dictationModels'
import { DictationService } from './dictationService'
import { BrowserProfileSnapshot, IMPORT_BROWSER_IDS, installCookies, type PreparedBrowserProfile } from './browserProfileSnapshot'
import { registerComputerStopIpc } from './computerStop'
import { NotchSurface, notchHelperPath, registerNotchIpc } from './notchSurface'
import { raiseChat, raiseChatAnywhere, registerNotifyIpc } from './notify'
import { createPresenceMonitor, PRESENCE_CHANNEL } from './presence'
import { registerFileIpc } from './deliveredFiles'
import { registerFolderDialogIpc } from './folderDialog'
import { registerLocalAccessIpc } from './localAccess'
import { allowsBrowserPagePermission, allowsRendererPermission } from './permissions'
import { loadRenderer, messagePage } from './rendererLoad'
import { listLocalServers } from './localServers'
import { DEFAULT_RENDERER_URL, isAllowedRendererNavigation, resolveRendererUrl } from './rendererUrl'
import { bundledServerEntry, serverElsewhere, startBundledServer, waitForManor } from './bundledServer'
import { createQuitGuard, readWorking } from './quitGuard'
import { EmbeddedDriver, embeddedDriverPath } from './embeddedDriver'
import { QuickAsk } from './quickAsk'
import { captureHelperPath } from './quickAskCapture'
import { quickAskStore } from './quickAskSettings'
import { registerPermissionsIpc } from './systemPermissions'
import { bindPageFullscreen, bindWindowChrome, bindWindowShown, trafficLightPositionForZoom } from './windowChrome'
import { FULLSCREEN_CHANNEL, WINDOW_SHOWN_CHANNEL, ZOOM_CHANNEL } from './zoomChannels'

let mainWindow: BrowserWindow | null = null
let windowShown: (() => boolean) | null = null
/** Set once the app is quitting, so the bundled server stopping then is expected. */
let quitting = false
/** Holds a quit that would stop the bundled server's running work; only set while this app runs that server. */
let quitGuard: ReturnType<typeof createQuitGuard> | null = null
let browserManager: BrowserManager | null = null
let browserSession: Session | null = null
let browserImport: BrowserProfileSnapshot | null = null
let dmTabMemory: DmTabMemory | null = null
let browserHistory: BrowserHistoryStore | null = null
let browserPasswords: BrowserPasswordStore | null = null
let passwordAutofill: PasswordAutofill | null = null
let browserBookmarks: BrowserBookmarksStore | null = null
let browserAdblock: BrowserAdblock | null = null
let browserProfileError: string | null = null
/** Whether the lazy in-app browser subsystem has been started for the current window. */
let browserProfileStarted = false
/** The renderer sends settled Sessions only when they change, so a replacement manager starts from the last list. */
let settledBrowserChats: string[] = []
let browserProfileTransition = Promise.resolve()
let browserChromeFocused = false
/** Set by the renderer while Knowledge shows tabs, so ⌘W closes a tab rather than the window. */
let closeTabClaimed = false
let zoomKeysClaimed = false
/** The release build's own Cua daemon, running only beside the bundled server. */
let embeddedDriver: EmbeddedDriver | null = null
let notch: NotchSurface | null = null
let quickAsk: QuickAsk | null = null
/** The windows that show Manor's own page: the app and the quick ask over other apps. */
const manorWindows = () => [mainWindow, quickAsk?.window ?? null]
const BROWSER_PROFILE_UNAVAILABLE = 'MANOR_BROWSER_PROFILE_UNAVAILABLE'

// Memory tuning before Chromium initializes its GPU and V8 pools:
// - SkiaGraphite (Dawn/Metal) holds ~90 MB of unmapped graphics buffers on macOS;
//   Ganesh Metal renders identically at a fraction of the footprint.
// - Do not cap GPU memory (`force-gpu-mem-available-mb`). It is the budget for the tiles
//   on screen, not only for stale ones: one full screen Retina layer takes about 24 MB,
//   and a layer that does not fit stays blank. 32 MB left parts of every screen undrawn
//   and 256 MB still did on a 6K display. Chromium's own budget follows the display.
// - `--optimize-for-size` keeps V8 heap slack tight across main and renderers.
app.commandLine.appendSwitch('disable-features', 'SkiaGraphite')
app.commandLine.appendSwitch('js-flags', '--optimize-for-size')

// `electron .` otherwise inherits the runtime's generic identity in the macOS menu
// and Dock. The packaged bundle repeats this as productName, because Finder reads
// metadata before this process gets a chance to run.
app.setName('Manor')
app.on('before-quit', (event) => {
  // Held until the user answers; the guard calls `app.quit()` again to go on.
  if (quitGuard?.request() === false) {
    event.preventDefault()
    return
  }
  quitting = true
})

app.whenReady().then(async () => {
  // Only `electron .` needs this: the packaged bundle carries an icon that follows
  // the system appearance, and a Dock icon set here would pin it to the light one.
  // Resize to 128 px before passing to AppKit; handing the raw 1024 px PNG allocates
  // a permanent 32 MB CG Image in the main process.
  if (process.platform === 'darwin' && !app.isPackaged) {
    const icon = nativeImage.createFromPath(path.resolve(__dirname, '../assets/icon.png')).resize({ width: 128, height: 128 })
    if (!icon.isEmpty()) app.dock?.setIcon(icon)
  }
  // First, because everything below reads where the server is.
  if (!(await ensureServer())) return
  // Denies the renderer's own `Notification` too, which is why done notices go out
  // through the host bridge below rather than from the page. Clipboard writes, fullscreen
  // and the dictation microphone are the grants; see `permissions.ts` for why.
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const fromManorWindow =
      manorWindows().some((owner) => owner !== null && !owner.isDestroyed() && owner.webContents.id === contents.id) &&
      URL.canParse(details.requestingUrl) &&
      isAllowedRendererNavigation(details.requestingUrl, resolveRendererUrl(process.env.MANOR_DESKTOP_URL))
    const allowed = allowsRendererPermission(permission, { ...details, fromManorWindow })
    if (!allowed || permission !== 'media' || process.platform !== 'darwin') {
      callback(allowed)
      return
    }
    // macOS is asked only while it has no answer yet, which is when it prompts. With an
    // answer on file the status decides: asking again says no in a checkout's unsigned
    // shell even though access is granted.
    const status = systemPreferences.getMediaAccessStatus('microphone')
    if (status === 'not-determined') {
      void systemPreferences.askForMediaAccess('microphone').then(callback, () => callback(false))
      return
    }
    callback(status !== 'denied' && status !== 'restricted')
  })
  installAppMenu()
  registerBrowserIpc()
  registerNotifyIpc(() => mainWindow)
  notch = new NotchSurface(
    notchHelperPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
    (chatId) => raiseChat(mainWindow, chatId),
  )
  registerNotchIpc(() => mainWindow, notch)
  app.on('will-quit', () => notch?.set(null))
  // The renderer relays this to the server so a phone push can stay quiet while the
  // Mac is in use. A reloaded renderer asks for the current value instead of waiting a beat.
  const presence = createPresenceMonitor({
    power: powerMonitor,
    report: (active) => {
      if (mainWindow !== null && !mainWindow.isDestroyed()) mainWindow.webContents.send(PRESENCE_CHANNEL, active)
    },
  })
  ipcMain.handle(PRESENCE_CHANNEL, () => presence.current())
  app.on('will-quit', () => presence.stop())
  registerFileIpc(() => mainWindow)
  registerFolderDialogIpc(() => mainWindow)
  registerLocalAccessIpc(manorWindows)
  const stopArmed = registerComputerStopIpc(() => mainWindow)
  registerPermissionsIpc({
    owner: () => mainWindow,
    driver: embeddedDriverPath(process.resourcesPath),
    onGranted: () => { void embeddedDriver?.restart() },
  })
  registerChromeIpc()
  registerDictation()
  quickAsk = new QuickAsk({
    rendererUrl: resolveRendererUrl(process.env.MANOR_DESKTOP_URL),
    preload: path.join(__dirname, 'preload.js'),
    store: quickAskStore(path.join(app.getPath('userData'), 'quick-ask.json')),
    helper: captureHelperPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
    owner: () => mainWindow,
    stopArmed,
    showChat: (chatId) => raiseChatAnywhere(mainWindow, chatId, createWindow),
    showManor: () => {
      if (mainWindow === null || mainWindow.isDestroyed()) void createWindow()
      else mainWindow.show()
      if (process.platform === 'darwin') app.focus({ steal: true })
    },
  })
  app.on('will-quit', () => quickAsk?.end())
  // The browser stores, adblock engine, and browser Chromium partition stay uninitialized
  // until the first browser IPC needs them, saving ~25 MB of idle main-process memory.
  // Consent-off snapshot cleanup still runs on launch, serialized on the profile queue
  // so it can never race with enabling import.
  browserProfileTransition = browserProfileTransition
    .catch(() => undefined)
    .then(() => ownedBrowserImport().cleanupIfDisabled().catch(() => undefined))
  app.on('will-quit', () => browserAdblock?.stop())
  await createWindow()

  app.on('activate', (_event, hasVisibleWindows) => {
    if (mainWindow === null || mainWindow.isDestroyed()) void createWindow()
    // A window the notch kept alive behind its close button comes back on a Dock click.
    else if (!hasVisibleWindows || (quickAsk?.visible === true && !mainWindow.isVisible())) mainWindow.show()
  })
})

/**
 * Local dictation: the speech models under userData, downloaded through Electron's
 * network stack so the system proxy applies, and transcription in its own utility
 * process. Both stop at quit, which aborts a download and frees a loaded model.
 */
function registerDictation(): void {
  const store = new DictationModelStore({
    root: path.join(app.getPath('userData'), 'dictation-models'),
    fetch: (url, init) => net.fetch(url, init),
    catalog: DICTATION_CATALOG,
    onChange: (models) => pushDictationModels(manorWindows(), models),
  })
  const service = new DictationService({
    store,
    spawnHost: () => {
      const child = utilityProcess.fork(path.join(__dirname, 'dictationHost.js'), [], { serviceName: 'Manor dictation' })
      return {
        post: (message) => child.postMessage(message),
        onMessage: (listener) => { child.on('message', listener) },
        onExit: (listener) => { child.once('exit', listener) },
        kill: () => { child.kill() },
      }
    },
  })
  registerDictationIpc({ owners: manorWindows, store, service })
  app.on('will-quit', () => {
    store.stop()
    service.stop()
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// A sign-in popup is its own page drawn over its tab, not an attached webview. While it
// is the page on screen, Manor's keys reach Manor from it as from the tab.
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'webview') browserKeys.watchPopup(contents)
})

/**
 * Makes sure there is a server to show. Told where one is, finding one on the usual
 * port (a checkout, a LaunchAgent), or with the stable LaunchAgent loaded but not
 * listening yet, the app is only its window. Otherwise it starts the copy it carries
 * and stops it again on quit. False when that failed and the app is on its way out.
 */
async function ensureServer(): Promise<boolean> {
  // `MANOR_DESKTOP_SERVER=bundled` starts the app's own copy even beside a running
  // server, on another port: a second, separate Manor, which is also how the
  // packaged app is tested on a Mac that already runs one.
  const own = process.env.MANOR_DESKTOP_SERVER === 'bundled'
  if (!own && await serverElsewhere({ origin: DEFAULT_RENDERER_URL, told: process.env.MANOR_DESKTOP_URL !== undefined })) return true
  const entry = bundledServerEntry(process.resourcesPath)
  // A build without the bundle (`pnpm dev`) keeps waiting for a server somebody starts.
  if (entry === null) return true
  // Only this server's turns run in Manor's own responsibility chain, so only it gets
  // the embedded driver. A window on another server keeps that server's CuaDriver.app.
  const driver = embeddedDriverPath(process.resourcesPath)
  if (driver !== null) {
    embeddedDriver = new EmbeddedDriver(driver)
    embeddedDriver.start()
    app.on('will-quit', () => embeddedDriver?.stop())
  }
  let updating: BrowserWindow | null = null
  try {
    const server = await startBundledServer({
      entry, execPath: process.execPath, resourcesPath: process.resourcesPath,
      onUpdating: (child) => {
        updating = showUpdating()
        // Quitting now would otherwise leave that server running without an app.
        app.once('will-quit', () => child.kill('SIGTERM'))
      },
      ...(driver === null || embeddedDriver === null ? {} : { computer: { driver, socket: embeddedDriver.socket } }),
    })
    process.env.MANOR_DESKTOP_URL = `${server.origin}/`
    app.on('will-quit', () => server.stop())
    // Quitting stops this server and every turn it runs, so a quit with work running asks first.
    quitGuard = createQuitGuard({
      read: () => readWorking(server.origin),
      ask: async (question) => {
        const options = { type: 'warning' as const, ...question }
        // A sheet on a window not shown yet would be out of reach, and hold the quit for good.
        const owner = mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null
        const { response } = owner === null ? await dialog.showMessageBox(options) : await dialog.showMessageBox(owner, options)
        return response === 0
      },
      quit: () => app.quit(),
    })
    // The server going away under a running app leaves a window that can do nothing.
    // Nothing is left to protect then, so that quit never asks.
    server.child.once('exit', () => {
      quitGuard?.release()
      if (!quitting) app.quit()
    })
    return true
  } catch (error: unknown) {
    // The daemon only serves this app's own server.
    embeddedDriver?.stop()
    embeddedDriver = null
    // At login a LaunchAgent's server may still be starting and hold the database.
    if (!own && await waitForManor(DEFAULT_RENDERER_URL, 30_000)) return true
    dialog.showErrorBox('Manor could not start', messageOf(error))
    app.quit()
    return false
  } finally {
    const window = updating as BrowserWindow | null
    if (window !== null && !window.isDestroyed()) window.destroy()
  }
}

/** Says why no window opens yet: an update of the stored data can take minutes. */
function showUpdating(): BrowserWindow {
  const window = new BrowserWindow({ width: 420, height: 160, resizable: false, minimizable: false, title: 'Manor', backgroundColor: 'black' })
  void window.loadURL(messagePage('<p>Manor is updating your data.</p><p>This can take a few minutes. Your chats stay as they are.</p>')).catch(() => undefined)
  return window
}

async function createWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 960,
    minHeight: 680,
    show: false,
    backgroundColor: 'black',
    // The traffic lights sit inside the app instead of on a title bar of their own, so
    // the window has one less horizontal band. macOS only; elsewhere the platform keeps
    // its own frame. The renderer reserves the corner they land in, keyed off
    // `manorDesktop.platform` — the same darwin rule, stated twice because a sandboxed
    // preload cannot import a shared constant.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: trafficLightPositionForZoom(1) }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: true,
      disableHtmlFullscreenWindowResize: true,
    },
  })
  mainWindow = window
  bindPageFullscreen(window)
  guardWebviewAttachments(window, () => browserManager?.webviews)
  window.webContents.on('before-input-event', (event, input) => { if (window === mainWindow) browserKeys.fromKey(event, input) })
  window.webContents.on('did-attach-webview', (_event, guest) => {
    guest.on('before-input-event', (event, input) => { if (window === mainWindow) browserKeys.fromKey(event, input, guest) })
  })
  // If the browser subsystem was already initialized earlier in this process, reattach
  // it to the recreated window; otherwise defer until the first active browser IPC.
  if (browserSession !== null) {
    browserProfileStarted = true
    attachBrowserManager(window, browserSession)
  } else {
    browserProfileStarted = false
  }

  window.webContents.setWindowOpenHandler(({ url }) => {
    // Websites and mailto leave through the system; any other protocol goes nowhere.
    const safe = externalOpenUrl(url)
    if (safe !== null) void shell.openExternal(safe)
    return { action: 'deny' }
  })

  const rendererUrl = resolveRendererUrl(process.env.MANOR_DESKTOP_URL)
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedRendererNavigation(url, rendererUrl)) event.preventDefault()
  })
  bindWindowChrome(
    window,
    (zoom) => {
      if (!window.isDestroyed()) window.webContents.send(ZOOM_CHANNEL, zoom)
    },
    (fullscreen) => {
      if (!window.isDestroyed()) window.webContents.send(FULLSCREEN_CHANNEL, fullscreen)
    },
    (key) => {
      if (zoomKeysClaimed) window.webContents.send(HOUSE_KEY_CHANNEL, key)
      return zoomKeysClaimed
    },
  )
  windowShown = bindWindowShown(window, (shown) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(WINDOW_SHOWN_CHANNEL, shown)
  })
  window.webContents.on('render-process-gone', () => {
    void browserManager?.stopPreview()
    // The page that derived the notch status is gone, and a stale count is worse than none.
    notch?.set(null)
  })
  window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (!mainFrame || inPlace) return
    // A reloaded page never lets go of its claim; without this the app could no longer be zoomed.
    zoomKeysClaimed = false
    void browserManager?.stopPreview()
    notch?.set(null)
  })
  window.once('ready-to-show', () => window.show())
  window.on('close', (event) => {
    // The notch status comes from this window's page, which also holds what is unread.
    // While the switch is on, closing the window hides it, so the notch keeps its feed.
    if (!quitting && notch?.active === true) {
      event.preventDefault()
      hideKeepingPage(window)
      return
    }
    const manager = browserManager
    browserManager = null
    browserProfileStarted = false
    void manager?.closeAll()
    void browserSession?.cookies.flushStore().catch(() => undefined)
  })
  window.on('closed', () => {
    notch?.set(null)
    mainWindow = null
    windowShown = null
    browserChromeFocused = false
    closeTabClaimed = false
    zoomKeysClaimed = false
  })

  await loadRenderer(window, rendererUrl)
}

/** Hides a window without leaving its full screen Space behind as a black screen. */
function hideKeepingPage(window: BrowserWindow): void {
  if (!window.isFullScreen()) {
    window.hide()
    return
  }
  window.once('leave-full-screen', () => window.hide())
  window.setFullScreen(false)
}

/**
 * Electron's default View menu reloads Manor even when the Browser has focus.
 * Route ⌘R by focus below and leave the default reload items out of the menu.
 */
function installAppMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { role: 'toggleDevTools' }, { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
      { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
  ]))
}

function registerBrowserIpc(): void {
  ipcMain.on('manor:zoom-keys-claim', (event, claim: unknown) => {
    if (event.sender === mainWindow?.webContents && typeof claim === 'boolean') zoomKeysClaimed = claim
  })
  ipcMain.on('manor:close-tab-claim', (event, claim: unknown) => {
    if (event.sender === mainWindow?.webContents && typeof claim === 'boolean') closeTabClaimed = claim
  })
  ipcMain.on('manor:browser:shortcut-focus', (event, focused: unknown) => {
    if (event.sender === mainWindow?.webContents && typeof focused === 'boolean') browserChromeFocused = focused
  })
  // The third positional slot is the retired tab-persistence flag, kept so installed shells and newer web bundles agree on argument positions.
  ipcMain.handle('manor:browser:show', async (event, bounds: unknown, chatId: unknown, _retiredPersistFlag: unknown, presentation: unknown) => {
    if (presentation !== undefined && presentation !== 'sidebar' && presentation !== 'floating') throw new Error('Invalid browser presentation.')
    await (await readyManager(event)).show(bounds, checkedChatId(chatId), undefined, presentation)
  })
  ipcMain.handle('manor:browser:hide', async (event) => {
    ownedWindow(event)
    browserChromeFocused = false
    if (browserManager === null && !browserProfileStarted) return
    await (await readyManager(event)).hide()
  })
  ipcMain.handle('manor:browser:webviews:list', async (event) => {
    ownedWindow(event)
    if (browserManager === null && !browserProfileStarted) return { revision: 0, surfaces: [] }
    return (await readyManager(event)).webviews.list()
  })
  ipcMain.handle('manor:browser:webviews:attach', async (event, id: unknown, token: unknown, contentsId: unknown) => {
    if (typeof contentsId !== 'number' || !Number.isSafeInteger(contentsId) || contentsId <= 0) throw new Error('Invalid browser guest id.')
    await (await readyManager(event)).webviews.attach(checkedChatId(id), checkedChatId(token), contentsId)
  })
  ipcMain.handle('manor:browser:webviews:presented', async (event, id: unknown, token: unknown, revision: unknown) => {
    if (typeof revision !== 'number') throw new Error('Invalid browser layout revision.')
    ;(await readyManager(event)).webviews.presented(checkedChatId(id), checkedChatId(token), revision)
  })
  ipcMain.handle('manor:browser:close', async (event, chatId: unknown) => {
    ownedWindow(event)
    const id = checkedChatId(chatId)
    if (browserManager === null && !browserProfileStarted) {
      const memory = ownedDmTabMemory()
      const remembered = memory.load()
      if (remembered.delete(id)) memory.save(remembered)
      return
    }
    await (await readyManager(event)).close(id)
  })
  ipcMain.handle('manor:browser:set-settled-chats', async (event, chatIds: unknown) => {
    ownedWindow(event)
    if (!Array.isArray(chatIds)) throw new Error('Browser IPC received an invalid chat list.')
    settledBrowserChats = chatIds.map(checkedChatId)
    if (browserManager === null && !browserProfileStarted) return
    ;(await readyManager(event)).setSettledChats(settledBrowserChats)
  })
  ipcMain.handle('manor:browser:begin-bot-use', async (event, chatId: unknown) => {
    (await readyManager(event)).beginBotUse(checkedChatId(chatId))
  })
  ipcMain.handle('manor:browser:interrupt-bot-input', async (event, chatId: unknown) => {
    await (await readyManager(event)).interruptBotInput(checkedChatId(chatId))
  })
  ipcMain.handle('manor:browser:end-bot-use', async (event, chatId: unknown) => {
    await (await readyManager(event)).endBotUse(checkedChatId(chatId))
  })
  ipcMain.handle('manor:browser:start-preview', async (event, chatId: unknown, subscriptionId: unknown, mode: unknown) => {
    if (mode !== undefined && mode !== 'bot' && mode !== 'manual') throw new Error('Invalid browser preview mode.')
    await (await readyManager(event)).startPreview(checkedChatId(chatId), checkedChatId(subscriptionId), mode)
  })
  ipcMain.handle('manor:browser:stop-preview', async (event, subscriptionId: unknown) => {
    ownedWindow(event)
    if (browserManager === null && !browserProfileStarted) return
    await (await readyManager(event)).stopPreview(checkedChatId(subscriptionId))
  })
  ipcMain.handle('manor:browser:navigate', async (event, url: unknown, chatId: unknown, runId: unknown) => {
    const manager = await readyManager(event)
    if (typeof url !== 'string') throw new Error('Browser navigation needs a URL.')
    return manager.navigate(url, checkedChatId(chatId), optionalRunId(runId))
  })
  ipcMain.handle('manor:browser:snapshot', async (event, chatId: unknown) =>
    (await readyManager(event)).snapshot(checkedChatId(chatId)))
  ipcMain.handle('manor:browser:click', async (event, selector: unknown, chatId: unknown, runId: unknown) => {
    if (typeof selector !== 'string') throw new Error('Browser click needs a selector.')
    return (await readyManager(event)).click(selector, checkedChatId(chatId), optionalRunId(runId))
  })
  ipcMain.handle('manor:browser:type', async (event, selector: unknown, text: unknown, chatId: unknown, runId: unknown) => {
    if (typeof selector !== 'string' || typeof text !== 'string') throw new Error('Browser type needs a selector and text.')
    return (await readyManager(event)).type(selector, text, checkedChatId(chatId), optionalRunId(runId))
  })
  ipcMain.handle('manor:browser:select', async (event, selector: unknown, choice: unknown, chatId: unknown, runId: unknown) => {
    if (typeof selector !== 'string' || typeof choice !== 'object' || choice === null || Array.isArray(choice)) {
      throw new Error('Browser select needs a selector and an option value or label.')
    }
    const { value, label } = choice as Record<string, unknown>
    if (value !== undefined && typeof value !== 'string') throw new Error('Browser select value must be a string.')
    if (label !== undefined && typeof label !== 'string') throw new Error('Browser select label must be a string.')
    return (await readyManager(event)).selectOption(
      selector,
      { ...(value === undefined ? {} : { value }), ...(label === undefined ? {} : { label }) },
      checkedChatId(chatId),
      optionalRunId(runId),
    )
  })
  ipcMain.handle('manor:browser:press', async (event, key: unknown, chatId: unknown, runId: unknown) => {
    if (typeof key !== 'string') throw new Error('Browser press needs a key.')
    return (await readyManager(event)).press(key, checkedChatId(chatId), optionalRunId(runId))
  })
  ipcMain.handle('manor:browser:scroll', async (event, deltaX: unknown, deltaY: unknown, chatId: unknown, runId: unknown) => {
    if (typeof deltaX !== 'number' || typeof deltaY !== 'number') throw new Error('Browser scroll needs numeric deltas.')
    return (await readyManager(event)).scroll(deltaX, deltaY, checkedChatId(chatId), optionalRunId(runId))
  })
  ipcMain.handle('manor:browser:wait', async (event, condition: unknown, chatId: unknown, runId: unknown) => {
    if (typeof condition !== 'object' || condition === null || Array.isArray(condition)) {
      throw new Error('Browser wait needs a selector or text condition.')
    }
    const { selector, text, state, timeoutMs } = condition as Record<string, unknown>
    if (selector !== undefined && typeof selector !== 'string') throw new Error('Browser wait selector must be a string.')
    if (text !== undefined && typeof text !== 'string') throw new Error('Browser wait text must be a string.')
    if (state !== undefined && state !== 'visible' && state !== 'hidden') throw new Error('Browser wait state must be "visible" or "hidden".')
    if (timeoutMs !== undefined && typeof timeoutMs !== 'number') throw new Error('Browser wait timeoutMs must be a number.')
    return (await readyManager(event)).wait(
      {
        ...(selector === undefined ? {} : { selector }),
        ...(text === undefined ? {} : { text }),
        ...(state === undefined ? {} : { state }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      },
      checkedChatId(chatId),
      optionalRunId(runId),
    )
  })
  ipcMain.handle('manor:browser:screenshot', async (event, chatId: unknown) =>
    (await readyManager(event)).screenshot(checkedChatId(chatId)))
  ipcMain.handle('manor:browser:select-page-context', async (event, chatId: unknown) =>
    (await readyManager(event)).selectPageContext(checkedChatId(chatId)))
  ipcMain.handle('manor:browser:tabs', async (event, chatId: unknown, select: unknown) => {
    if (select !== undefined && (typeof select !== 'string' || select === '')) {
      throw new Error('Browser tab selection needs a tab id.')
    }
    return (await readyManager(event)).tabs(checkedChatId(chatId), select)
  })
  ipcMain.handle('manor:browser:new-tab', async (event, chatId: unknown, url: unknown) => {
    if (url !== undefined && typeof url !== 'string') throw new Error('Opening a browser tab needs a URL.')
    return (await readyManager(event)).newTab(checkedChatId(chatId), url)
  })
  ipcMain.handle('manor:browser:close-tab', async (event, tabId: unknown, chatId: unknown) => {
    if (typeof tabId !== 'string' || tabId === '') throw new Error('Closing a browser tab needs a tab id.')
    return (await readyManager(event)).closeTab(tabId, checkedChatId(chatId))
  })
  ipcMain.handle('manor:browser:reopen-tab', async (event, chatId: unknown) =>
    (await readyManager(event)).reopenClosedTab(checkedChatId(chatId)))
  ipcMain.handle('manor:browser:find', async (event, chatId: unknown, query: unknown, options: unknown) => {
    if (typeof query !== 'string') throw new Error('Find on page needs text.')
    const { forward, next } = (typeof options === 'object' && options !== null ? options : {}) as Record<string, unknown>
    return (await readyManager(event)).findInPage(checkedChatId(chatId), query, forward !== false, next === true)
  })
  ipcMain.handle('manor:browser:stop-find', async (event, chatId: unknown) =>
    (await readyManager(event)).stopFind(checkedChatId(chatId)))
  ipcMain.on(GUEST_UNHANDLED_KEY_CHANNEL, browserKeys.declined)
  ipcMain.handle('manor:browser:cancel-sign-in', async (event, tabId: unknown, chatId: unknown) => {
    if (typeof tabId !== 'string' || tabId === '') throw new Error('Cancelling a sign-in needs a tab id.')
    return (await readyManager(event)).cancelSignIn(tabId, checkedChatId(chatId))
  })
  ipcMain.handle('manor:browser:pin-tab', async (event, tabId: unknown, chatId: unknown, pinned: unknown) => {
    if (typeof tabId !== 'string' || tabId === '') throw new Error('Pinning a browser tab needs a tab id.')
    if (typeof pinned !== 'boolean') throw new Error('Browser tab pin state must be a boolean.')
    return (await readyManager(event)).pinTab(tabId, checkedChatId(chatId), pinned)
  })
  ipcMain.handle('manor:browser:move-tab', async (event, tabId: unknown, chatId: unknown, index: unknown) => {
    if (typeof tabId !== 'string' || tabId === '') throw new Error('Moving a browser tab needs a tab id.')
    if (!Number.isInteger(index)) throw new Error('A browser tab moves to a whole-number position.')
    return (await readyManager(event)).moveTab(tabId, checkedChatId(chatId), index as number)
  })
  ipcMain.handle('manor:browser:back', async (event, chatId: unknown) =>
    (await readyManager(event)).goBack(checkedChatId(chatId)))
  ipcMain.handle('manor:browser:forward', async (event, chatId: unknown) =>
    (await readyManager(event)).goForward(checkedChatId(chatId)))
  ipcMain.handle('manor:browser:reload', async (event, chatId: unknown) =>
    (await readyManager(event)).reload(checkedChatId(chatId)))
  ipcMain.handle('manor:browser:configure', async (event, chatId: unknown, settings: unknown) =>
    (await readyManager(event)).configure(checkedChatId(chatId), settings))
  ipcMain.handle('manor:browser:hard-reload', async (event, chatId: unknown) =>
    (await readyManager(event)).hardReload(checkedChatId(chatId)))
  ipcMain.handle('manor:browser:open-devtools', async (event, chatId: unknown) =>
    (await readyManager(event)).openDevTools(checkedChatId(chatId)))
  ipcMain.handle('manor:browser:open-preview-window', async (event, chatId: unknown) =>
    (await readyManager(event)).openPreviewWindow(checkedChatId(chatId)))
  ipcMain.handle('manor:browser:clear-cookies', async (event) => (await readyManager(event)).clearCookies())
  ipcMain.handle('manor:browser:clear-cache', async (event) => (await readyManager(event)).clearCache())
  ipcMain.handle('manor:browser:set-site-adblock', async (event, chatId: unknown, blocking: unknown) => {
    if (typeof blocking !== 'boolean') throw new Error('The ad block switch must be a boolean.')
    await (await readyManager(event)).setSiteAdblock(checkedChatId(chatId), blocking)
  })
  ipcMain.handle('manor:browser:history', async (event, query: unknown) => {
    if (query !== undefined && typeof query !== 'string') throw new Error('Browser history search needs text.')
    return (await readyManager(event)).history(query)
  })
  ipcMain.handle('manor:browser:address-matches', async (event, query: unknown) => {
    if (typeof query !== 'string') throw new Error('Address suggestions need text.')
    return (await readyManager(event)).addressMatches(query)
  })
  ipcMain.handle('manor:browser:local-servers', (event) => {
    ownedWindow(event)
    // Manor's own page is never a local server to open inside Manor.
    return listLocalServers(new Set([Number(new URL(resolveRendererUrl(process.env.MANOR_DESKTOP_URL)).port)]))
  })
  ipcMain.handle('manor:browser:bookmarks', (event) => {
    ownedWindow(event)
    return ownedBrowserBookmarks().list()
  })
  ipcMain.handle('manor:browser:toggle-bookmark', (event, url: unknown, title: unknown) => {
    ownedWindow(event)
    if (typeof url !== 'string' || typeof title !== 'string') throw new Error('A bookmark needs a URL and title.')
    return ownedBrowserBookmarks().toggle(url, title)
  })
  ipcMain.handle('manor:browser:fill-password', async (event, chatId: unknown, loginId: unknown) => {
    if (typeof loginId !== 'string' || loginId === '') throw new Error('Pick a saved password to fill.')
    await (await readyManager(event)).fillPassword(checkedChatId(chatId), loginId)
  })
  ipcMain.handle('manor:browser:find-saved-login', async (event, chatId: unknown, username: unknown) => {
    if (username !== undefined && typeof username !== 'string') throw new Error('A saved login is named by its username.')
    return (await readyManager(event)).findSavedLogin(checkedChatId(chatId), username)
  })
  ipcMain.handle('manor:browser:fill-saved-login', async (event, chatId: unknown, target: unknown) => {
    const { tabId, pageId, origin, loginId } = (typeof target === 'object' && target !== null ? target : {}) as Record<string, unknown>
    if (typeof tabId !== 'string' || typeof pageId !== 'number' || typeof origin !== 'string' || typeof loginId !== 'string') {
      throw new Error('A saved login fill needs the tab, page, origin and login its card named.')
    }
    return (await readyManager(event)).fillSavedLogin(checkedChatId(chatId), { tabId, pageId, origin, loginId })
  })
  ipcMain.handle('manor:browser:find-password-field', async (event, chatId: unknown) =>
    (await readyManager(event)).findPasswordField(checkedChatId(chatId)))
  ipcMain.handle('manor:browser:fill-secret', async (event, chatId: unknown, target: unknown) => {
    const { tabId, pageId, origin, value, login } = (typeof target === 'object' && target !== null ? target : {}) as Record<string, unknown>
    const signIn = login === undefined ? undefined : signInAnswer(login)
    if (typeof tabId !== 'string' || typeof pageId !== 'number' || typeof origin !== 'string' || typeof value !== 'string' || signIn === null) {
      throw new Error('A secret fill needs the tab, page and origin its card named.')
    }
    return (await readyManager(event)).fillSecret(checkedChatId(chatId), {
      tabId, pageId, origin, value, ...(signIn === undefined ? {} : { login: signIn }),
    })
  })
  ipcMain.handle('manor:browser:answer-password-offer', async (event, chatId: unknown, tabId: unknown, choice: unknown) => {
    if (typeof tabId !== 'string' || (choice !== 'save' && choice !== 'never' && choice !== 'dismiss')) {
      throw new Error('A password offer needs its tab and a choice.')
    }
    const manager = await readyManager(event)
    await manager.answerPasswordOffer(checkedChatId(chatId), tabId, choice)
    manager.republish()
  })
  ipcMain.handle('manor:browser:saved-passwords', (event): BrowserSavedPasswords => {
    ownedWindow(event)
    return savedPasswordList()
  })
  ipcMain.handle('manor:browser:remove-saved-passwords', (event, target: unknown): BrowserSavedPasswords => {
    ownedWindow(event)
    const passwords = ownedBrowserPasswords()
    const { loginId, neverSaveOrigin } = (typeof target === 'object' && target !== null ? target : {}) as Record<string, unknown>
    if (target === undefined) passwords.removeAll()
    else if (typeof loginId === 'string' && loginId !== '') passwords.remove(loginId)
    else if (typeof neverSaveOrigin === 'string') passwords.allowSaving(neverSaveOrigin)
    else throw new Error('Pick a saved password or site to remove.')
    browserManager?.republish()
    return savedPasswordList()
  })
  ipcMain.handle('manor:browser:stop', async (event, chatId: unknown) =>
    (await readyManager(event)).stopLoading(checkedChatId(chatId)))
  ipcMain.handle('manor:browser:clear-data', async (event) => {
    const window = ownedWindow(event)
    await browserProfileTransition.catch(() => undefined)
    if (await ownedBrowserImport().isEnabled()) await queueBrowserProfileReplacement(window, false)
    await (await readyManager(event)).clearData()
  })
  ipcMain.handle('manor:browser:import-status', async (event) => {
    ownedWindow(event)
    await browserProfileTransition.catch(() => undefined)
    return ownedBrowserImport().status()
  })
  ipcMain.handle('manor:browser:set-import', async (event, enabled: unknown, browser: unknown) => {
    const window = ownedWindow(event)
    if (typeof enabled !== 'boolean') throw new Error('Browser import consent must be a boolean.')
    const source = IMPORT_BROWSER_IDS.find((id) => id === browser)
    if (browser !== undefined && browser !== null && source === undefined) throw new Error('That browser is not one Manor can copy from.')
    await queueBrowserProfileReplacement(window, enabled, source)
    return ownedBrowserImport().status()
  })
}

function queueBrowserProfileReplacement(window: BrowserWindow, enabled: boolean, browser?: ImportBrowserId): Promise<void> {
  const transition = browserProfileTransition
    .catch(() => undefined)
    .then(() => replaceBrowserProfile(window, enabled, browser))
  browserProfileTransition = transition
  return transition
}

async function installBrowserManager(
  window: BrowserWindow,
  prepared: PreparedBrowserProfile | null | undefined,
): Promise<void> {
  const history = ownedBrowserHistory()
  importSavedPasswords(prepared)
  if (prepared === null || prepared === undefined) {
    history.clearImported()
  } else {
    try { history.replaceImported(prepared.path) }
    catch (error: unknown) {
      // History is useful but not a credential boundary. A changed source schema must
      // not turn an otherwise valid signed-in browser into a startup failure.
      history.clearImported()
      console.warn('[manor] browser history import failed', messageOf(error))
    }
  }
  const profile = prepared === null || prepared === undefined
    ? session.fromPartition(BROWSER_PROFILE_PARTITION)
    : session.fromPath(prepared.path)
  profile.setUserAgent(chromeUserAgent(profile.getUserAgent()))
  bindCookieFlush(profile)
  profile.setPermissionCheckHandler((_contents, permission) => allowsBrowserPagePermission(permission))
  profile.setPermissionRequestHandler((_contents, permission, callback) => callback(allowsBrowserPagePermission(permission)))
  ownedBrowserAdblock().attach(profile)
  if (prepared !== null && prepared !== undefined) {
    try {
      const refused = await installCookies(profile.cookies, prepared.cookies)
      if (refused > 0) console.warn(`[manor] ${refused} of ${prepared.cookies.length} copied browser cookies were refused`)
      profile.flushStorageData()
    } catch (error: unknown) {
      // A fresh copy holds only the source's state, so a half import is wiped. A kept
      // generation also holds Manor's own logins and is left for the next launch.
      if (prepared.fresh) await profile.clearData()
      throw error
    }
  }
  browserSession = profile
  attachBrowserManager(window, profile)
}

/** The source browser's saved passwords follow the toggle: imported while on, removed once off. */
function importSavedPasswords(prepared: PreparedBrowserProfile | null | undefined): void {
  try {
    if (prepared === null || prepared === undefined) ownedBrowserPasswords().clearImported()
    else ownedBrowserPasswords().replaceImported(prepared.logins, prepared.neverSaveOrigins)
  } catch (error: unknown) {
    // Like history, saved passwords help but are not what keeps a site signed in.
    console.warn('[manor] saved passwords import failed', messageOf(error))
  }
}

/**
 * Electron writes cookies to disk only every 30 seconds. A sign-in is flushed about
 * a second after it lands, so a killed or restarted app does not lose it.
 */
function bindCookieFlush(profile: Session): void {
  let pending: NodeJS.Timeout | undefined
  profile.cookies.on('changed', () => {
    if (pending !== undefined) return
    pending = setTimeout(() => {
      pending = undefined
      void profile.cookies.flushStore().catch(() => undefined)
    }, 1_000)
  })
}

function attachBrowserManager(window: BrowserWindow, profile: Session): void {
  browserProfileError = null
  browserManager = new BrowserManager(
    window,
    profile,
    (state) => {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(BROWSER_STATE_CHANNEL, state)
    },
    undefined,
    ownedDmTabMemory(),
    (update) => {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(BROWSER_PREVIEW_CHANNEL, update)
    },
    ownedBrowserHistory(),
    { processMemory: () => new Map(app.getAppMetrics().map((metric) => [metric.pid, metric.memory.workingSetSize])) },
    ownedPasswordAutofill(),
    ownedBrowserAdblock(),
  )
  browserManager.setSettledChats(settledBrowserChats)
}

async function replaceBrowserProfile(window: BrowserWindow, enabled: boolean, browser?: ImportBrowserId): Promise<void> {
  const profiles = ownedBrowserImport()
  const previousManager = browserManager
  const previousSession = browserSession
  browserManager = null
  browserSession = null
  await previousManager?.closeAll()
  previousSession?.flushStorageData()

  if (enabled) {
    let prepared: PreparedBrowserProfile
    try {
      prepared = await profiles.enable(browser)
    } catch (error: unknown) {
      // The copy could not be made. A copy that was already in use (a switch to
      // another browser that failed) is still whole and comes back; without one
      // this is the ordinary profile.
      const kept = await profiles.prepareEnabledSnapshot().catch(() => null)
      await installBrowserManager(window, kept)
      throw error
    }
    try {
      await installBrowserManager(window, prepared)
    } catch (error: unknown) {
      // A failed switch does not retain the just-copied credentials.
      try {
        await profiles.disable()
      } catch {
        throw new Error(`${messageOf(error)} Manor also could not delete the failed browser copy.`)
      }
      await installBrowserManager(window, null)
      throw error
    }
    return
  }

  try {
    await previousSession?.clearData()
    await profiles.disable()
    await installBrowserManager(window, null)
  } catch (error: unknown) {
    // Revocation is not reported as complete while credentials still exist.
    if (previousSession !== null) {
      browserSession = previousSession
      attachBrowserManager(window, previousSession)
    }
    throw error
  }
}

function registerChromeIpc(): void {
  ipcMain.handle(ZOOM_CHANNEL, (event) => {
    if (mainWindow === null || event.sender.id !== mainWindow.webContents.id) {
      throw new Error('Zoom IPC came from outside the Manor window.')
    }
    return mainWindow.webContents.getZoomFactor()
  })
  ipcMain.handle(FULLSCREEN_CHANNEL, (event) => {
    if (mainWindow === null || event.sender.id !== mainWindow.webContents.id) {
      throw new Error('Fullscreen IPC came from outside the Manor window.')
    }
    return mainWindow.isFullScreen()
  })
  ipcMain.handle(WINDOW_SHOWN_CHANNEL, (event) => {
    if (mainWindow === null || event.sender.id !== mainWindow.webContents.id) {
      throw new Error('Window IPC came from outside the Manor window.')
    }
    return windowShown?.() ?? true
  })
}

function ensureBrowserStarted(window: BrowserWindow): void {
  if (browserProfileStarted) return
  browserProfileStarted = true
  // Loads the cached lists and refreshes them behind the page; pages never wait for it.
  void ownedBrowserAdblock().start()
  browserProfileTransition = browserProfileTransition.catch(() => undefined).then(async () => {
    if (browserSession !== null) {
      if (browserManager === null && !window.isDestroyed()) attachBrowserManager(window, browserSession)
      return
    }
    try {
      const snapshot = await ownedBrowserImport().prepareEnabledSnapshot()
      if (!window.isDestroyed()) await installBrowserManager(window, snapshot)
    } catch (error: unknown) {
      // Fail closed: an enabled browser copy that cannot be refreshed never falls back to
      // Manor's ordinary profile. The status bridge carries the actionable error.
      browserHistory?.clearImported()
      browserProfileError = messageOf(error)
    }
  })
}

async function readyManager(event: IpcMainInvokeEvent): Promise<BrowserManager> {
  const window = ownedWindow(event)
  ensureBrowserStarted(window)
  await browserProfileTransition.catch(() => undefined)
  if (browserManager === null) {
    const message = browserProfileError ?? 'The Manor browser is not ready.'
    throw new Error(`${BROWSER_PROFILE_UNAVAILABLE}: ${message}`)
  }
  return browserManager
}

function ownedWindow(event: IpcMainInvokeEvent): BrowserWindow {
  if (mainWindow === null || event.sender.id !== mainWindow.webContents.id) {
    throw new Error('Browser IPC came from outside the Manor window.')
  }
  return mainWindow
}

function ownedBrowserImport(): BrowserProfileSnapshot {
  browserImport ??= new BrowserProfileSnapshot({ manorDataDirectory: app.getPath('userData') })
  return browserImport
}

function ownedDmTabMemory(): DmTabMemory {
  if (dmTabMemory === null) {
    dmTabMemory = createFileDmTabMemory(path.join(app.getPath('userData'), 'dm-browser-tabs.json'))
  }
  return dmTabMemory
}

function ownedBrowserHistory(): BrowserHistoryStore {
  browserHistory ??= new BrowserHistoryStore(path.join(app.getPath('userData'), 'browser-history.sqlite'))
  return browserHistory
}

function savedPasswordList(): BrowserSavedPasswords {
  const passwords = ownedBrowserPasswords()
  return { logins: passwords.list(), neverSave: passwords.neverSaveList() }
}

function ownedBrowserPasswords(): BrowserPasswordStore {
  browserPasswords ??= new BrowserPasswordStore(path.join(app.getPath('userData'), 'browser-passwords.sqlite'), {
    encrypt: (plaintext) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Manor Safe Storage is unavailable, so passwords cannot be saved.')
      return safeStorage.encryptString(plaintext)
    },
    decrypt: (encrypted) => safeStorage.decryptString(encrypted),
  })
  return browserPasswords
}

function ownedPasswordAutofill(): PasswordAutofill {
  passwordAutofill ??= new PasswordAutofill(ownedBrowserPasswords(), ipcMain)
  return passwordAutofill
}

function ownedBrowserAdblock(): BrowserAdblock {
  browserAdblock ??= new BrowserAdblock({
    directory: path.join(app.getPath('userData'), 'browser-adblock'),
    ipcMain,
    contentsById: (id) => webContents.fromId(id),
    buildEngine: buildAdblockEngine,
    loadEngine: loadAdblockEngine,
    preloadPath: ADBLOCK_PRELOAD_PATH,
  })
  return browserAdblock
}

function ownedBrowserBookmarks(): BrowserBookmarksStore {
  browserBookmarks ??= new BrowserBookmarksStore(path.join(app.getPath('userData'), 'browser-bookmarks.sqlite'))
  return browserBookmarks
}

const browserKeys = browserKeyForwarding({
  window: () => mainWindow,
  chromeFocused: () => browserChromeFocused,
  accepts: (guest) => browserManager?.acceptsShortcut(guest) ?? false,
  closeTabClaimed: () => closeTabClaimed,
})

function checkedChatId(value: unknown): string {
  if (typeof value !== 'string' || value === '') throw new Error('Browser IPC received an invalid chat id.')
  return value
}

/** The multi-step run a browser action belongs to; absent for a single action. */
function optionalRunId(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value === '' || value.length > 120) throw new Error('Browser run id is invalid.')
  return value
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A sign-in card's username and Save, as the page sent them; null when malformed. */
function signInAnswer(login: unknown): SecretLoginAnswer | null {
  const { username, save } = (typeof login === 'object' && login !== null ? login : {}) as Record<string, unknown>
  const trimmed = typeof username === 'string' ? username.trim() : ''
  return trimmed === '' || trimmed.length > 500 || typeof save !== 'boolean' ? null : { username: trimmed, save }
}
