import type { AgentConfig, ClientMessage, EventSync, MessageSender, SecretLoginAnswer, ServerMessage, ThreadEvent } from '@manor/contracts'
import { SINGLE_CHAT_VOICE, isModelOnlyMessage, placeQuotesAfterText, splitUserMessage, summaryInContext } from '@manor/contracts'
import { NEW_CHAT_TITLE, type GenerateChatTitle } from './chatTitle.js'
import { composeAgentNotesBundle } from './agentNotes.js'
import type { AdvanceChatSummary } from './chatSummary.js'
import type { GuestMessage } from './deviceScope.js'
import { listDmFiles } from './dmFiles.js'
import type { MemoryTarget } from './memoryTarget.js'
import { usageFrom, type Orchestrator } from './orchestrator.js'
import type { OutboundDraftPort } from './outboundDrafts.js'
import { setLru } from './setLru.js'
import type { Store } from './store.js'
import { subagentSummary } from './subagents.js'
import { MAX_STRETCH_BYTES, NEWEST_BYTES, OLDER_START_BYTES, OLDER_WINDOW, nextOlderBytes, stretchSize, stretchStart } from './threadPages.js'

type ChatMessage = Extract<
  ClientMessage,
  {
    type: 'open_chat' | 'load_older' | 'get_chat_summary' | 'get_agent_notes' | 'get_dm_files' | 'send_message' | 'stop' | 'stop_background' | 'answer_user_input' | 'answer_secret_request' | 'submit_outbound_draft' | 'discard_outbound_draft' | 'snooze_outbound_draft' | 'ignore_outbound_draft' | 'restore_outbound_draft' | 'outbound_thread_read' | 'set_chat_override'
  }
>

type OpeningMessage = NonNullable<Extract<ClientMessage, { type: 'create_chat' }>['openingMessage']>

type ChatStore = Pick<Store, 'getChat' | 'getProject' | 'documentIds' | 'loadEvents' | 'loadEventsBefore' | 'loadThread' | 'replaceEvent' | 'setChatTitle' | 'getChatSummary'> & Partial<Pick<Store, 'loadNewestThread' | 'loadNewestStretch' | 'loadBeforeStretch' | 'loadThreadContinuation' | 'loadChatUsage' | 'loadUserImageRefs'>>

type ChatRuntime = Pick<
  Orchestrator,
  | 'activeChatIds'
  | 'activeGroupRouterThreadIds'
  | 'activeTurn'
  | 'overrides'
  | 'setOverride'
  | 'stop'
  | 'stopBackgroundWork'
  | 'submitUserMessage'
  | 'usage'
>

/** Loads that pace themselves at once; a chat pushed out only starts small again. */
const MAX_PACED_CHATS = 50

interface ChatModuleOptions {
  store: ChatStore
  agents: () => readonly AgentConfig[]
  orchestrator: ChatRuntime
  broadcast: (message: ServerMessage) => void
  broadcastDirectory: () => Promise<void>
  /** The user's name under a message in a DM they share with a limited phone; nothing in any other DM. */
  ownerSender?: (agentId: string) => MessageSender | undefined
  answerUserInput?: (
    chatId: string,
    requestId: string,
    answers: Extract<ClientMessage, { type: 'answer_user_input' }>['answers'],
  ) => Promise<boolean>
  /** Takes a secret card's one answer; no value declines. False when the card is gone. */
  answerSecretRequest?: (chatId: string, requestId: string, value?: string, login?: SecretLoginAnswer) => boolean
  outboundDrafts?: OutboundDraftPort
  onChatFinished?: (chatId: string, startedAt: number, notice?: { alert?: boolean }) => void | Promise<void>
  generateTitle?: GenerateChatTitle
  onTitleError?: (error: unknown) => void
  advanceChatSummary?: AdvanceChatSummary
  memoryTarget?: MemoryTarget
  /** The whole thread behind a snapshot that leaves part of it out. */
  noteThread?: (chatId: string, events: readonly ThreadEvent[]) => void
  /** Lightweight user-image index for a partial newest-first snapshot. */
  noteUserImageRefs?: (chatId: string, refs: readonly { eventId: string; count: number }[]) => void
}

