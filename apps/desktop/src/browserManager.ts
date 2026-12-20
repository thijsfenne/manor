import type {
  BrowserFindResult,
  BrowserLoginFillTarget,
  BrowserLoginLookup,
  BrowserPasswordOfferChoice,
  BrowserPreviewImage,
  BrowserPreviewUpdate,
  BrowserScreenshot,
  BrowserSecretFillTarget,
  BrowserSelectChoice,
  BrowserSessionState,
  BrowserSnapshot,
  BrowserWaitCondition,
  PageContextAttachment,
} from '@manor/contracts'
import type { BrowserWindow, Session } from 'electron'
import { BrowserHost } from './browserHost'
import { withBrowserPainting } from './browserPainting'
import { emptyBrowserHistory, type BrowserHistory } from './browserHistory'
import { BrowserWebviews } from './browserWebviews'
import { noPagePasswords, type PagePasswords } from './browserPasswordAutofill'
import { noPageAdblock, type PageAdblock } from './browserAdblock'
import type { DmTabMemory, DmTabSnapshot } from './dmTabMemory'
import {
  BROWSER_AGENT_STOPPED_MESSAGE,
  BROWSER_HUMAN_INTERRUPTED_MESSAGE,
  BROWSER_TAB_CHANGED_MESSAGE,
  BrowserActionTimeoutError,
  persistableUrl,
  withTimeout,
} from './browserValues'
import { pickDiscard, readMemoryPressure, type LiveTab, type MemoryPressure } from './browserTabBudget'

/**
 * How long parked pages live. No clock closes a tab of a live chat, DM, open Session or
 * the Browser surface: at most `liveTabCap` background tabs keep a renderer, and the
 * least recently seen one over that drops its page, keeping its place in the strip. Under
 * critical memory pressure one more goes per sweep. A settled Session is the exception:
 * its browser closes `settledMs` after it leaves the screen once no agent is using it,
 * and its strip comes back on the next open.
 */
export interface BrowserLifecycle {
  settledMs: number
  sweepMs: number
  liveTabCap: number
  pressure: () => Promise<MemoryPressure | undefined>
  /** Resident kilobytes per renderer process id; empty leaves pressure on plain LRU. */
  processMemory: () => ReadonlyMap<number, number>
}

const LIFECYCLE: BrowserLifecycle = {
  settledMs: 60_000,
  sweepMs: 30_000,
  liveTabCap: 8,
  pressure: readMemoryPressure,
  processMemory: () => new Map(),
}

/** Electron only writes a partition to disk when its name carries this prefix. */
export const BROWSER_PROFILE_PARTITION = 'persist:manor-browser'

/**
 * Nothing the host does may outlive the broker's own thirty-second answer budget.
 * Every neighbouring layer already has a clock; without one here a CDP command
 * against a blocked renderer never settles, and the shield stays raised over a page
 * nobody is driving while the panel goes on naming an agent whose turn ended.
 */
const ACTION_TIMEOUT_MS = 25_000
const SEALED_PREVIEW = 'A page that received a secret has no preview.'

/** Where a multi-step run stands: the tab it works on and how often a person had used that tab. */
interface RunPin {
  id: string
  tabId: string | null
  interruptGeneration: number
}

const pinRun = (id: string, host: BrowserHost): RunPin =>
  ({ id, tabId: host.activeTabId(), interruptGeneration: host.humanInterruptGeneration() })

interface SessionEntry {
  host: BrowserHost
  inputGeneration: number
  /** The latest multi-step run, pinned by its first step and checked by each later one. */
  activeRun?: RunPin
  touchedAt: number
  /** Armed only for a settled Session: closes its browser once it sat the settled time unused, else rearms. */
  timer?: ReturnType<typeof setTimeout>
  restoring?: Promise<void>
}

/**
 * Keeps a multi-step run on the tab it started on, and ends it once a person used that
 * tab between two of its steps. The first step of a run pins both.
 */
function continueRun(entry: SessionEntry, runId: string): void {
  const current = pinRun(runId, entry.host)
  const pinned = entry.activeRun
  if (pinned?.id !== runId) {
    entry.activeRun = current
    return
  }
  if (pinned.tabId !== null && current.tabId !== pinned.tabId) throw new Error(BROWSER_TAB_CHANGED_MESSAGE)
  if (current.interruptGeneration !== pinned.interruptGeneration) throw new Error(BROWSER_HUMAN_INTERRUPTED_MESSAGE)
}

const emptyTabMemory: DmTabMemory = { load: () => new Map(), save: () => {} }

/** Writes whose failure costs only a convenience: logged, never thrown at the page or chat. */
function warnOnFailure(message: string, write: () => void): void {
  try { write() }
  catch (error: unknown) { console.warn(message, error instanceof Error ? error.message : String(error)) }
}

