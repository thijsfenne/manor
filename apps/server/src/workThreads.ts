import {
  MAX_WORK_THREAD_ITEMS, PROVIDER_NAME, SINGLE_CHAT_VOICE, WORK_THREAD_CAP, WORK_THREAD_EXTRA_CAP, WORK_THREAD_MIN_LEFT,
  isDoneWorkThreadPhase, isOpenWorkThread, modelLabel, workSingleDefault, workThreadItemPhase,
  type BotConfig, type Chat, type Project, type ProviderUsage, type ServerMessage, type SingleRuntime, type ThreadEvent,
  type UsageWindow, type WorkAttachment, type WorkHandoff, type WorkThread, type WorkThreadItem, type WorkThreadItemPhase,
  type WorkThreadPlan, type WorkThreadPlanItem,
} from '@manor/contracts'
import { remainingPercent, resetSinceRead } from '@manor/client-runtime/usage'
import { resolveHandoffAttachments } from './handoffAttachments.js'
import { liveProjectThread, type ThreadWakeMessage } from './projectThreads.js'
import { singleRuntime } from './singleChat.js'
import type { Store } from './store.js'
import { reachedBase } from './workCompletion.js'
import { checkedRuntime, type DropToolInput, type PlanToolInput, type WorkToolContext, type WorkToolInput } from './workTool.js'

/**
 * Work threads (2026-12-26): a temporary thread for one theme of a project. The user
 * approves its goal; after that it starts its own Sessions. This module owns that start and
 * every guard on it: the approved goal, the cap, the limit stop per provider, dependencies,
 * Stop, one start per Session and the brake on Sessions the thread adds by itself. The
 * prompt explains these rules, nothing here relies on it.
 */

/** A limit reading older than this is not used to start work: two background refreshes are 30 minutes. */
const READING_FRESH_MS = 20 * 60_000
/** How long an asked-for reading may take before the Session is said to wait for it. */
const READING_WAIT_MS = 45_000
/** A provider that does not answer is asked again this often. */
const READING_RETRY_MS = 5 * 60_000
/** Resets, readings and merges made outside Manor announce nothing. */
const TICK_MS = 60_000

/** One Session the module asks to have started, inside the approved goal. */
export interface ThreadSessionStart {
  sourceChatId: string
  /** Together with `assignmentKey` the identity of this start: the same pair never makes a second Session. */
  sourceTurnId: string
  assignmentKey: string
  title: string
  summary: string
  task: string
  runtime: SingleRuntime
  project: Project
  attachments?: WorkAttachment[]
  fromSession?: { chatId: string; title: string }
}

export interface WorkThreadsOptions {
  store: Store
  bots: () => readonly BotConfig[]
  offModels: () => readonly string[]
  /** The last reading per provider, and a way to ask for a new one. Absent reads as "cannot be read". */
  usage?: { read: () => readonly ProviderUsage[]; refresh: (provider: ProviderUsage['provider']) => void }
  isActiveTurn: (chatId: string, botId: string, turnId: string) => boolean
  startSession: (start: ThreadSessionStart) => Promise<string>
  /** Ends what runs in a chat and holds what is queued. */
  stopChat: (chatId: string) => void
  /** Nothing runs, waits or is held by a Stop there: no turn, kickoff, wake or background work. */
  isIdle: (chatId: string) => boolean
  /** Carries on with a Session Stop ended, unless the user already did. */
  continueSession: (chatId: string, threadId: string) => Promise<void>
  /** Sends a started Session its brief when no turn there ever had it. */
  startKickoff: (chatId: string) => Promise<boolean>
  wake: (chatId: string, compose: () => Promise<ThreadWakeMessage | undefined>) => void
  emit: (message: ServerMessage) => void
  broadcastDirectory: () => Promise<void>
  now?: () => number
}

type ThreadNote = NonNullable<Extract<ThreadEvent, { type: 'system_note' }>['workThread']>

/** One Session of a thread with its live records. */
export interface WorkThreadSession {
  item: WorkThreadItem
  handoff?: WorkHandoff
  chat?: Chat
  phase: WorkThreadItemPhase
}

export async function workThreadSessions(store: Store, thread: WorkThread): Promise<WorkThreadSession[]> {
  const handoffs = new Map((await store.workHandoffsFrom(thread.chatId)).map((handoff) => [handoff.id, handoff]))
  return Promise.all(thread.items.map(async (item) => {
    const handoff = item.handoffId === undefined ? undefined : handoffs.get(item.handoffId)
    const chat = handoff?.workChatId == null ? undefined : await store.getChat(handoff.workChatId)
    return { item, ...(handoff === undefined ? {} : { handoff }), ...(chat === undefined ? {} : { chat }), phase: workThreadItemPhase(item, handoff, chat) }
  }))
}