/**
 * Owns the lifecycle of an ordinary conversation around the runtime. Snapshot races,
 * auxiliary title and summary jobs, completion announcements, and runtime pins all
 * stay behind the same interface as sending and stopping the conversation.
 */
export class ChatModule {
  private readonly titleJobs = new Map<string, Promise<void>>()
  private readonly summaryJobs = new Map<string, Promise<boolean>>()
  /** The older stretch each chat was sent last, while more follow: its first event, its budget and when it left. */
  private readonly lastOlder = new Map<string, { first: string; bytes: number; sentAt: number }>()

  constructor(private readonly options: ChatModuleOptions) {}

  /** The same notes, under the same conditions, that the agent's DM and Session turns inject. */
  private async injectedNotes(agentId: string | undefined) {
    const agent = this.options.agents().find((candidate) => candidate.id === agentId)
    if (agent?.memoryScope !== true) return undefined
    const bundle = await composeAgentNotesBundle(this.options.memoryTarget, agent.id)
    return bundle.sources[0]
  }

  /** Called by the runtime only after the opening user event is durable. */
  onUserMessageStored(chatId: string, text: string): void {
    if (this.options.generateTitle === undefined || this.titleJobs.has(chatId)) return

    const job = this.nameNewChat(chatId, text)
      .catch((error: unknown) => this.options.onTitleError?.(error))
      .finally(() => this.titleJobs.delete(chatId))
    this.titleJobs.set(chatId, job)
  }

  /** Called by the runtime after a settled turn and tracked for scratch cleanup. */
  startSummary(chatId: string): Promise<boolean> {
    const job = this.options.advanceChatSummary?.(chatId) ?? Promise.resolve(true)
    this.summaryJobs.set(chatId, job)
    const clear = () => {
      if (this.summaryJobs.get(chatId) === job) this.summaryJobs.delete(chatId)
    }
    void job.then(clear, clear)
    return job
  }

  /** Scratch resources the hourly lifecycle sweep must leave alone. */
  activeScratchThreadIds(): string[] {
    return [
      ...this.options.orchestrator.activeChatIds(),
      ...this.options.orchestrator.activeGroupRouterThreadIds(),
      ...[...this.titleJobs.keys()].map((chatId) => `title_${chatId}`),
      ...[...this.summaryJobs.keys()].map((chatId) => `summary_${chatId}`),
    ]
  }

  /** A project-created opening follows the same completion lifecycle as an ordinary send. */
  async sendOpeningMessage(chatId: string, opening: OpeningMessage): Promise<void> {
    await this.runNotifyingExchange(chatId, () =>
      this.options.orchestrator.submitUserMessage(
        chatId,
        opening.text,
        opening.images ?? [],
        undefined,
        opening.pageContexts ?? [],
        opening.files ?? [],
        undefined,
        opening.quotes ?? [],
        opening.documents ?? [],
      ),
    )
  }

  /** Routine runs share the same best-effort completion notification. */
  announceFinished(chatId: string, startedAt: number, alert = false): void {
    // A push outage may be loud, but it may not turn a completed turn into a failure.
    try {
      void Promise.resolve(this.options.onChatFinished?.(chatId, startedAt, alert ? { alert } : undefined)).catch((error: unknown) => {
        console.warn('manor: could not announce a finished chat', chatId, error)
      })
    } catch (error) {
      console.warn('manor: could not announce a finished chat', chatId, error)
    }
  }