/**
 * One lazy set of live tabs per chat over one persistent browser profile. Exactly
 * one chat is on screen at a time, and which one that is belongs to the panel alone:
 * an agent acting in a chat the user is not looking at runs against its parked tabs and
 * never pulls its page in front of the one they are reading.
 *
 * Every chat remembers its tab URLs and active tab across idle teardown and app
 * quit. The live host still dies; opening that chat restores the list.
 */
export class BrowserManager {
  private readonly sessions = new Map<string, SessionEntry>()
  private visibleId: string | null = null
  private previewIntent: { chatId: string; subscriptionId: string; manual?: true } | null = null
  readonly webviews: BrowserWebviews
  private previewCapture: { intent: NonNullable<BrowserManager['previewIntent']>; tabId: string } | null = null
  private previewWork = Promise.resolve()
  /** Updated before async work, so timeout cleanup can never resurrect stale UI. */
  private visibleIntent: { chatId: string; bounds: unknown } | null = null
  /** Serialises the two visibility verbs, which is the only ordering that matters. */
  private visibility = Promise.resolve()
  /**
   * Live host work (readers) versus a profile clear (one writer). A clear must
   * not snapshot the session map, then watch a second chat open a renderer that
   * writes cookies while `session.clearData()` is still running.
   */
  private inflight = 0
  private idle = Promise.resolve()
  private resolveIdle: () => void = () => {}
  private clearLock = Promise.resolve()
  private clearWaiters = 0
  /** Serialises agent actions and page popups within one chat. */
  private readonly actionTails = new Map<string, Promise<void>>()
  /** Chats whose browser an agent is using this turn; no budget or clock takes their tabs. */
  private readonly agentUse = new Set<string>()
  /** Settled and archived Sessions, as the renderer last named them. Only their browsers close on a clock. */
  private settled = new Set<string>()
  private readonly lifecycle: BrowserLifecycle
  /** Discards run one at a time, so a burst of changes never empties a strip at once. */
  private budget = Promise.resolve()
  private budgetQueued = false
  private readonly sweep: ReturnType<typeof setInterval>
  private readonly persisted: Map<string, DmTabSnapshot>

  constructor(
    private readonly window: BrowserWindow,
    private readonly browserSession: Session,
    /** Where a changed tab strip goes. The renderer holds no browser state of its own. */
    private readonly onState: (state: BrowserSessionState) => void = () => {},
    private readonly actionTimeoutMs = ACTION_TIMEOUT_MS,
    private readonly tabMemory: DmTabMemory = emptyTabMemory,
    private readonly onPreview: (update: BrowserPreviewUpdate) => void = () => {},
    private readonly browserHistory: BrowserHistory = emptyBrowserHistory,
    lifecycle: Partial<BrowserLifecycle> = {},
    private readonly passwords: PagePasswords = noPagePasswords,
    private readonly adblock: PageAdblock = noPageAdblock,
  ) {
    this.webviews = new BrowserWebviews(window, browserSession)
    this.lifecycle = { ...LIFECYCLE, ...lifecycle }
    this.sweep = setInterval(() => { void this.sweepTabs() }, this.lifecycle.sweepMs)
    this.sweep.unref?.()
    this.persisted = tabMemory.load()
    let cleaned = false
    for (const [chatId, snapshot] of this.persisted) {
      const urls = snapshot.urls.map(persistableUrl)
      if (urls.every((url, index) => url === snapshot.urls[index])) continue
      this.persisted.set(chatId, { ...snapshot, urls })
      cleaned = true
    }
    if (cleaned) this.flush()
  }

  /**
   * A browser key is accepted while a browser page is showing, the Browser stage or a
   * chat's own panel alike, and from a page only when it is that browser's active tab.
   */
  acceptsShortcut(source?: Electron.WebContents): boolean {
    if (this.visibleId === null) return false
    return source === undefined || this.sessions.get(this.visibleId)?.host.activeWebContents() === source
  }

  /** Puts one chat's live page under the panel at the bounds the renderer measured. */
  async show(bounds: unknown, chatId: string, _retiredPersistFlag?: boolean, presentation: 'sidebar' | 'floating' = 'sidebar'): Promise<void> {
    const intent = { chatId, bounds }
    this.visibleIntent = intent
    await this.withHost(async () => {
      if (this.visibleIntent !== intent) return
      const entry = await this.get(chatId)
      await this.sequence(async () => {
        if (this.visibleIntent !== intent || this.sessions.get(chatId) !== entry) return
        if (this.visibleId !== null && this.visibleId !== chatId) {
          const previousId = this.visibleId
          const previous = this.sessions.get(previousId)
          if (previous !== undefined) this.touch(previousId, previous)
          await previous?.host.setVisible(false)
        }
        if (this.visibleIntent !== intent || this.sessions.get(chatId) !== entry) return
        this.visibleId = chatId
        await entry.host.setBounds(bounds, presentation)
        await entry.host.setVisible(true)
      })
    })
    await this.syncPreview()
  }