const plain = (text: string): string => text.replace(/[“”"'‘’`*_]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

/** Whether `quote` is really part of the approved goal, and enough of it to mean something. */
export function servesGoal(goal: string, quote: string | undefined): boolean {
  const wanted = plain(quote ?? '')
  const text = plain(goal)
  return wanted.length > 0 && text.includes(wanted) && (wanted === text || wanted.split(' ').length >= 3)
}

/** Two paths of which one is, or lies in, the other. */
function pathsOverlap(a: string, b: string): boolean {
  const clean = (value: string) => value.trim().replace(/^\.\//, '').replace(/\/?\*+$/, '').replace(/\/+$/, '')
  const [x, y] = [clean(a), clean(b)]
  if (x === '' || y === '') return true
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)
}

type Ordered = Pick<WorkThreadPlanItem, 'key' | 'title' | 'after' | 'files'>

/** Whether `from` waits for `to`, directly or through others. */
function waitsFor(items: ReadonlyMap<string, Ordered>, from: string, to: string, seen = new Set<string>()): boolean {
  if (seen.has(from)) return false
  seen.add(from)
  return (items.get(from)?.after ?? []).some((key) => key === to || waitsFor(items, key, to, seen))
}

/**
 * Puts Sessions that change the same files one after another: the later of an overlapping
 * pair waits for the earlier, unless one already waits for the other. Refuses a name nobody
 * has and a circle, which could never start.
 */
export function orderSessions<T extends Ordered>(earlier: readonly Ordered[], added: readonly T[]): T[] {
  const all = new Map<string, Ordered>([...earlier, ...added].map((item) => [item.key, item]))
  for (const item of added) {
    const unknown = item.after.find((key) => !all.has(key))
    if (unknown !== undefined) throw new Error(`“${item.title}” waits for ${JSON.stringify(unknown)}, which is not a Session of this thread. Known keys: ${[...all.keys()].join(', ')}.`)
    if (waitsFor(all, item.key, item.key)) throw new Error(`“${item.title}” would wait for itself through its after list. Break the circle.`)
  }
  const before: Ordered[] = [...earlier]
  return added.map((item) => {
    const clashes = before.filter((other) =>
      (item.files ?? []).some((file) => (other.files ?? []).some((path) => pathsOverlap(file, path))) &&
      !waitsFor(all, item.key, other.key) && !waitsFor(all, other.key, item.key))
    let ordered = item
    for (const clash of clashes) {
      if (waitsFor(all, ordered.key, clash.key)) continue
      ordered = { ...ordered, after: [...ordered.after, clash.key] }
      all.set(ordered.key, ordered)
    }
    before.push(ordered)
    return ordered
  })
}

/**
 * The limits a runtime spends from. A provider gives some models a weekly window of their
 * own, told apart only by the model's name in its label; one that names another model
 * family is not this Session's.
 */
function relevantWindows(runtime: SingleRuntime, windows: readonly UsageWindow[]): UsageWindow[] {
  const families = ['opus', 'sonnet', 'haiku', 'fable']
  if (runtime.driver !== 'claude') return [...windows]
  return windows.filter((window) => {
    const named = families.filter((family) => window.label.toLowerCase().includes(family))
    return named.length === 0 || named.some((family) => runtime.model.includes(family))
  })
}

export type HeadroomVerdict = { kind: 'free' } | { kind: 'limit'; left: number; label: string; resetsAt?: number } | { kind: 'unread' }

/** Whether a new Session may start on this runtime. A missing, old or pre-reset reading says nothing. */
export function headroom(runtime: SingleRuntime, readings: readonly ProviderUsage[], now: number): HeadroomVerdict {
  const usage = readings.find((reading) => reading.provider === runtime.driver)
  if (usage === undefined || usage.status !== 'ok' || now - usage.fetchedAt > READING_FRESH_MS) return { kind: 'unread' }
  const windows = relevantWindows(runtime, usage.windows)
  if (windows.length === 0 || windows.some((window) => resetSinceRead(window, usage.fetchedAt, now))) return { kind: 'unread' }
  const fullest = windows.reduce((held, window) => window.usedPercent > held.usedPercent ? window : held)
  const left = remainingPercent(fullest)
  return left > WORK_THREAD_MIN_LEFT ? { kind: 'free' }
    : { kind: 'limit', left, label: fullest.label, ...(fullest.resetsAt === undefined ? {} : { resetsAt: fullest.resetsAt }) }
}

export const runtimeText = (runtime: SingleRuntime): string => `${modelLabel(runtime.driver, runtime.model)}, ${runtime.effort[0]!.toUpperCase()}${runtime.effort.slice(1)}`

/** Names, joined the way a sentence reads. */
const list = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`
const quoted = (title: string): string => `“${title}”`

/** Names one attempt at a start; asked again after a restart it finds the same handoff. */
const startTurn = (thread: WorkThread, item: WorkThreadItem): string => `work-thread:${thread.id}:${item.attempt}`

export class WorkThreads {
  private readonly now: () => number
  /** Every change to a thread's list runs one at a time, so a tick never sees half a decision. */
  private tail: Promise<void> = Promise.resolve()
  private tickQueued = false
  private timer: ReturnType<typeof setInterval> | undefined
  /** When each provider was last asked for a reading a start needed. */
  private readonly asked = new Map<ProviderUsage['provider'], number>()
  /** Threads with a wake waiting in their chat's queue; it reads the news when it runs. */
  private readonly waking = new Set<string>()

  constructor(private readonly options: WorkThreadsOptions) {
    this.now = options.now ?? Date.now
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.tail.then(run)
    this.tail = next.then(() => undefined, () => undefined)
    return next
  }

  /** After boot: finishes interrupted starts and looks again as time passes. */
  start(): void {
    this.timer ??= setInterval(() => void this.tick(), TICK_MS)
    this.timer.unref?.()
    void this.tick()
    void this.exclusive(() => this.sendLostKickoffs())
  }

  /** A Session is accepted before its first turn starts; a restart in between left it silent. */
  private async sendLostKickoffs(): Promise<void> {
    const { store } = this.options
    for (const thread of await store.listWorkThreads()) {
      if (thread.state !== 'active' || thread.stoppedAt !== undefined) continue
      for (const { phase, chat } of await workThreadSessions(store, thread)) {
        if (phase === 'running' && chat !== undefined && this.options.isIdle(chat.id)) await this.options.startKickoff(chat.id)
      }
    }
  }

  stop(): void {
    clearInterval(this.timer)
    this.timer = undefined
  }

  /**
   * Looks at every running thread and starts what may start. Cheap when no thread runs,
   * and coalesced, so any change in the house may simply call it.
   */
  tick(): Promise<void> {
    if (this.tickQueued) return this.tail
    this.tickQueued = true
    return this.exclusive(async () => {
      this.tickQueued = false
      const active = (await this.options.store.listWorkThreads()).filter((thread) => thread.state === 'active')
      for (const thread of active) {
        await this.advance(thread.id).catch((error: unknown) => console.warn(`[manor] work thread ${quoted(thread.title)} could not go on`, error))
      }
    })
  }

  private async append(chatId: string, text: string, workThread: ThreadNote, kind: 'info' | 'error' = 'info'): Promise<void> {
    const event = await this.options.store.appendEvent(chatId, { type: 'system_note', kind, text, workThread })
    this.options.emit({ type: 'event', chatId, event })
  }

  private line(thread: WorkThread, text: string, kind: 'info' | 'error' = 'info'): Promise<void> {
    return this.append(thread.chatId, text, { id: thread.id, as: 'line' }, kind)
  }

  private async patchItem(threadId: string, key: string, change: (item: WorkThreadItem) => WorkThreadItem): Promise<WorkThread | undefined> {
    return this.options.store.updateWorkThread(threadId, (thread) => ({
      ...thread, items: thread.items.map((item) => item.key === key ? change(item) : item),
    }))
  }

  // Starting

  private async advance(threadId: string): Promise<void> {
    const { store } = this.options
    let thread = await store.getWorkThread(threadId)
    if (thread === undefined || thread.state !== 'active') return
    const project = await store.getProject(thread.projectId)
    // A hidden project starts nothing; its thread carries on once it is back.
    if (project === undefined || await liveProjectThread(store, project) === undefined) return
    if ((await store.getChat(thread.chatId))?.archivedAt !== null) return
    let changed = false
    for (const key of thread.items.map((item) => item.key)) {
      // Read fresh for each: a Stop lands between two starts.
      thread = await store.getWorkThread(threadId)
      if (thread === undefined || thread.state !== 'active' || thread.stoppedAt !== undefined) break
      const sessions = await workThreadSessions(store, thread)
      const session = sessions.find(({ item }) => item.key === key)
      if (session === undefined || (session.phase !== 'planned' && session.phase !== 'starting')) continue
      // `starting` was decided before a restart. Accepted, it only has to be finished; if not, it is decided again.
      const accepted = session.phase === 'starting' && await this.wasAccepted(thread, session.item)
      if (!accepted) {
        if (session.phase === 'starting') await this.patchItem(thread.id, key, (held) => ({ ...held, state: 'planned' }))
        // A new version of the card may give it another model, brief or place, or leave it out.
        if (thread.proposal !== undefined) continue
        const running = sessions.filter(({ phase, item }) => item.key !== key && (phase === 'running' || phase === 'starting')).length
        if (running >= WORK_THREAD_CAP) continue
        if (!await this.dependenciesMet(session.item, sessions)) continue
        const verdict = await this.mayStart(thread, session.item)
        if (verdict !== 'start') { changed ||= verdict === 'held'; continue }
      }
      await this.startItem(thread, project, session.item)
      changed = true
    }
    thread = await store.getWorkThread(threadId)
    if (thread !== undefined) await this.wakeForNews(thread)
    if (changed) await this.options.broadcastDirectory().catch(() => undefined)
  }

  private async wasAccepted(thread: WorkThread, item: WorkThreadItem): Promise<boolean> {
    return (await this.options.store.workHandoffsFrom(thread.chatId)).some((handoff) =>
      handoff.sourceTurnId === startTurn(thread, item) && handoff.assignmentKey === item.key && handoff.acceptedAt !== null)
  }

  private async dependenciesMet(item: WorkThreadItem, sessions: readonly WorkThreadSession[]): Promise<boolean> {
    for (const key of item.after) {
      const other = sessions.find((session) => session.item.key === key)
      if (other === undefined || other.phase === 'dropped' || other.phase === 'closed') continue
      if (other.phase !== 'confirmed' || !await reachedBase(other.handoff?.goalCompletion)) return false
    }
    return true
  }

  /**
   * The limit stop. Says so in the thread once, when a Session that could start has to wait:
   * `held` is that moment, `waits` every look after it.
   */
  private async mayStart(thread: WorkThread, item: WorkThreadItem): Promise<'start' | 'held' | 'waits'> {
    const now = this.now()
    const provider = item.runtime.driver
    const verdict = headroom(item.runtime, this.options.usage?.read() ?? [], now)
    if (verdict.kind === 'free') return 'start'
    if (verdict.kind === 'unread') {
      const asked = this.asked.get(provider)
      if (asked === undefined || now - asked > READING_RETRY_MS) {
        this.asked.set(provider, now)
        this.options.usage?.refresh(provider)
        if (this.options.usage !== undefined) return 'waits'
      } else if (now - asked < READING_WAIT_MS) return 'waits'
    }
    const reason = verdict.kind
    if (item.held?.reason === reason) return 'waits'
    const resetsAt = verdict.kind === 'limit' ? verdict.resetsAt : undefined
    await this.patchItem(thread.id, item.key, (held) => ({ ...held, held: { reason, at: now, ...(resetsAt === undefined ? {} : { resetsAt }) } }))
    await this.line(thread, verdict.kind === 'limit'
      ? `${quoted(item.title)} waits: ${PROVIDER_NAME[provider]} has ${verdict.left}% of its ${verdict.label.replace(/ limit$/i, '').toLowerCase()} limit left. It starts by itself once there is more than ${WORK_THREAD_MIN_LEFT}%.`
      : `${quoted(item.title)} waits: Manor cannot read how much of the ${PROVIDER_NAME[provider]} limit is left. It starts by itself once it can.`)
    return 'held'
  }

  private async startItem(thread: WorkThread, project: Project, item: WorkThreadItem): Promise<void> {
    await this.patchItem(thread.id, item.key, ({ held: _held, ...rest }) => ({ ...rest, state: 'starting' }))
    try {
      const handoffId = await this.options.startSession({
        sourceChatId: thread.chatId, sourceTurnId: startTurn(thread, item), assignmentKey: item.key,
        title: item.title, summary: item.summary, task: item.task ?? item.summary, runtime: singleRuntime(item.runtime), project,
        ...(item.attachments === undefined ? {} : { attachments: item.attachments }),
        ...(item.fromSession === undefined ? {} : { fromSession: item.fromSession }),
      })
      await this.patchItem(thread.id, item.key, (held) => ({ ...held, state: 'started', handoffId }))
    } catch (error) {
      // Once, and never again by itself: the user or a new version of the goal decides.
      const message = error instanceof Error ? error.message : String(error)
      await this.patchItem(thread.id, item.key, (held) => ({ ...held, state: 'failed', error: message.slice(0, 500) }))
      await this.line(thread, `${quoted(item.title)} could not start: ${message}`, 'error')
    }
  }

  // Telling the thread

  /** What the thread has not heard yet about a Session, as a key that changes with the news. */
  private newsOf({ item, phase, handoff }: WorkThreadSession): string | undefined {
    if (phase === 'ready') return `ready:${handoff!.version}`
    if (phase === 'failed') return `failed:${item.attempt}`
    if (phase === 'closed') return 'closed'
    return undefined
  }

  /** One wake per round of news, whatever ends together. Its text is composed when the turn starts. */
  private async wakeForNews(thread: WorkThread): Promise<void> {
    if (thread.state !== 'active' || thread.stoppedAt !== undefined || this.waking.has(thread.id)) return
    const sessions = await workThreadSessions(this.options.store, thread)
    if (!this.finished(thread, sessions) && !sessions.some((session) => {
      const news = this.newsOf(session)
      return news !== undefined && news !== session.item.told
    })) return
    this.waking.add(thread.id)
    this.options.wake(thread.chatId, async () => {
      this.waking.delete(thread.id)
      return this.composeNews(thread.id)
    })
  }

  private finished(thread: WorkThread, sessions: readonly WorkThreadSession[]): boolean {
    return thread.finishedAt === undefined && sessions.length > 0 && sessions.every(({ phase }) => isDoneWorkThreadPhase(phase))
  }

  private async composeNews(threadId: string): Promise<ThreadWakeMessage | undefined> {
    const { store } = this.options
    const thread = await store.getWorkThread(threadId)
    if (thread === undefined || thread.state !== 'active' || thread.stoppedAt !== undefined) return undefined
    const sessions = await workThreadSessions(store, thread)
    const fresh = sessions.flatMap((session) => {
      const news = this.newsOf(session)
      return news === undefined || news === session.item.told ? [] : [{ session, news }]
    })
    const finished = this.finished(thread, sessions)
    if (fresh.length === 0 && !finished) return undefined
    await store.updateWorkThread(threadId, (held) => ({
      ...held,
      ...(finished ? { finishedAt: this.now() } : {}),
      items: held.items.map((item) => {
        const told = fresh.find(({ session }) => session.item.key === item.key)?.news
        return told === undefined ? item : { ...item, told }
      }),
    }))
    const lines = fresh.map(({ session }) => newsLine(session))
    const instruction = [
      '[Manor] News from the Sessions of this work thread. The user did not write this.',
      ...lines,
      finished
        ? 'Every Session is now confirmed or dropped. Close with two or three sentences: what the goal has reached and what, if anything, is still open. The user can settle this thread or ask for more. Do not add a Session in this turn.'
        : 'Each result shows on its own card, where the user confirms it, so do not repeat it. Compare the news with the approved goal. Add a Session with start_work only when the goal needs it, drop a planned one that no longer helps, and otherwise say in one or two sentences what this means for the goal. When more Sessions no longer bring the goal closer, add none and ask the user.',
    ].join('\n')
    return { instruction, delivered: [] }
  }

  // The goal card

  /** The thread this chat speaks for, while it is in use. */
  async room(chatId: string): Promise<WorkThread | undefined> {
    const thread = await this.options.store.workThreadForChat(chatId)
    return thread !== undefined && isOpenWorkThread(thread) ? thread : undefined
  }

  private assertTurn(context: WorkToolContext): void {
    if (!this.options.isActiveTurn(context.chatId, context.botId, context.turnId)) {
      throw new Error('This session capability belongs to a turn that is no longer active.')
    }
  }

  private runtimeOf(input: { provider?: string | undefined; model?: string | undefined; effort?: string | undefined }): SingleRuntime {
    const { provider, model, effort } = input
    if (provider === undefined && model === undefined && effort === undefined) return workSingleDefault(this.options.bots(), this.options.offModels())
    if (provider === undefined || model === undefined || effort === undefined) throw new Error('A runtime needs provider, model and effort together, or none of them.')
    return checkedRuntime({ provider, model, effort }, this.options.offModels())
  }

  /** `plan_work_thread`: a new thread from a project thread, a new version of the card from inside one. */
  async plan(context: WorkToolContext, input: PlanToolInput): Promise<unknown> {
    this.assertTurn(context)
    return this.exclusive(async () => {
      const { store } = this.options
      const chat = await store.getChat(context.chatId)
      const project = chat?.projectId == null ? undefined : await store.getProject(chat.projectId)
      if (chat === undefined || project === undefined || context.fromSession === true) throw new Error('Only a project thread or a work thread plans a work thread.')
      const own = await this.room(chat.id)
      const threadChatId = await liveProjectThread(store, project)
      if (threadChatId === undefined || (own === undefined && threadChatId !== chat.id)) throw new Error('Only a project thread or a work thread plans a work thread.')
      if (own === undefined && context.noProposal === true) {
        throw new Error('This turn did not start from the user\'s message or a brief they handed over, so it cannot propose a work thread. Say what you would propose; the user starts it.')
      }
      const keys = input.sessions.map((session) => session.key)
      const twice = keys.find((key, index) => keys.indexOf(key) !== index)
      if (twice !== undefined) throw new Error(`Two Sessions share the key ${JSON.stringify(twice)}. Give each its own.`)
      const planned: WorkThreadPlanItem[] = []
      for (const { provider, model, effort, attachments, after, ...session } of input.sessions) {
        const files = attachments === undefined ? [] : await resolveHandoffAttachments(store, chat.id, attachments, [])
        planned.push({
          ...session, after: after ?? [], runtime: this.runtimeOf({ provider, model, effort }),
          ...(files.length === 0 ? {} : { attachments: files }),
        })
      }
      // The same theme proposed again while its first card waits is that card's next version.
      const title = input.title
      const held = own ?? (await store.listWorkThreads()).find((thread) =>
        thread.sourceChatId === chat.id && thread.state === 'proposed' && plain(thread.title) === plain(title))
      if (held !== undefined) return this.revise(held, input, planned)
      if (planned.length === 0) throw new Error('A work thread needs at least one planned Session.')
      return this.open(project, threadChatId, input, orderSessions([], planned))
    })
  }

  private async open(project: Project, sourceChatId: string, input: PlanToolInput, items: WorkThreadPlanItem[]): Promise<unknown> {
    const { store } = this.options
    const chat = await store.createChat({ kind: 'project', projectId: project.id, mode: 'single', title: input.title })
    let thread: WorkThread
    try {
      // The card opens on the model of the thread that proposed it.
      const runtime = (await store.loadChatOverrides(sourceChatId))[SINGLE_CHAT_VOICE.id]
      await store.setChatOverride(chat.id, SINGLE_CHAT_VOICE.id, runtime ?? workSingleDefault(this.options.bots(), this.options.offModels()))
      thread = await store.createWorkThread({
        projectId: project.id, chatId: chat.id, sourceChatId, title: input.title, icon: input.icon ?? 'target', state: 'proposed',
        proposal: { revision: 1, goal: input.goal, items }, items: [], extrasSinceUser: 0,
      })
    } catch (error) {
      await store.deleteChat(chat.id).catch(() => undefined)
      throw error
    }
    await this.append(chat.id, `The goal of ${quoted(thread.title)} waits for approval.`, { id: thread.id, as: 'card', revision: 1 })
    await this.append(sourceChatId, `Work thread ${quoted(thread.title)} waits for approval of its goal.`, { id: thread.id, as: 'door' })
    await this.options.broadcastDirectory().catch(() => undefined)
    return {
      thread: thread.title, revision: 1, sessions: described(items),
      next: 'The work thread is open with its goal card, and its row shows in your thread. Nothing starts before the user accepts there. Tell them in one sentence; do not repeat the plan and do not propose its Sessions with start_work.',
    }
  }

  private async revise(thread: WorkThread, input: PlanToolInput, planned: WorkThreadPlanItem[]): Promise<unknown> {
    const { store } = this.options
    const sessions = await workThreadSessions(store, thread)
    // What has started runs under the approved goal and keeps its own record; the card holds the rest.
    const fixed = sessions.filter(({ phase }) => phase !== 'planned' && phase !== 'failed' && phase !== 'dropped')
    const fixedKeys = new Set(fixed.map(({ item }) => item.key))
    const items = orderSessions(fixed.map(({ item }) => item), planned.filter((item) => !fixedKeys.has(item.key)))
    if (items.length === 0 && fixed.length === 0) throw new Error('A work thread needs at least one planned Session.')
    if (fixed.length + items.length > MAX_WORK_THREAD_ITEMS) throw new Error(`A work thread holds at most ${MAX_WORK_THREAD_ITEMS} Sessions. Settle this one and start another for the rest.`)
    const current = thread.proposal ?? thread.approved!
    const same = (plan: WorkThreadPlan) => plan.goal === input.goal && JSON.stringify(plan.items) === JSON.stringify(items)
    if (thread.proposal !== undefined && thread.title === input.title && same(thread.proposal)) {
      return { thread: thread.title, revision: thread.proposal.revision, sessions: described(items), next: 'This version of the card already waits for the user.' }
    }
    const revision = current.revision + 1
    const saved = await store.updateWorkThread(thread.id, (held) => ({
      ...held, title: input.title, icon: input.icon ?? held.icon, proposal: { revision, goal: input.goal, items },
    }))
    if (saved === undefined) throw new Error('This work thread no longer exists.')
    if (saved.title !== thread.title) await store.setChatTitle(thread.chatId, saved.title)
    await this.append(thread.chatId, `Version ${revision} of the goal waits for approval.`, { id: thread.id, as: 'card', revision })
    await this.options.broadcastDirectory().catch(() => undefined)
    return {
      thread: saved.title, revision, sessions: described(items),
      next: `Version ${revision} replaces the card and waits for the user at the bottom of the thread.${thread.approved === undefined ? '' : ' Running Sessions carry on under the approved goal meanwhile; nothing new starts until the user decides.'} Say in one sentence what changed.`,
    }
  }

  async accept(threadId: string, revision: number, runtime: SingleRuntime, sessionRuntimes: Readonly<Record<string, SingleRuntime>>): Promise<string> {
    return this.exclusive(async () => {
      const { store } = this.options
      const thread = await this.known(threadId)
      // A second click on a version that is already running changes nothing.
      if (thread.proposal === undefined && thread.approved?.revision === revision) return thread.chatId
      const proposal = this.current(thread, revision)
      const chosen = singleRuntime(runtime)
      const items = proposal.items.map((item) => ({ ...item, runtime: singleRuntime(sessionRuntimes[item.key] ?? item.runtime) }))
      const off = [chosen, ...items.map((item) => item.runtime)].find((pick) => this.options.offModels().includes(pick.model))
      if (off !== undefined) throw new Error(`${modelLabel(off.driver, off.model)} is turned off in Settings, Models. Pick another model.`)
      await store.setChatOverride(thread.chatId, SINGLE_CHAT_VOICE.id, chosen)
      const now = this.now()
      const approved: WorkThreadPlan = { ...proposal, items, runtime: chosen, acceptedAt: now }
      await store.updateWorkThread(threadId, ({ proposal: _proposal, stoppedAt: _stopped, stuckAt: _stuck, finishedAt: _finished, ...held }) => {
        const wanted = new Map(items.map((item) => [item.key, item]))
        const kept = held.items.flatMap((item): WorkThreadItem[] => {
          if (item.state === 'started' || item.state === 'starting') return [item]
          const next = wanted.get(item.key)
          if (next === undefined) return [item.state === 'dropped' ? item : { ...item, state: 'dropped', why: 'Not in the new version of the goal.' }]
          const { held: _held, error: _error, why: _why, ...rest } = item
          return [{ ...rest, ...next, state: 'planned', attempt: item.state === 'planned' ? item.attempt : item.attempt + 1 }]
        })
        const known = new Set(kept.map((item) => item.key))
        const added = items.filter((item) => !known.has(item.key)).map((item): WorkThreadItem => ({ ...item, origin: 'plan', state: 'planned', attempt: 1 }))
        return { ...held, state: 'active', approved, items: [...kept, ...added], extrasSinceUser: 0 }
      })
      // Approving a version of a stopped thread sets it going again.
      if (thread.stoppedAt !== undefined) await this.continueInterrupted(threadId)
      await this.options.broadcastDirectory().catch(() => undefined)
      return thread.chatId
    }).finally(() => void this.tick())
  }

  /** The Sessions Stop ended a turn of go on, each once. */
  private async continueInterrupted(threadId: string): Promise<void> {
    for (const { item, phase, chat } of await workThreadSessions(this.options.store, await this.known(threadId))) {
      if (item.interrupted === undefined) continue
      await this.patchItem(threadId, item.key, ({ interrupted: _interrupted, ...held }) => held)
      if (phase === 'running' && chat !== undefined) await this.options.continueSession(chat.id, threadId)
    }
  }

  /** A first version takes the thread with it; a later one only drops itself. */
  async reject(threadId: string, revision: number): Promise<void> {
    await this.exclusive(async () => {
      const { store } = this.options
      const thread = await this.known(threadId)
      if (thread.state === 'rejected') return
      this.current(thread, revision)
      if (thread.approved !== undefined) {
        await store.updateWorkThread(threadId, ({ proposal: _proposal, ...held }) => held)
        await this.line(thread, `Version ${revision} of the goal was rejected. The approved goal stands.`)
      } else {
        await store.updateWorkThread(threadId, (held) => ({ ...held, state: 'rejected' }))
        this.options.stopChat(thread.chatId)
        await store.setChatArchived(thread.chatId, true)
        await this.append(thread.sourceChatId, `The plan for ${quoted(thread.title)} was rejected. Nothing started.`, { id: thread.id, as: 'line' })
      }
      await this.options.broadcastDirectory()
    }).finally(() => void this.tick())
  }

  private async known(threadId: string): Promise<WorkThread> {
    const thread = await this.options.store.getWorkThread(threadId)
    if (thread === undefined) throw new Error('This work thread no longer exists.')
    return thread
  }

  private current(thread: WorkThread, revision: number): WorkThreadPlan {
    if (!isOpenWorkThread(thread) || thread.proposal === undefined) throw new Error('This goal is no longer waiting for approval.')
    if (thread.proposal.revision !== revision) throw new Error(`Version ${thread.proposal.revision} replaced this card. Read the new one before you decide.`)
    return thread.proposal
  }

  // Sessions on the fly

  /** The work thread a `start_work` call belongs to: its own turn, or one of its Sessions. */
  async joins(context: WorkToolContext): Promise<{ thread: WorkThread; session?: { chatId: string; title: string } } | undefined> {
    const own = await this.options.store.workThreadForChat(context.chatId)
    if (own !== undefined) return { thread: own }
    if (context.fromSession !== true) return undefined
    const handoff = await this.options.store.workHandoffForTarget(context.chatId)
    const thread = handoff === undefined ? undefined : await this.options.store.workThreadForChat(handoff.sourceChatId)
    return thread === undefined ? undefined : { thread, session: { chatId: context.chatId, title: handoff!.title } }
  }

  /** `start_work` inside a work thread: one more Session within the approved goal, without a card. */
  async add(context: WorkToolContext, input: WorkToolInput): Promise<unknown> {
    this.assertTurn(context)
    return this.exclusive(async () => {
      const { store } = this.options
      const joined = await this.joins(context)
      if (joined === undefined) throw new Error('This chat is not part of a work thread.')
      const { thread, session } = joined
      if (thread.state !== 'active' || thread.approved === undefined) {
        throw new Error(thread.state === 'proposed' ? 'The user has not approved the goal yet, so nothing can start. Change the plan with plan_work_thread instead.' : 'This work thread is closed. Name the work in your report; the user decides.')
      }
      if (thread.proposal !== undefined) {
        throw new Error(`Version ${thread.proposal.revision} of the goal waits for the user, and nothing new starts until they decide. ${session === undefined ? 'Put this Session in that version with plan_work_thread.' : 'Name the work in your report and carry on with your own goal.'}`)
      }
      const { goal } = thread.approved
      if (!servesGoal(goal, input.serves)) {
        throw new Error(`Name in serves the words of the approved goal this Session serves, copied exactly. The goal is: ${JSON.stringify(goal)}. ${session === undefined
          ? 'Work outside it needs a new version of the goal card: call plan_work_thread and let the user decide.'
          : 'Work outside it is not for this thread: name it in your report and carry on with your own goal.'}`)
      }
      if (input.session !== undefined) throw new Error('Send a follow-up to a running Session with send_to_session, not start_work.')
      const known = thread.items.find((item) => item.key === input.assignmentKey)
      if (known !== undefined && known.state !== 'failed') {
        return { session: known.title, key: known.key, state: known.state, next: 'This Session is already on the list. Use another assignmentKey for other work.' }
      }
      if (thread.items.length >= MAX_WORK_THREAD_ITEMS && known === undefined) throw new Error(`A work thread holds at most ${MAX_WORK_THREAD_ITEMS} Sessions. Tell the user this one is full.`)
      // Not a turn the user started: these are the Sessions that could go on forever.
      const byItself = context.noProposal === true || session !== undefined
      if (byItself && thread.extrasSinceUser >= WORK_THREAD_EXTRA_CAP) {
        if (thread.stuckAt === undefined) {
          await store.updateWorkThread(thread.id, (held) => ({ ...held, stuckAt: this.now() }))
          await this.line(thread, `Paused adding Sessions: ${WORK_THREAD_EXTRA_CAP} were added since you last wrote here, and ${quoted(input.title)} would be one more. Reply to go on or to change course.`)
          await this.options.broadcastDirectory().catch(() => undefined)
        }
        throw new Error(`This thread already added ${WORK_THREAD_EXTRA_CAP} Sessions since the user last wrote. Add no more: say what you would add, why the goal is not reached yet, and let the user decide.`)
      }
      const attachments = input.attachments === undefined ? [] : await resolveHandoffAttachments(store, context.chatId, input.attachments, [])
      const sessions = await workThreadSessions(store, thread)
      // A confirmed result still counts until it is in the base the new Session starts from.
      const open: WorkThreadItem[] = []
      for (const { item, phase, handoff } of sessions) {
        if (item.key === input.assignmentKey) continue
        if (!isDoneWorkThreadPhase(phase) || (phase === 'confirmed' && !await reachedBase(handoff?.goalCompletion))) open.push(item)
      }
      const after = (input.after ?? []).map((reference) => {
        const found = thread.items.find((item) => item.key === reference || plain(item.title) === plain(reference))
        if (found === undefined) throw new Error(`${JSON.stringify(reference)} in after is not a Session of this thread. Its Sessions: ${thread.items.map((item) => item.key).join(', ')}.`)
        return found.key
      })
      const summary = input.summary ?? input.title
      const [ordered] = orderSessions(open, [{
        key: input.assignmentKey, title: input.title, summary, task: input.task,
        // A dependency that is already done is no longer one.
        after: after.filter((key) => open.some((item) => item.key === key)),
        runtime: this.runtimeOf(input), ...(input.files === undefined ? {} : { files: input.files }),
        ...(attachments.length === 0 ? {} : { attachments }),
      }])
      const item: WorkThreadItem = {
        ...ordered!, origin: 'extra', state: 'planned', attempt: (known?.attempt ?? 0) + 1,
        ...(input.why === undefined ? {} : { why: input.why }),
        ...(session === undefined ? {} : { fromSession: session }),
      }
      const saved = await store.updateWorkThread(thread.id, ({ finishedAt: _finished, ...held }) => ({
        ...held, items: known === undefined ? [...held.items, item] : held.items.map((row) => row.key === item.key ? item : row),
        extrasSinceUser: held.extrasSinceUser + (byItself ? 1 : 0),
      }))
      const waits = item.after.map((key) => quoted(saved!.items.find((row) => row.key === key)?.title ?? key))
      await this.line(thread, [
        `Added ${quoted(item.title)}: ${sentence(summary)}`,
        ...(item.why === undefined ? [] : [sentence(item.why)]),
        ...(waits.length === 0 ? [] : [`After ${list(waits)}.`]),
        `${runtimeText(item.runtime)}.`,
      ].join(' '))
      await this.options.broadcastDirectory().catch(() => undefined)
      return {
        session: item.title, key: item.key, runtime: runtimeText(item.runtime), after: item.after,
        next: session === undefined
          ? 'It is on the list and starts by itself when a place, its dependencies and the limit allow. The thread already shows one line about it, so do not repeat that.'
          : 'It is on the list of your work thread, which starts it. Do not wait for it: carry on with your own goal and mention it in your report in one line.',
      }
    }).finally(() => void this.tick())
  }

  /** `drop_session`: takes a Session off the list before it starts. */
  async drop(context: WorkToolContext, input: DropToolInput): Promise<unknown> {
    this.assertTurn(context)
    return this.exclusive(async () => {
      const thread = await this.room(context.chatId)
      if (thread === undefined || thread.state !== 'active') throw new Error('Only a work thread with an approved goal drops Sessions. Before that, change the plan with plan_work_thread.')
      const item = thread.items.find((row) => row.key === input.session || plain(row.title) === plain(input.session))
      if (item === undefined) throw new Error(`Unknown Session ${JSON.stringify(input.session)}. Its Sessions: ${thread.items.map((row) => row.key).join(', ')}.`)
      if (item.state === 'dropped') return { session: item.title, state: 'dropped' }
      if (item.state !== 'planned' && item.state !== 'failed') throw new Error(`${quoted(item.title)} has started. Only the user ends a started Session.`)
      await this.patchItem(thread.id, item.key, ({ held: _held, ...rest }) => ({ ...rest, state: 'dropped', why: input.why }))
      await this.line(thread, `Dropped ${quoted(item.title)}: ${sentence(input.why)}`)
      await this.options.broadcastDirectory().catch(() => undefined)
      return { session: item.title, state: 'dropped', next: 'The thread already shows one line about it, so do not repeat that.' }
    }).finally(() => void this.tick())
  }

  // The user

  /** The user wrote in the thread: they have had their say, and a settled thread is in use again. */
  async userWrote(chatId: string): Promise<void> {
    const thread = await this.options.store.workThreadForChat(chatId)
    if (thread === undefined || (thread.extrasSinceUser === 0 && thread.stuckAt === undefined && thread.state !== 'settled')) return
    await this.options.store.updateWorkThread(thread.id, ({ stuckAt: _stuck, settledAt: _settled, ...held }) => ({
      ...held, extrasSinceUser: 0, state: held.state === 'settled' ? 'active' : held.state,
    }))
    await this.options.broadcastDirectory().catch(() => undefined)
  }

  /** Unsettle, the way a message in the thread does it. */
  async reopen(threadId: string): Promise<void> {
    await this.options.store.updateWorkThread(threadId, ({ settledAt: _settled, ...held }) => held.state === 'settled' ? { ...held, state: 'active' } : undefined)
    await this.options.broadcastDirectory()
  }

  /**
   * Stop is written first, before anything waits its turn, so a tick that is starting
   * Sessions right now sees it at the next one. Resume carries on with the Sessions Stop ended.
   */
  async setStopped(threadId: string, stopped: boolean): Promise<void> {
    const { store } = this.options
    if (stopped) {
      const thread = await store.updateWorkThread(threadId, (held) => held.state === 'active' && held.stoppedAt === undefined ? { ...held, stoppedAt: this.now() } : undefined)
      if (thread === undefined) return
      this.options.stopChat(thread.chatId)
      await this.exclusive(async () => {
        const sessions = await workThreadSessions(store, await this.known(threadId))
        const busy = sessions.filter(({ phase, chat }) => phase === 'running' && chat !== undefined && !this.options.isIdle(chat.id))
        for (const { chat, item } of busy) {
          this.options.stopChat(chat!.id)
          await this.patchItem(threadId, item.key, (held) => ({ ...held, interrupted: true }))
        }
        await this.line(thread, busy.length === 0 ? 'Stopped. Nothing new starts until you resume.'
          : `Stopped, with ${list(busy.map(({ item }) => quoted(item.title)))}. Nothing new starts until you resume.`)
        await this.options.broadcastDirectory()
      })
      return
    }
    await this.exclusive(async () => {
      const thread = await store.updateWorkThread(threadId, ({ stoppedAt, ...held }) => stoppedAt === undefined ? undefined : held)
      if (thread === undefined) return
      await this.continueInterrupted(threadId)
      await this.line(thread, 'Resumed.')
      await this.options.broadcastDirectory()
    }).finally(() => void this.tick())
  }

  async settle(threadId: string): Promise<void> {
    await this.exclusive(async () => {
      const { store } = this.options
      const thread = await this.known(threadId)
      if (thread.state === 'settled') return
      if (thread.state !== 'active') throw new Error('Accept or reject the goal first.')
      const sessions = await workThreadSessions(store, thread)
      const open = sessions.filter(({ phase }) => !isDoneWorkThreadPhase(phase))
      if (open.length > 0) throw new Error(`${list(open.map(({ item }) => quoted(item.title)))} ${open.length === 1 ? 'is' : 'are'} not confirmed or dropped yet.`)
      const landing = sessions.find(({ phase, handoff }) => phase === 'confirmed' && handoff?.goalCompletion !== undefined &&
        handoff.goalCompletion.operation !== 'none' && handoff.goalCompletion.status !== 'complete')
      if (landing !== undefined) throw new Error(`${quoted(landing.item.title)} is confirmed but its ${landing.handoff!.goalCompletion!.operation} has not landed yet.`)
      this.options.stopChat(thread.chatId)
      await store.updateWorkThread(threadId, ({ proposal: _proposal, stoppedAt: _stopped, stuckAt: _stuck, ...held }) => ({ ...held, state: 'settled', settledAt: this.now() }))
      const confirmed = sessions.filter(({ phase }) => phase === 'confirmed').length
      const dropped = sessions.length - confirmed
      await this.append(thread.sourceChatId, `${quoted(thread.title)} is settled: ${confirmed} ${confirmed === 1 ? 'Session' : 'Sessions'} confirmed${dropped === 0 ? '' : `, ${dropped} dropped`}.`, { id: thread.id, as: 'line' })
      await this.options.broadcastDirectory()
    })
  }
}

/** The thread's own context for its turn: the goal and where every Session stands. */
export async function workThreadBlock(store: Store, threadId: string): Promise<string> {
  const thread = await store.getWorkThread(threadId)
  if (thread === undefined) return ''
  const sessions = await workThreadSessions(store, thread)
  const lines = [`[Manor] This work thread now. Theme: ${thread.title}.`]
  if (thread.approved !== undefined) lines.push(`Approved goal (version ${thread.approved.revision}): ${thread.approved.goal}`)
  if (thread.proposal !== undefined) {
    lines.push(`Version ${thread.proposal.revision} waits for the user, and nothing new starts until they decide. Goal: ${thread.proposal.goal}`,
      ...thread.proposal.items.map((item) => `- ${item.key}: ${item.title}. ${item.summary}${item.after.length === 0 ? '' : ` After ${item.after.join(', ')}.`} ${runtimeText(item.runtime)}.`))
  }
  if (sessions.length > 0) {
    lines.push(`Sessions, ${sessions.filter(({ phase }) => isDoneWorkThreadPhase(phase)).length}/${sessions.length} confirmed or dropped:`,
      ...sessions.map(({ item, phase }) => `- ${item.key}: ${item.title}. ${PHASE_TEXT[phase]}${phase === 'planned' && item.held !== undefined ? ', held by the limit of its provider' : ''}${
        phase === 'planned' && item.after.length > 0 ? `, after ${item.after.join(', ')}` : ''}. ${runtimeText(item.runtime)}.`))
  }
  if (thread.stoppedAt !== undefined) lines.push('The user stopped this thread: nothing new starts until they press Resume.')
  if (thread.stuckAt !== undefined) lines.push('You added the most Sessions you may add by yourself. Ask the user before adding another.')
  return lines.join('\n')
  }

/** What the project thread knows of its work threads; each keeps its own Sessions. */
export async function projectWorkThreadsBlock(store: Store, projectId: string): Promise<string> {
  const threads = (await store.listWorkThreads()).filter((thread) => thread.projectId === projectId && isOpenWorkThread(thread))
  if (threads.length === 0) return ''
  const lines = await Promise.all(threads.map(async (thread) => {
    const sessions = await workThreadSessions(store, thread)
    const state = thread.approved === undefined ? 'its goal waits for the user\'s approval'
      : `${sessions.filter(({ phase }) => isDoneWorkThreadPhase(phase)).length}/${sessions.length} Sessions confirmed or dropped`
    return `- ${JSON.stringify(thread.title)}: ${state}. Goal: ${(thread.approved ?? thread.proposal)!.goal}`
  }))
  return ['[Manor] Work threads under this project. Each starts and follows its own Sessions; work on one of these themes belongs there, so tell the user to ask it there instead of proposing a Session for it here:', ...lines].join('\n')
}

const PHASE_TEXT: Record<WorkThreadItemPhase, string> = {
  planned: 'Planned', starting: 'Starting', failed: 'Could not start', dropped: 'Dropped', running: 'Working',
  ready: 'Ready, waits for the user\'s Confirm', confirmed: 'Confirmed', closed: 'Closed by the user without Confirm',
}

const sentence = (text: string): string => /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`

const described = (items: readonly WorkThreadPlanItem[]) =>
  items.map((item) => ({ key: item.key, title: item.title, after: item.after, runtime: runtimeText(item.runtime) }))

function newsLine({ item, phase, handoff }: WorkThreadSession): string {
  if (phase === 'failed') return `- ${quoted(item.title)} (${item.key}) could not start: ${item.error ?? 'unknown reason'}. Manor does not try it again by itself.`
  if (phase === 'closed') return `- ${quoted(item.title)} (${item.key}) was closed by the user without Confirm, so it counts as dropped.`
  const report = handoff?.goalReport
  const found = report?.learnings?.flatMap((learning) => learning.kind === 'note' ? [learning.text] : []) ?? []
  return [
    `- ${quoted(item.title)} (${item.key}) is ready: ${report?.result ?? 'no report'}`,
    ...(report?.points ?? []).map((point) => `  ${point}`),
    ...(report?.limitations === undefined ? [] : [`  Limitation: ${report.limitations}`]),
    ...found.map((text) => `  Found: ${text}`),
  ].join('\n')
}