  async handle(
    message: ChatMessage,
    reply: (message: ServerMessage) => void,
    ack: () => void,
    guest?: GuestMessage,
  ): Promise<void> {
    switch (message.type) {
      case 'get_chat_summary': {
        const { store } = this.options
        const chat = await store.getChat(message.chatId)
        // A project thread keeps the same rolling summary as a DM and shows it the same way.
        const projectThread = chat?.kind === 'project' && chat.projectId !== null &&
          (await store.getProject(chat.projectId))?.threadChatId === chat.id
        if (chat?.kind !== 'dm' && !projectThread) {
          reply({ type: 'notice', kind: 'error', text: chat === undefined ? 'Chat not found' : 'Summary inspection is only available for DMs and project threads.' })
          return
        }
        const events = await store.loadEvents(chat.id)
        const held = summaryInContext(await store.getChatSummary(chat.id), events)
        let summary: Extract<ServerMessage, { type: 'chat_summary' }>['summary'] = null
        if (held !== undefined) {
          const through = events.find(event => event.id === held.throughEventId)
          // Keep a readable saved summary even if its source boundary is unavailable.
          const from = through === undefined ? undefined : events[0]
          summary = {
            text: held.summary,
            fromEventId: from?.id ?? null,
            fromAt: from?.ts ?? null,
            throughEventId: held.throughEventId,
            throughAt: through?.ts ?? null,
            updatedAt: held.updatedAt,
          }
        }
        const notes = await this.injectedNotes(chat.memberIds[0])
        reply({
          type: 'chat_summary',
          chatId: chat.id,
          ...(message.requestId === undefined ? {} : { requestId: message.requestId }),
          summary,
          ...(notes === undefined ? {} : { notes }),
        })
        return
      }
      case 'get_agent_notes': {
        if (!this.options.agents().some((agent) => agent.id === message.agentId)) {
          reply({ type: 'notice', kind: 'error', text: `There is no agent ${message.agentId} to read notes for.` })
          return
        }
        const notes = await this.injectedNotes(message.agentId)
        reply({
          type: 'agent_notes',
          agentId: message.agentId,
          ...(message.requestId === undefined ? {} : { requestId: message.requestId }),
          ...(notes === undefined ? {} : { notes }),
        })
        return
      }
      case 'get_dm_files': {
        const { store } = this.options
        const chat = await store.getChat(message.chatId)
        // A project thread's sidebar lists its own files the same way (2026-11-30), not its Sessions'.
        const projectThread = chat?.kind === 'project' && chat.projectId !== null &&
          (await store.getProject(chat.projectId))?.threadChatId === chat.id
        if (chat?.kind !== 'dm' && !projectThread) {
          reply({ type: 'notice', kind: 'error', text: chat === undefined ? 'Chat not found' : 'Only a DM or a project thread has a file library.' })
          return
        }
        const [events, documents] = await Promise.all([store.loadEvents(chat.id), store.documentIds(chat.id)])
        reply({
          type: 'dm_files',
          chatId: chat.id,
          ...(message.requestId === undefined ? {} : { requestId: message.requestId }),
          files: listDmFiles(chat.id, events, documents),
        })
        return
      }
      case 'open_chat':
        reply(await this.snapshot(message.chatId, message))
        return
      case 'load_older':
        reply(await this.olderEvents(message.chatId, message.before))
        return
      case 'send_message':
        const room = await this.options.store.getChat(message.chatId)
        if (room?.kind === 'pair') {
          reply({ type: 'notice', kind: 'error', text: 'Agent pair chats are view-only.' })
          return
        }
        if (room?.kind === 'subagent') {
          reply({ type: 'notice', kind: 'error', text: 'A subagent thread is read-only; ask in the chat that started it.' })
          return
        }
        const placed = placeQuotesAfterText(message)
        const dmAgentId = room?.kind === 'dm' ? room.memberIds[0] : undefined
        const sender = guest?.sender ?? (dmAgentId === undefined ? undefined : this.options.ownerSender?.(dmAgentId))
        await this.runNotifyingExchange(message.chatId, () =>
          this.options.orchestrator.submitUserMessage(
            message.chatId,
            placed.text,
            message.images ?? [],
            undefined,
            message.pageContexts ?? [],
            message.files ?? [],
            message.replyTo,
            placed.quotes,
            message.documents ?? [],
            guest?.instruction,
            message.sessions ?? [],
            sender,
          ),
        )
        return
      case 'stop':
        this.options.orchestrator.stop(message.turnId)
        return
      case 'stop_background':
        await this.options.orchestrator.stopBackgroundWork(message.chatId)
        return
      case 'answer_user_input': {
        const answer = this.options.answerUserInput
        if (answer === undefined || !(await answer(message.chatId, message.requestId, message.answers))) {
          reply({ type: 'notice', kind: 'error', text: 'That question is no longer waiting for an answer.' })
        }
        return
      }
      case 'answer_secret_request':
        if (this.options.answerSecretRequest?.(message.chatId, message.requestId, message.value, message.login) !== true) {
          reply({ type: 'notice', kind: 'error', text: 'That secret request is gone, and nothing was kept. Ask the agent to request it again.' })
        }
        return
      case 'submit_outbound_draft': {
        const drafts = this.options.outboundDrafts
        if (
          drafts === undefined
          || !(await drafts.submit(message.chatId, message.draftId, message.body, message.subject, message.slackRichText, message.cc))
        ) {
          reply({ type: 'notice', kind: 'error', text: 'That draft could not be submitted.' })
        }
        return
      }
      case 'discard_outbound_draft': {
        const drafts = this.options.outboundDrafts
        if (drafts === undefined || !(await drafts.discard(message.chatId, message.draftId))) {
          reply({ type: 'notice', kind: 'error', text: 'That draft could not be discarded.' })
        }
        return
      }
      case 'snooze_outbound_draft': {
        const drafts = this.options.outboundDrafts
        if (drafts === undefined || !(await drafts.snooze(message.chatId, message.draftId, message.until))) {
          reply({ type: 'notice', kind: 'error', text: 'That draft could not be postponed.' })
        }
        return
      }
      case 'ignore_outbound_draft': {
        const drafts = this.options.outboundDrafts
        if (drafts === undefined || !(await drafts.ignore(message.chatId, message.draftId))) {
          reply({ type: 'notice', kind: 'error', text: 'That thread could not be ignored.' })
        }
        return
      }
      case 'restore_outbound_draft': {
        const drafts = this.options.outboundDrafts
        if (drafts === undefined || !(await drafts.restore(message.chatId, message.draftId))) {
          reply({ type: 'notice', kind: 'error', text: 'That draft could not be restored.' })
        }
        return
      }
      case 'outbound_thread_read': {
        let result: Extract<ServerMessage, { type: 'outbound_thread' }>['result']
        try {
          const thread = await this.options.outboundDrafts?.readThread(message.chatId, message.draftId)
          result = thread === undefined
            ? { status: 'error', message: 'Thread context is unavailable.' }
            : { status: 'ready', ...thread }
        } catch (error: unknown) {
          result = {
            status: 'error',
            message: error instanceof Error ? error.message : 'The thread could not be loaded.',
          }
        }
        reply({ type: 'outbound_thread', requestId: message.requestId, draftId: message.draftId, result })
        return
      }
      case 'set_chat_override': {
        // Persona existence is a roster rule rather than a store shape rule.
        const pinnedRoom = await this.options.store.getChat(message.chatId)
        const pinned = pinnedRoom?.mode === 'single'
          ? message.agentId === SINGLE_CHAT_VOICE.id
          : this.options.agents().some((agent) => agent.id === message.agentId)
        if (!pinned) {
          reply({
            type: 'notice',
            kind: 'error',
            text: `There is no persona ${message.agentId} to pin runtime settings for.`,
          })
          return
        }
        if (pinnedRoom?.kind === 'pair') {
          reply({ type: 'notice', kind: 'error', text: 'Agent pair chats are view-only.' })
          return
        }
        if (pinnedRoom?.kind === 'side') {
          reply({
            type: 'notice',
            kind: 'error',
            text: 'A side chat runs on its own model, so it takes no per-persona pin.',
          })
          return
        }
        // Do not clear the stored CLI session here. A pin may change while a turn is
        // running, and that turn would write its old session back after the delete.
        // Session provenance already prevents a different provider from resuming it.
        try {
          await this.options.orchestrator.setOverride(message.chatId, message.agentId, message.override)
        } catch (error: unknown) {
          const why = error instanceof Error ? error.message : 'the store refused it'
          reply({ type: 'notice', kind: 'error', text: `Those runtime settings could not be pinned: ${why}.` })
          return
        }
        this.options.broadcast({
          type: 'chat_overrides',
          chatId: message.chatId,
          perAgent: await this.options.orchestrator.overrides(message.chatId),
        })
        if (pinnedRoom?.mode === 'single') await this.options.broadcastDirectory()
        ack()
        return
      }
    }
  }