  /**
   * Parks whatever is on screen with its session intact. The way out of `show`, used
   * whenever the panel stops being the thing to look at: another chat, another
   * panel, a dialog over the stage, or a window that just closed.
   */
  async hide(): Promise<void> {
    this.visibleIntent = null
    await this.withHost(async () => {
      await this.sequence(async () => {
        const visible = this.visibleId === null ? undefined : this.sessions.get(this.visibleId)
        const parkedId = this.visibleId
        if (visible !== undefined && parkedId !== null) {
          this.capture(parkedId, visible.host)
          this.touch(parkedId, visible)
        }
        this.visibleId = null
        await visible?.host.setVisible(false)
      })
    })
    await this.syncPreview()
    // The page that left the screen is a background tab now.
    this.queueBudget()
  }

  async navigate(raw: string, chatId: string, runId?: string): Promise<{ url: string; title: string }> {
    return this.act(chatId, async (host) => this.passwords.redact(await host.navigate(raw)), { runId })
  }

  /**
   * The renderer names every settled or archived Session it knows, whole, whenever that
   * set changes. Their browsers go back on the one-minute clock; the rest leave it.
   */
  setSettledChats(chatIds: readonly string[]): void {
    const previous = this.settled
    this.settled = new Set(chatIds)
    for (const [chatId, entry] of this.sessions) {
      if (previous.has(chatId) !== this.settled.has(chatId)) this.touch(chatId, entry)
    }
  }

  /** An agent's turn reaches for this chat's browser; nothing takes its tabs until it ends. */
  beginAgentUse(chatId: string): void {
    this.agentUse.add(chatId)
    const entry = this.sessions.get(chatId)
    if (entry !== undefined) this.touch(chatId, entry)
  }

  /**
   * One turn stopped while another still holds these tabs. The broker runs one action
   * per session at a time, so the action in flight is the stopped turn's own.
   */
  async interruptAgentInput(chatId: string): Promise<void> {
    const entry = this.sessions.get(chatId)
    if (entry === undefined) return
    entry.inputGeneration += 1
    await entry.host.interruptInput()
  }

  /** Cleanup never opens a host and never queues behind the input it must interrupt. */
  async endAgentUse(chatId: string): Promise<void> {
    const preview = this.previewIntent?.chatId === chatId ? this.previewIntent : null
    this.agentUse.delete(chatId)
    const entry = this.sessions.get(chatId)
    if (entry !== undefined) {
      entry.inputGeneration += 1
      this.touch(chatId, entry)
      await entry.host.endAgentUse()
    }
    // A chat whose panel is shut keeps its parked tabs on the settled clock, so the turn's
    // Show still reveals the page the agent left rather than a reload of its address.
    if (preview !== null && !preview.manual) await this.stopPreview(preview.subscriptionId)
    // Its tabs count against the cap again.
    this.queueBudget()
  }

  async startPreview(chatId: string, subscriptionId: string, mode: 'agent' | 'manual' = 'agent'): Promise<void> {
    if (this.previewIntent?.subscriptionId === subscriptionId && this.previewIntent.chatId === chatId) return
    const previous = this.previewIntent
    const intent = { chatId, subscriptionId, ...(mode === 'manual' ? { manual: true as const } : {}) }
    this.previewIntent = intent
    if (previous !== null) this.onPreview({ ...previous, status: 'stopped' })
    // The first agent tool may not have created its tab yet. publish() attaches it.
    await this.syncPreview()
  }

  async stopPreview(subscriptionId?: string): Promise<void> {
    const intent = this.previewIntent
    if (intent === null || (subscriptionId !== undefined && intent.subscriptionId !== subscriptionId)) return
    const target = this.sessions.get(intent.chatId)?.host.previewTarget()
    if (target) {
      try {
        const frame = await this.capturePreview(target.contents)
        if (this.previewIntent === intent) this.onPreview({ ...intent, tabId: target.tabId, status: 'frame', ...frame })
      } catch { /* The last page may have closed with its chat. */ }
    }
    if (this.previewIntent !== intent) return
    this.previewIntent = null
    this.previewCapture = null
    this.onPreview({ ...intent, status: 'stopped' })
  }

  private async capturePreview(contents: Electron.WebContents): Promise<BrowserPreviewImage> {
    if (this.passwords.sealed(contents)) throw new Error(SEALED_PREVIEW)
    const image = await withBrowserPainting(contents, () => withTimeout(contents.capturePage(undefined, { stayHidden: true, stayAwake: true }), 1500))
    // The fill may have landed during the capture.
    if (this.passwords.sealed(contents)) throw new Error(SEALED_PREVIEW)
    const size = image.getSize()
    if (image.isEmpty()) throw new Error('The browser has no preview image.')
    const scale = Math.min(1, 960 / size.width, 960 / size.height)
    const thumbnail = scale < 1 ? image.resize({ width: Math.round(size.width * scale), height: Math.round(size.height * scale) }) : image
    return { screenshot: `data:image/jpeg;base64,${thumbnail.toJPEG(80).toString('base64')}`, ...size }
  }

  /** DOM guests are live; only initial/final thumbnails cross this bridge. */
  private syncPreview(): Promise<void> {
    const sync = async () => {
      const intent = this.previewIntent
      if (!intent) return
      const target = this.sessions.get(intent.chatId)?.host.previewTarget()
      if (!target || (this.previewCapture?.intent === intent && this.previewCapture.tabId === target.tabId)) return
      this.previewCapture = { intent, tabId: target.tabId }
      try {
        const frame = await this.capturePreview(target.contents)
        if (this.previewIntent === intent) this.onPreview({ ...intent, tabId: target.tabId, status: 'frame', ...frame })
      } catch {
        if (this.previewIntent === intent) this.onPreview({ ...intent, status: 'unavailable' })
      }
    }
    const work = this.previewWork.then(sync)
    this.previewWork = work.catch(() => {})
    return work
  }

  /** What a page shows an agent passes through `redact`, so a page echoing a filled password cannot hand it on. */
  async snapshot(chatId: string): Promise<BrowserSnapshot> {
    return this.act(chatId, async (host) => this.passwords.redact(await host.snapshot()))
  }

  async click(selector: string, chatId: string, runId?: string): Promise<{ url: string; title: string; selector: string }> {
    return this.act(chatId, async (host) => this.passwords.redact(await host.click(selector)), { runId })
  }

  async type(selector: string, text: string, chatId: string, runId?: string): Promise<{ selector: string }> {
    return this.act(chatId, (host) => host.type(selector, text), { runId })
  }

  async selectOption(selector: string, choice: BrowserSelectChoice, chatId: string, runId?: string): Promise<{ selector: string; value: string; label: string }> {
    return this.act(chatId, async (host) => this.passwords.redact(await host.selectOption(selector, choice)), { runId })
  }

  async press(key: string, chatId: string, runId?: string): Promise<{ key: string }> {
    return this.act(chatId, (host) => host.press(key), { runId })
  }

  async scroll(deltaX: number, deltaY: number, chatId: string, runId?: string): Promise<{ deltaX: number; deltaY: number }> {
    return this.act(chatId, (host) => host.scroll(deltaX, deltaY), { runId })
  }

  async wait(condition: BrowserWaitCondition, chatId: string, runId?: string): Promise<{ matched: true; elapsedMs: number }> {
    return this.act(chatId, (host) => host.wait(condition), { runId })
  }

  async screenshot(chatId: string): Promise<BrowserScreenshot> {
    return this.act(chatId, async (host) => this.passwords.redact(await host.screenshot()))
  }

  /** User-owned selection. No agent lock and no action timeout while they point. */
  async selectPageContext(chatId: string): Promise<PageContextAttachment | null> {
    return this.withHost(async () => {
      if (this.visibleId !== chatId) throw new Error('Open this chat browser before selecting page context.')
      const entry = await this.get(chatId)
      return entry.host.selectPageContext()
    })
  }

  /** Listing is free; selecting is an act on the shared surface like any other. */
  async tabs(chatId: string, select?: string): Promise<BrowserSessionState> {
    if (select === undefined) {
      return this.withHost(async () => this.stateOf(chatId, (await this.get(chatId)).host))
    }
    return this.act(chatId, async (host) => {
      await host.select(select)
      return this.stateOf(chatId, host)
    })
  }

  /** A user may open a blank tab; an agent supplies its destination in the same action. */
  async newTab(chatId: string, url?: string): Promise<BrowserSessionState> {
    if (url !== undefined) {
      return this.act(chatId, async (host) => {
        await host.newTab()
        await host.navigate(url)
        return this.stateOf(chatId, host)
      })
    }
    return this.changeTabs(chatId, (host) => host.newTab())
  }

  async closeTab(tabId: string, chatId: string): Promise<BrowserSessionState> {
    return this.changeTabs(chatId, (host) => host.closeTab(tabId))
  }

  async reopenClosedTab(chatId: string): Promise<BrowserSessionState> {
    return this.changeTabs(chatId, (host) => host.reopenClosedTab())
  }

  /** A user's change to a chat's strip, outside the agent queue, answered with the strip it left. */
  private changeTabs(chatId: string, change: (host: BrowserHost) => Promise<void>): Promise<BrowserSessionState> {
    return this.withHost(async () => {
      const host = (await this.get(chatId)).host
      await change(host)
      return this.stateOf(chatId, host)
    })
  }