  /**
   * The whole thread, or only what follows `after` when the client holds exactly the
   * `count` events up to it. A copy from the same socket heard every rewrite. A copy
   * that names its `since` may be from an earlier socket: it also gets the events
   * rewritten since then, or the whole thread when those cannot be named. A client that
   * takes a thread newest first gets only its newest stretch when it is long (`older`),
   * and a continuation too long to fit one stretch comes back that way as well. A copy
   * still missing the thread's start names its first event (`from`), and its continuation
   * says so again (`older`). Reads
   * active state last so a turn that settled while events, usage and overrides were
   * loading cannot be resurrected as running by the snapshot response.
   */
  private async snapshot(chatId: string, request: { after?: string; count?: number; from?: string; sync?: EventSync; newestFirst?: true } = {}): Promise<ServerMessage> {
    const { after, count, from, sync: since, newestFirst } = request
    const canFastNote = this.options.noteThread === undefined || (this.options.noteUserImageRefs !== undefined && this.options.store.loadUserImageRefs !== undefined)
    // Fast path 1: held reopen or reconnect continuation. Validates `after`/`count`/`from`/`since`
    // via indexed SQLite lookups and reads only the missed tail plus rewritten events.
    if (
      after !== undefined &&
      count !== undefined &&
      this.options.store.loadThreadContinuation !== undefined &&
      this.options.store.loadChatUsage !== undefined &&
      canFastNote
    ) {
      const [continued, overrides, chat] = await Promise.all([
        this.options.store.loadThreadContinuation(chatId, {
          after,
          count,
          ...(from === undefined ? {} : { from }),
          ...(since === undefined ? {} : { since }),
          ...(newestFirst === true ? { maxBytes: MAX_STRETCH_BYTES } : {}),
        }),
        this.options.orchestrator.overrides(chatId),
        this.options.store.getChat(chatId),
      ])
      if (continued !== undefined) {
        const usage = await this.options.store.loadChatUsage(chatId)
        if (this.options.noteUserImageRefs !== undefined && this.options.store.loadUserImageRefs !== undefined) {
          this.options.noteUserImageRefs(chatId, await this.options.store.loadUserImageRefs(chatId))
        }
        const activeTurn = this.options.orchestrator.activeTurn(chatId)
        const subagent = chat === undefined ? undefined : subagentSummary(chat)
        return {
          type: 'snapshot',
          chatId,
          events: [...continued.events],
          after,
          ...(continued.older ? { older: true as const } : {}),
          ...(continued.replaced.length === 0 ? {} : { replaced: [...continued.replaced] }),
          sync: continued.sync,
          usage,
          ...(activeTurn === undefined ? {} : { activeTurn }),
          ...(Object.keys(overrides).length === 0 ? {} : { overrides }),
          ...(subagent === undefined ? {} : { subagent }),
        }
      }
    }
    // Fast path 2: a fresh newest-first open (or an invalidated continuation on a newest-first client)
    // streams only the newest stretch from SQLite in one pass instead of loading the entire transcript.
    if (
      newestFirst === true &&
      (after === undefined || this.options.store.loadThreadContinuation !== undefined) &&
      (this.options.store.loadNewestStretch !== undefined || this.options.store.loadNewestThread !== undefined) &&
      this.options.store.loadChatUsage !== undefined &&
      canFastNote
    ) {
      const [overrides, chat] = await Promise.all([
        this.options.orchestrator.overrides(chatId),
        this.options.store.getChat(chatId),
      ])
      const subagent = chat === undefined ? undefined : subagentSummary(chat)
      if (this.options.store.loadNewestStretch !== undefined) {
        let currentTurn = this.options.orchestrator.activeTurn(chatId)
        let stretch = await this.options.store.loadNewestStretch(chatId, NEWEST_BYTES, MAX_STRETCH_BYTES, currentTurn?.turnId)
        // Read active state after loading so a settled turn cannot resurrect, and reload once
        // if a different turn started in flight so its opening events are included.
        let activeTurn = this.options.orchestrator.activeTurn(chatId)
        if (activeTurn !== undefined && activeTurn.turnId !== currentTurn?.turnId) {
          currentTurn = activeTurn
          stretch = await this.options.store.loadNewestStretch(chatId, NEWEST_BYTES, MAX_STRETCH_BYTES, currentTurn.turnId)
          activeTurn = this.options.orchestrator.activeTurn(chatId)
        }
        const { events, more: hasOlder, sync } = stretch
        const usage = hasOlder ? await this.options.store.loadChatUsage(chatId) : usageFrom(events)
        if (hasOlder) {
          if (this.options.noteUserImageRefs !== undefined && this.options.store.loadUserImageRefs !== undefined) {
            this.options.noteUserImageRefs(chatId, await this.options.store.loadUserImageRefs(chatId))
          } else {
            this.options.noteThread?.(chatId, events)
          }
        }
        activeTurn = this.options.orchestrator.activeTurn(chatId)
        return {
          type: 'snapshot',
          chatId,
          events: [...events],
          ...(hasOlder ? { older: true as const } : {}),
          sync,
          usage,
          ...(activeTurn === undefined ? {} : { activeTurn }),
          ...(Object.keys(overrides).length === 0 ? {} : { overrides }),
          ...(subagent === undefined ? {} : { subagent }),
        }
      }
      for (let limit = 200; ; limit *= 4) {
        const window = await this.options.store.loadNewestThread!(chatId, limit)
        const { events, more, sync } = window
        const activeTurn = this.options.orchestrator.activeTurn(chatId)
        const running = activeTurn === undefined ? -1 : events.findIndex((event) => 'turnId' in event && event.turnId === activeTurn.turnId)
        if (activeTurn !== undefined && running <= 0 && more) continue
        const start = stretchStart(events, events.length, NEWEST_BYTES, running < 0 ? events.length : running)
        if (start === 0 && more) continue
        const hasOlder = start > 0 || more
        const usage = more ? await this.options.store.loadChatUsage(chatId) : usageFrom(events)
        if (hasOlder) {
          if (this.options.noteUserImageRefs !== undefined && this.options.store.loadUserImageRefs !== undefined) {
            this.options.noteUserImageRefs(chatId, await this.options.store.loadUserImageRefs(chatId))
          } else if (!more) {
            this.options.noteThread?.(chatId, events)
          }
        }
        return {
          type: 'snapshot',
          chatId,
          events: start > 0 ? events.slice(start) : [...events],
          ...(hasOlder ? { older: true as const } : {}),
          sync,
          usage,
          ...(activeTurn === undefined ? {} : { activeTurn }),
          ...(Object.keys(overrides).length === 0 ? {} : { overrides }),
          ...(subagent === undefined ? {} : { subagent }),
        }
      }
    }
    const [{ events, sync, rewritten }, overrides, chat] = await Promise.all([
      this.options.store.loadThread(chatId, since),
      this.options.orchestrator.overrides(chatId),
      this.options.store.getChat(chatId),
    ])
    // From the events just read: a long thread is not cached, and a second read of it doubled the open.
    const usage = usageFrom(events)
    const activeTurn = this.options.orchestrator.activeTurn(chatId)
    const subagent = chat === undefined ? undefined : subagentSummary(chat)
    const ids = events.map((event) => event.id)
    const at = after === undefined ? -1 : ids.lastIndexOf(after)
    const base = from === undefined ? 0 : ids.indexOf(from)
    const continues = at >= 0 && base >= 0 && at - base + 1 === count && (since === undefined || rewritten !== undefined) &&
      (newestFirst === undefined || stretchSize(events, at + 1, events.length) <= MAX_STRETCH_BYTES)
    const held = continues ? at : -1
    const again = new Set(held < 0 ? [] : rewritten)
    const replaced = again.size === 0 ? [] : events.slice(base, held + 1).filter((event) => again.has(event.id))
    // The running turn comes whole: the client rebuilds its asks and its live state from it.
    const running = activeTurn === undefined ? -1 : events.findIndex((event) => 'turnId' in event && event.turnId === activeTurn.turnId)
    const start = held >= 0 || newestFirst === undefined ? 0 : stretchStart(events, events.length, NEWEST_BYTES, running < 0 ? events.length : running)
    // A reply that leaves part of the thread out cannot tell which pictures are the user's on its own.
    if (held >= 0 || start > 0) this.options.noteThread?.(chatId, events)
    return {
      type: 'snapshot',
      chatId,
      events: held >= 0 ? events.slice(held + 1) : start > 0 ? events.slice(start) : [...events],
      ...(held < 0 ? {} : { after }),
      ...(start > 0 || (held >= 0 && base > 0) ? { older: true as const } : {}),
      ...(replaced.length === 0 ? {} : { replaced }),
      sync,
      usage,
      ...(activeTurn === undefined ? {} : { activeTurn }),
      ...(Object.keys(overrides).length === 0 ? {} : { overrides }),
      ...(subagent === undefined ? {} : { subagent }),
    }
  }