  async findInPage(chatId: string, query: string, forward: boolean, next: boolean): Promise<BrowserFindResult> {
    return this.withHost(async () => (await this.get(chatId)).host.find(query, forward, next))
  }

  async stopFind(chatId: string): Promise<void> {
    return this.withHost(async () => { (await this.get(chatId)).host.stopFind() })
  }

  /** The user picked a saved login in the chrome; agents reach only `fillSavedLogin`, through their card. */
  async fillPassword(chatId: string, loginId: string): Promise<void> {
    return this.withHost(async () => { (await this.get(chatId)).host.fillPassword(loginId) })
  }

  /** An agent's fill request: the lookup before the user's card, the fill after their click on it. */
  async findSavedLogin(chatId: string, username?: string): Promise<BrowserLoginLookup> {
    return this.act(chatId, (host) => host.findSavedLogin(username))
  }

  async fillSavedLogin(chatId: string, target: BrowserLoginFillTarget): Promise<{ username: string }> {
    return this.act(chatId, (host) => host.fillSavedLogin(target))
  }

  /** A secret card: the page it binds before the user enters anything, the fill after their submit. */
  async findPasswordField(chatId: string): Promise<BrowserLoginLookup> {
    return this.act(chatId, (host) => host.findPasswordField())
  }

  async fillSecret(chatId: string, target: BrowserSecretFillTarget): Promise<{ saved: boolean }> {
    return this.act(chatId, (host) => host.fillSecret(target))
  }

  async answerPasswordOffer(chatId: string, tabId: string, choice: BrowserPasswordOfferChoice): Promise<void> {
    return this.withHost(async () => { (await this.get(chatId)).host.answerPasswordOffer(tabId, choice) })
  }

  async cancelSignIn(tabId: string, chatId: string): Promise<void> {
    return this.withHost(async () => { (await this.get(chatId)).host.cancelSignIn(tabId) })
  }

  async pinTab(tabId: string, chatId: string, pinned: boolean): Promise<BrowserSessionState> {
    return this.withHost(async () => {
      const host = (await this.get(chatId)).host
      host.pinTab(tabId, pinned)
      this.capture(chatId, host)
      return this.stateOf(chatId, host)
    })
  }

  async moveTab(tabId: string, chatId: string, index: number): Promise<BrowserSessionState> {
    return this.withHost(async () => {
      const host = (await this.get(chatId)).host
      host.moveTab(tabId, index)
      this.capture(chatId, host)
      return this.stateOf(chatId, host)
    })
  }

  async goBack(chatId: string): Promise<void> {
    await this.act(chatId, (host) => host.goBack())
  }

  async goForward(chatId: string): Promise<void> {
    await this.act(chatId, (host) => host.goForward())
  }

  async reload(chatId: string): Promise<void> {
    await this.act(chatId, (host) => host.reload())
  }

  /** Other tabs on the same host, in any chat, show the new switch too. */
  async setSiteAdblock(chatId: string, blocking: boolean): Promise<void> {
    await this.act(chatId, (host) => host.setSiteAdblock(blocking))
    this.republish()
  }

  async configure(chatId: string, settings: unknown): Promise<void> {
    await this.act(chatId, (host) => host.configure(settings))
  }

  async hardReload(chatId: string): Promise<void> {
    await this.act(chatId, (host) => host.hardReload())
  }

  async openDevTools(chatId: string): Promise<void> {
    await this.act(chatId, (host) => host.openDevTools())
  }

  async openPreviewWindow(chatId: string): Promise<void> {
    await this.act(chatId, (host) => host.openPreviewWindow())
  }

  async clearCookies(): Promise<void> {
    await this.withClear(() => this.browserSession.clearStorageData({ storages: ['cookies'] }))
  }

  async clearCache(): Promise<void> {
    await this.withClear(() => this.browserSession.clearCache())
  }

  async stopLoading(chatId: string): Promise<void> {
    await this.withHost(async () => {
      await (await this.get(chatId)).host.stopLoading()
    })
  }

  async close(chatId: string): Promise<void> {
    await this.withHost(async () => {
      if (this.visibleIntent?.chatId === chatId) this.visibleIntent = null
      await this.closeSession(chatId, true)
    })
  }

  /**
   * Drops the live host. `forget` is chat delete and Clear, so the remembered DM
   * list goes with it. Idle teardown and quit keep the list so the next open can
   * restore.
   */
  private async closeSession(chatId: string, forget: boolean): Promise<void> {
    if (this.previewIntent?.chatId === chatId) await this.stopPreview(this.previewIntent.subscriptionId)
    const entry = this.sessions.get(chatId)
    if (entry !== undefined) {
      if (!forget) this.capture(chatId, entry.host)
      this.sessions.delete(chatId)
      clearTimeout(entry.timer)
      if (this.visibleId === chatId) this.visibleId = null
      await this.syncPreview()
      await entry.host.close()
      this.onState({ chatId, tabs: [], activeTabId: null })
    }
    if (forget) this.forget(chatId)
  }

  async closeAll(): Promise<void> {
    clearInterval(this.sweep)
    if (this.previewIntent !== null) await this.stopPreview(this.previewIntent.subscriptionId)
    await this.withClear(async () => {
      this.visibleIntent = null
      await Promise.all([...this.sessions.keys()].map((id) => this.closeSession(id, false)))
      this.webviews.close()
    })
  }

  /**
   * The only way out of remembered login state. Live tabs close first so no renderer
   * can repopulate cookies or storage while Chromium clears the shared profile.
   * Holds the writer lock so a second chat cannot open a host for the length of
   * the close-and-clear, and waits for every in-flight action to leave first.
   */
  async clearData(): Promise<void> {
    if (this.previewIntent !== null) await this.stopPreview(this.previewIntent.subscriptionId)
    await this.withClear(async () => {
      this.visibleIntent = null
      await Promise.all([...this.sessions.keys()].map((id) => this.closeSession(id, true)))
      this.forgetAll()
      await this.browserSession.clearData()
      this.browserHistory.clearAll()
    })
  }

  history(query?: string) {
    return this.browserHistory.search(query)
  }

  addressMatches(query: string) {
    return this.browserHistory.addressMatches(query)
  }

  private async get(chatId: string): Promise<SessionEntry> {
    if (this.clearWaiters > 0 && this.inflight === 0) {
      throw new Error('Cannot open a browser host while clearing the profile.')
    }
    const existing = this.sessions.get(chatId)
    if (existing !== undefined) {
      this.touch(chatId, existing)
      if (existing.restoring !== undefined) await existing.restoring
      return existing
    }
    const entry: SessionEntry = {
      host: new BrowserHost(
        this.window,
        this.browserSession,
        () => this.publish(chatId),
        this.webviews,
        (url, title) => this.recordVisit(url, title),
        (url, title) => this.updateVisitTitle(url, title),
        (url) => {
          void this.act(chatId, async (host) => {
            if (host !== entry.host) return
            await host.openInBackground(url)
          }, { expectedHost: entry.host }).catch((error: unknown) => {
            if (this.sessions.get(chatId)?.host !== entry.host) return
            console.warn('[manor] browser popup navigation failed', error instanceof Error ? error.message : String(error))
          })
        },
        this.marks,
        this.passwords,
        this.adblock,
      ),
      touchedAt: Date.now(),
      inputGeneration: 0,
    }
    this.sessions.set(chatId, entry)
    this.touch(chatId, entry)
    const snapshot = this.persisted.get(chatId)
    if (snapshot !== undefined) {
      const restoring = entry.host.restoreTabs(snapshot.urls, snapshot.activeIndex, snapshot.pinnedCount).finally(() => {
        if (this.sessions.get(chatId) === entry) delete entry.restoring
      })
      entry.restoring = restoring
      await restoring
    }
    return entry
  }

  /** One broker-serialized action, with a deadline that also covers restoring its host. */
  private async act<T>(
    chatId: string,
    action: (host: BrowserHost) => Promise<T>,
    { expectedHost, runId }: { expectedHost?: BrowserHost; runId?: string | undefined } = {},
  ): Promise<T> {
    const previous = this.actionTails.get(chatId)
    const execute = () => {
      if (expectedHost !== undefined && this.sessions.get(chatId)?.host !== expectedHost) {
        return Promise.reject(new Error('The browser page that opened this popup has closed.'))
      }
      return this.withHost(async () => {
      let expired = false
      const run = async () => {
        const getting = this.get(chatId)
        const generation = this.sessions.get(chatId)?.inputGeneration
        const entry = await getting
        if (entry.inputGeneration !== generation) throw new Error(BROWSER_AGENT_STOPPED_MESSAGE)
        if (expired || this.sessions.get(chatId) !== entry) throw new BrowserActionTimeoutError()
        if (runId !== undefined) continueRun(entry, runId)
        // Restoration and selection cleanup share the action's deadline.
        await entry.host.cancelPageContextSelection()
        if (entry.inputGeneration !== generation) throw new Error(BROWSER_AGENT_STOPPED_MESSAGE)
        if (expired || this.sessions.get(chatId) !== entry) throw new BrowserActionTimeoutError()
        const result = await action(entry.host)
        // A run that began without a tab pins the one its first step opened.
        if (runId !== undefined && entry.activeRun?.id === runId && entry.activeRun.tabId === null) {
          entry.activeRun = pinRun(runId, entry.host)
        }
        return result
      }
      try {
        return await withTimeout(run(), this.actionTimeoutMs)
      } catch (error: unknown) {
        // Promise.race cannot cancel CDP. Destroying the timed-out host is the only
        // honest way to guarantee its late action cannot overlap the next broker call.
        if (error instanceof BrowserActionTimeoutError) {
          expired = true
          // The panel's next show restores the strip. Loading it here would add a
          // second navigation budget after the action has already timed out.
          await this.closeSession(chatId, false)
        }
        throw error
      } finally {
        this.publish(chatId)
      }
      })
    }
    const running = previous === undefined ? execute() : previous.then(execute)
    const settled = running.then(() => undefined, () => undefined)
    this.actionTails.set(chatId, settled)
    try {
      return await running
    } finally {
      if (this.actionTails.get(chatId) === settled) this.actionTails.delete(chatId)
    }
  }