  /**
   * The stretch of a thread right before `before`, the oldest event a client holds of a
   * thread it took newest first. A copy whose `before` the thread no longer holds is out of
   * date, so it gets the newest stretch again in a snapshot, which it takes in its place.
   */
  private async olderEvents(chatId: string, before: string): Promise<ServerMessage> {
    // A client that carries on from the stretch sent last shows how fast its link is. One
    // that asks from elsewhere, as after a drop, starts small again.
    const last = this.lastOlder.get(chatId)
    const bytes = last?.first === before ? nextOlderBytes(last.bytes, performance.now() - last.sentAt) : OLDER_START_BYTES
    const answer = await this.olderStretch(chatId, before, bytes)
    const first = answer.type === 'older_events' && answer.older === true ? answer.events[0]?.id : undefined
    if (first === undefined) this.lastOlder.delete(chatId)
    else setLru(this.lastOlder, chatId, { first, bytes, sentAt: performance.now() }, MAX_PACED_CHATS)
    return answer
  }

  private async olderStretch(chatId: string, before: string, bytes: number): Promise<ServerMessage> {
    if (this.options.store.loadBeforeStretch !== undefined) {
      const stretch = await this.options.store.loadBeforeStretch(chatId, before, bytes, MAX_STRETCH_BYTES)
      if (stretch === undefined) return this.snapshot(chatId, { newestFirst: true })
      return { type: 'older_events', chatId, before, events: [...stretch.events], ...(stretch.more ? { older: true as const } : {}) }
    }
    // Read back only as far as the stretch reaches: a window that holds its start holds
    // all it depends on, and a long thread is not read whole for every stretch.
    for (let limit = OLDER_WINDOW; ; limit *= 4) {
      const window = await this.options.store.loadEventsBefore(chatId, before, limit)
      if (window === undefined) return this.snapshot(chatId, { newestFirst: true })
      const { events, more } = window
      const start = stretchStart(events, events.length, bytes)
      if (start > 0 || !more) return { type: 'older_events', chatId, before, events: events.slice(start), ...(start > 0 ? { older: true as const } : {}) }
    }
  }

  private async runNotifyingExchange(chatId: string, run: () => Promise<void>): Promise<void> {
    const startedAt = Date.now()
    await run()
    this.announceFinished(chatId, startedAt)
  }

  private async nameNewChat(chatId: string, openingMessage: string): Promise<void> {
    // A primary-key read is intentional. `listChats` also resolves derived rows, far
    // more work than these two guards need.
    const chat = await this.options.store.getChat(chatId)
    if (chat?.title !== NEW_CHAT_TITLE || this.options.generateTitle === undefined) return

    const events = await this.options.store.loadEvents(chatId)
    // Manor's own wording for the model is nobody's opening message.
    const firstMessage = events.find((event) => event.type === 'user_message' && !isModelOnlyMessage(event))
    const title = await this.options.generateTitle(
      chatId,
      firstMessage?.type === 'user_message' ? splitUserMessage(firstMessage).visible : openingMessage,
    )
    if (title === NEW_CHAT_TITLE) return

    // A manual rename or deletion while the model was working always wins.
    const current = await this.options.store.getChat(chatId)
    if (current?.title !== NEW_CHAT_TITLE) return
    await this.options.store.setChatTitle(chatId, title)
    await this.options.broadcastDirectory()
  }
}