  private stateOf(chatId: string, host: BrowserHost): BrowserSessionState {
    return this.passwords.redact({ chatId, ...host.state() })
  }

  /** Every open strip again, after something they all read from changed, such as saved passwords. */
  republish(): void {
    for (const chatId of this.sessions.keys()) this.publish(chatId)
  }

  private publish(chatId: string): void {
    const entry = this.sessions.get(chatId)
    if (entry === undefined) return
    this.onState(this.stateOf(chatId, entry.host))
    if (this.previewIntent?.chatId === chatId || this.visibleId === chatId) void this.syncPreview()
    // Any change may have given a tab a page; the cap is checked once the burst is over.
    this.queueBudget()
  }

  private queueBudget(): void {
    if (this.budgetQueued) return
    this.budgetQueued = true
    const timer = setTimeout(() => {
      this.budgetQueued = false
      void this.trimTabs('cap')
    }, 0)
    timer.unref?.()
  }

  /** The cap again, for a tab that was loading at the last check, then the kernel's pressure reading. */
  private async sweepTabs(): Promise<void> {
    await this.trimTabs('cap')
    let pressure: MemoryPressure | undefined
    try { pressure = await this.lifecycle.pressure() } catch { return }
    if (pressure === 'critical') await this.trimTabs('pressure')
  }

  /**
   * Over the cap, discards least recently seen background tabs until it holds. Under
   * pressure, discards one. Everything a running turn holds stays, and so does the page
   * on screen, on its way there or previewed; the host keeps pinned, audible and loading tabs.
   */
  private trimTabs(reason: 'cap' | 'pressure'): Promise<void> {
    const trim = async () => {
      if (this.sessions.size === 0 || this.clearWaiters > 0) return
      const memory = reason === 'pressure' ? this.lifecycle.processMemory() : undefined
      const failed = new Set<string>()
      const background = () => this.liveTabs().filter((tab) => !tab.onScreen)
      const underCap = (tabs = background()) => tabs.length <= this.lifecycle.liveTabCap
      for (;;) {
        // A waiting profile clear goes first; the next change or sweep picks this up again.
        if (this.clearWaiters > 0) return
        const tabs = background()
        if (reason === 'cap' && underCap(tabs)) return
        const choice = pickDiscard(tabs.filter((tab) => !failed.has(tab.tabId)), reason, memory)
        if (choice === undefined) return
        const host = this.sessions.get(choice.chatId)?.host
        // Rechecked after the scroll read: a clear may wait, the tab may have come into use or the strip shrunk.
        const done = host !== undefined && await host.discardTab(choice.tabId,
          () => this.clearWaiters > 0 || this.keepsTab(choice.chatId, choice.tabId) || (reason === 'cap' && underCap()))
        if (done && reason === 'pressure') return
        if (!done) failed.add(choice.tabId)
      }
    }
    const work = this.budget.then(() => this.withHost(trim))
    this.budget = work.catch((error: unknown) => {
      console.warn('[manor] browser tab budget failed', error instanceof Error ? error.message : String(error))
    })
    return this.budget
  }

  private liveTabs(): LiveTab[] {
    return [...this.sessions].flatMap(([chatId, entry]) => entry.host.liveTabs(chatId)
      .map((tab) => this.keepsTab(chatId, tab.tabId) ? { ...tab, kept: true } : tab))
  }

  /** Whatever a running turn holds, and the active page of a chat on screen, on its way there or previewed. */
  private keepsTab(chatId: string, tabId: string): boolean {
    if (this.agentUse.has(chatId)) return true
    const shown = this.visibleId === chatId || this.visibleIntent?.chatId === chatId || this.previewIntent?.chatId === chatId
    return shown && this.sessions.get(chatId)?.host.activeTabId() === tabId
  }

  /** An address carrying a filled password is never stored; it comes back blank, like a one-time callback. */
  private storableUrl(url: string): string {
    return this.passwords.redact(url) === url ? persistableUrl(url) : 'about:blank'
  }

  private recordVisit(url: string, title: string): void {
    if (this.passwords.redact(url) !== url) return
    warnOnFailure('[manor] browser history write failed', () => this.browserHistory.record(url, this.passwords.redact(title)))
  }

  private updateVisitTitle(url: string, title: string): void {
    if (this.passwords.redact(url) !== url) return
    warnOnFailure('[manor] browser history title update failed', () => this.browserHistory.updateTitle(url, this.passwords.redact(title)))
  }

  /** Only a settled Session's browser closes on a clock, and never while a turn holds it. */
  private touch(chatId: string, entry: SessionEntry): void {
    entry.touchedAt = Date.now()
    clearTimeout(entry.timer)
    if (!this.settled.has(chatId) || this.agentUse.has(chatId)) return
    const delay = this.lifecycle.settledMs
    entry.timer = setTimeout(() => {
      const current = this.sessions.get(chatId)
      if (current !== entry || Date.now() - entry.touchedAt < delay) return
      // A session someone is looking at or listening to is not idle, whatever the
      // clock says. Losing the open page out from under a reader is the one sweep
      // nobody would forgive.
      if (this.inUse(chatId, entry)) {
        this.touch(chatId, entry)
        return
      }
      void this.sleep(chatId, entry)
    }, delay)
    entry.timer.unref?.()
  }

  /** On screen, on its way there (a `show` still in flight), previewed or audible. */
  private inUse(chatId: string, entry: SessionEntry): boolean {
    return this.visibleId === chatId || this.visibleIntent?.chatId === chatId || this.previewIntent?.chatId === chatId ||
      entry.host.hasPreviewWindow() || entry.host.audible()
  }

  private readonly marks = {
    record: (url: string, favicon: string) =>
      warnOnFailure('[manor] browser favicon write failed', () => this.browserHistory.recordFavicon(url, favicon)),
    lookup: (url: string) => {
      try { return this.browserHistory.favicon(url) }
      catch { return undefined }
    },
  }

  private async sequence(step: () => Promise<void>): Promise<void> {
    const task = this.visibility.then(step)
    this.visibility = task.catch(() => undefined)
    await task
  }

  /**
   * One live host operation. Several chats may run at once; a profile clear waits
   * until they all leave, and a new one waits until that clear has finished.
   * Page-context selection stays a reader on purpose: an arriving `act` must still
   * be able to cancel it, which a single exclusive lock would block forever.
   */
  private async withHost<T>(work: () => Promise<T>): Promise<T> {
    // No await on the free path. Yielding here lets a clear sneak in before
    // `inflight` rises, which is the race this lock exists to close.
    while (this.clearWaiters > 0) await this.clearLock
    if (this.inflight === 0) {
      this.idle = new Promise<void>((resolve) => {
        this.resolveIdle = resolve
      })
    }
    this.inflight += 1
    try {
      return await work()
    } finally {
      this.inflight -= 1
      if (this.inflight === 0) this.resolveIdle()
    }
  }

  /** Exclusive owner of the profile. No live renderer exists across this call. */
  private async withClear<T>(work: () => Promise<T>): Promise<T> {
    this.clearWaiters += 1
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const previous = this.clearLock
    this.clearLock = previous.then(() => held)
    await previous
    try {
      if (this.inflight > 0) await this.idle
      return await work()
    } finally {
      this.clearWaiters -= 1
      release()
    }
  }

  /**
   * Closes a settled Session's browser unless, while this waited for the host, it was
   * replaced, unsettled, taken by a turn or came back into use.
   */
  private async sleep(chatId: string, expected: SessionEntry): Promise<void> {
    await this.withHost(async () => {
      const entry = this.sessions.get(chatId)
      if (entry !== expected || !this.settled.has(chatId) || this.agentUse.has(chatId) || this.inUse(chatId, entry)) return
      await this.closeSession(chatId, false)
    })
  }

  private capture(chatId: string, host: BrowserHost): void {
    const state = host.state()
    const urls = state.tabs.map((tab) => this.storableUrl(tab.url))
    if (urls.length === 0) {
      this.forget(chatId)
      return
    }
    const found = state.tabs.findIndex((tab) => tab.id === state.activeTabId)
    const pinnedCount = state.tabs.filter((tab) => tab.pinned === true).length
    this.persisted.set(chatId, { urls, activeIndex: found === -1 ? 0 : found,
      ...(pinnedCount > 0 ? { pinnedCount } : {}) })
    this.flush()
  }

  private forget(chatId: string): void {
    if (this.persisted.delete(chatId)) this.flush()
  }

  private forgetAll(): void {
    if (this.persisted.size === 0) return
    this.persisted.clear()
    this.flush()
  }

  private flush(): void {
    warnOnFailure('[manor] could not persist DM browser tabs', () => this.tabMemory.save(this.persisted))
  }
}
