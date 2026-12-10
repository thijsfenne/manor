import type {
  AgentStatus,
  BackgroundWait,
  ChatOverride,
  DocumentUpload,
  FileAttachment,
  ImageAttachment,
  LiveContext,
  MessageReply,
  InlineQuote,
  SessionMention,
  PageContextAttachment,
  ServerMessage,
  SubagentSummary,
  ThreadEvent,
  TurnRuntime,
  TurnState,
  Usage,
} from '@manor/contracts'
import {
  withOptimisticOverrides,
  type OptimisticChatOverride,
} from './optimisticOverrides'

/**
 * One streamed assistant message inside a live turn. A provider turn may contain
 * several of these around tool calls, and each becomes its own durable bubble.
 */
export interface LiveMessage {
  messageId: string
  text: string
}
/** A turn that exists on the wire until its durable turn_result lands. */
export interface LiveTurn {
  turnId: string
  agentId: string
  messages: LiveMessage[]
  state: TurnState
  /**
   * The server's clock when the turn started, which is what the elapsed timer
   * counts from. Client arrival time would restart the timer on every reconnect
   * and read "2s" for a turn that has been working for eight minutes.
   */
  startedAt: number
  /** The turn answered and only waits on background work it started. */
  background?: BackgroundWait
  /** A DM agent's own words for the work it does now; see `dmStatusLabel`. */
  status?: AgentStatus
  /** The CLI's context reading between requests, and whether it compacts right now. */
  context?: LiveContext
  /** What it runs on, known once its CLI has started. */
  runtime?: TurnRuntime
}

/**
 * A message the user just sent, on screen before the server has written it down.
 * It exists until the server's durable echo lands. Active DMs write immediately;
 * sequential room queues may keep this copy visible until their turn starts.
 */
export type PendingDocument = Pick<DocumentUpload, 'name' | 'mime'>

export interface PendingMessage {
  key: string
  text: string
  images: ImageAttachment[]
  /** Text files riding along, the same ones the bubble will show once it settles. */
  files: FileAttachment[]
  /** PDF and Word files the server is still reading; the settled bubble shows how far it got. */
  documents?: PendingDocument[]
  pageContexts: PageContextAttachment[]
  replyTo?: MessageReply
  quotes?: InlineQuote[]
  sessions?: SessionMention[]
}

export interface ThreadState {
  events: ThreadEvent[]
  usage: Record<string, Usage>
  /** Session-only model/effort pins per agent id, set from the composer. */
  overrides: Record<string, ChatOverride>
  /** Last complete override document received from the server. */
  overrideBase: Record<string, ChatOverride>
  /** Local echoes still waiting for their request answer, in click order. */
  optimisticOverrides: OptimisticChatOverride[]
  liveTurns: LiveTurn[]
  /** Sent, not yet durable. Dropped as soon as the real event arrives. */
  pending: PendingMessage[]
  /** False until the first snapshot lands, so the UI can tell empty from unknown. */
  hasSnapshot: boolean
  /**
   * A fresh snapshot has been asked for while this thread is already on screen, which
   * happens when a reconnect re-reads a thread nobody dropped. What is here stays
   * visible — it is still the last truth anyone had — but a snapshot is the whole truth
   * for a chat and clears `pending` when it lands, so anything sent in the meantime
   * would lose its bubble until the turn writes the message down. The one flag both
   * halves read, marked exactly like `askRepoFile` and `askVaultFile` mark theirs.
   */
  refreshing: boolean
  /**
   * A child thread's own stored row from its snapshot. The sidebar's recent list is
   * fresher while it carries the child; this describes one it no longer does.
   */
  subagent?: SubagentSummary
  /**
   * The thread came newest first and its earlier stretches are still on their way
   * (`load_older`), so `events` start partway in until the last of them lands.
   */
  older?: true
  /** Rewrites of events before the first one held, heard while their stretch was on its way. */
  rewrites?: ThreadEvent[]
}

export const emptyThread: ThreadState = {
  events: [],
  usage: {},
  overrides: {},
  overrideBase: {},
  optimisticOverrides: [],
  liveTurns: [],
  pending: [],
  hasSnapshot: false,
  refreshing: false,
}

/** Everything that carries a chatId and changes exactly one thread. */
export type ThreadMessage = Extract<ServerMessage, { type: 'event' | 'delta' | 'turn_state' | 'turn_background' | 'turn_status' | 'turn_context' | 'turn_runtime' | 'usage' | 'chat_overrides' }>

/** Drops the oldest optimistic copy of a text, and only that one. */
function withoutPending(pending: PendingMessage[], text: string): PendingMessage[] {
  const at = pending.findIndex((message) => message.text === text)
  return at === -1 ? pending : [...pending.slice(0, at), ...pending.slice(at + 1)]
}

// Like the durable row projection, this index follows the immutable event array.
// Live deltas reuse it; single-event appends chain a lightweight immutable overlay
// (up to MAX_OVERLAY_DEPTH hops before compacting) so every incoming event avoids
// rescanning a 10,000-event transcript while keeping previous snapshots untouched.
const MAX_OVERLAY_DEPTH = 64

type DurableIndex =
  | {
      kind: 'base'
      depth: 0
      byId: Map<string, number>
      ended: Set<string>
      messages: Map<string, Set<string>>
    }
  | {
      kind: 'overlay'
      depth: number
      parent: DurableIndex
      event: ThreadEvent
      index: number
    }

const durableIndexCache = new WeakMap<ThreadEvent[], DurableIndex>()

const endsTurn = (event: ThreadEvent): string | undefined => {
  if (event.type === 'turn_result') return event.turnId
  if (event.type === 'system_note' && event.turnId !== undefined && event.kind !== 'info') return event.turnId
  if (event.type === 'agent_message' && event.messageId === undefined) return event.turnId
  return undefined
}

function durableIndex(events: ThreadEvent[]): DurableIndex {
  const cached = durableIndexCache.get(events)
  if (cached !== undefined) return cached
  const byId = new Map<string, number>()
  const ended = new Set<string>()
  const messages = new Map<string, Set<string>>()
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]!
    byId.set(event.id, i)
    const endedTurnId = endsTurn(event)
    if (endedTurnId !== undefined) ended.add(endedTurnId)
    else if (event.type === 'agent_message' && event.messageId !== undefined) {
      let ids = messages.get(event.turnId)
      if (ids === undefined) {
        ids = new Set()
        messages.set(event.turnId, ids)
      }
      ids.add(event.messageId)
    }
  }
  const index: DurableIndex = { kind: 'base', depth: 0, byId, ended, messages }
  durableIndexCache.set(events, index)
  return index
}

function indexEventAppend(previous: ThreadEvent[], next: ThreadEvent[], event: ThreadEvent): void {
  const prevIndex = durableIndexCache.get(previous)
  if (prevIndex === undefined || prevIndex.depth >= MAX_OVERLAY_DEPTH) return
  durableIndexCache.set(next, {
    kind: 'overlay',
    depth: prevIndex.depth + 1,
    parent: prevIndex,
    event,
    index: previous.length,
  })
}

function eventIndexOf(events: ThreadEvent[], eventId: string): number {
  let cursor: DurableIndex = durableIndex(events)
  while (cursor.kind === 'overlay') {
    if (cursor.event.id === eventId) return cursor.index
    cursor = cursor.parent
  }
  return cursor.byId.get(eventId) ?? -1
}

/** A completed turn must never grow a streamed bubble again. */
export const hasDurableResult = (events: ThreadEvent[], turnId: string): boolean => {
  let cursor: DurableIndex = durableIndex(events)
  while (cursor.kind === 'overlay') {
    if (endsTurn(cursor.event) === turnId) return true
    cursor = cursor.parent
  }
  return cursor.ended.has(turnId)
}

/**
 * The questions this turn asked that still hold it, from the durable record. What a
 * reload has instead of the socket traffic it missed, so a chat that was waiting on
 * The user before the window closed is still waiting on the user after it opens. A steering
 * message to the turn means the user wrote instead of answering: the server stops letting
 * the questions asked before it hold the turn (`supersede`), and the next directory
 * says what still waits.
 */
export function unansweredAsks(events: ThreadEvent[], turnId: string): string[] {
  const answered = new Set(answeredAsks(events))
  let open: string[] = []
  for (const event of events) {
    if (event.type === 'user_input_request' && event.turnId === turnId && !answered.has(event.requestId)) open.push(event.requestId)
    else if (event.type === 'user_message' && event.steersTurnId === turnId) open = []
  }
  return open
}

export function answeredAsks(events: ThreadEvent[]): string[] {
  return events.filter((event) => event.type === 'user_input_response').map((event) => event.requestId)
}

export const hasDurableMessage = (events: ThreadEvent[], turnId: string, messageId: string): boolean => {
  let cursor: DurableIndex = durableIndex(events)
  while (cursor.kind === 'overlay') {
    if (
      cursor.event.type === 'agent_message' &&
      cursor.event.turnId === turnId &&
      cursor.event.messageId === messageId
    ) return true
    cursor = cursor.parent
  }
  return cursor.messages.get(turnId)?.has(messageId) === true
}

const EVENT_NUMBER = /^evt_(\d+)$/

/** Whether `event` comes before `other` in their thread: by the Mac's ids, which rise within a chat, else by time. */
export function comesBefore(event: ThreadEvent, other: ThreadEvent): boolean {
  const left = EVENT_NUMBER.exec(event.id)?.[1]
  const right = EVENT_NUMBER.exec(other.id)?.[1]
  return left !== undefined && right !== undefined ? Number(left) < Number(right) : event.ts < other.ts
}

/** An event a thread taken newest first does not hold yet, because it lies before the first one it does. */
export function beforeHeld(thread: Pick<ThreadState, 'events' | 'older'>, event: ThreadEvent): boolean {
  const first = thread.events[0]
  return thread.older === true && first !== undefined && comesBefore(event, first)
}

/** One chat's transcript. Chat routing happens above this; here the chat is a given. */
export function reduceThread(state: ThreadState, msg: ThreadMessage, now: number): ThreadState {
  switch (msg.type) {
    case 'event': {
      const event = msg.event
      const existing = eventIndexOf(state.events, event.id)
      if (existing !== -1) {
        const current = state.events[existing]
        // A reaction lands, changes or goes as a patched copy of the message it sits on.
        if ((current?.type === 'user_message' && event.type === 'user_message' &&
          (current.dispatchState !== event.dispatchState || current.reaction?.emoji !== event.reaction?.emoji)) ||
          (current?.type === 'agent_message' && event.type === 'agent_message' && current.reaction?.emoji !== event.reaction?.emoji)) {
          const events = [...state.events]
          events[existing] = event
          return { ...state, events }
        }
        // A turn closes before its memory judgment and daily-log lines exist; both
        // arrive later as a patched copy of its result.
        if (current?.type === 'turn_result' && event.type === 'turn_result' &&
          (JSON.stringify(current.memoryChanges) !== JSON.stringify(event.memoryChanges) ||
            JSON.stringify(current.memoryTrace) !== JSON.stringify(event.memoryTrace))) {
          const events = [...state.events]
          events[existing] = event
          return { ...state, events }
        }
        if (
          current === undefined ||
          current.type !== 'system_note' ||
          event.type !== 'system_note' ||
          // An undone memory write keeps its words; only its mark changes.
          (current.kind === event.kind && current.text === event.text &&
            current.projectFileWrite?.undone === event.projectFileWrite?.undone)
        ) return state
        const events = [...state.events]
        events[existing] = event
        return { ...state, events }
      }
      // A rewrite of an event whose stretch is still on its way waits for it, rather than
      // landing at the end of the thread.
      if (beforeHeld(state, event)) {
        return { ...state, rewrites: [...(state.rewrites ?? []).filter((known) => known.id !== event.id), event] }
      }
      const events = [...state.events, event]
      indexEventAppend(state.events, events, event)
      // The durable message is the same message: the optimistic copy goes the moment
      // it lands, matched on text and oldest first, so no send is ever shown twice.
      const pending =
        event.type === 'user_message' ? withoutPending(state.pending, event.text) : state.pending
      const liveTurns = (() => {
        if (event.type === 'turn_result') {
          return state.liveTurns.filter((turn) => turn.turnId !== event.turnId)
        }
        if (event.type !== 'agent_message') return state.liveTurns
        if (event.messageId === undefined) {
          return state.liveTurns.filter((turn) => turn.turnId !== event.turnId)
        }
        return state.liveTurns.map((turn) =>
          turn.turnId === event.turnId
            ? { ...turn, messages: turn.messages.filter((message) => message.messageId !== event.messageId) }
            : turn,
        )
      })()
      return { ...state, events, liveTurns, pending }
    }

    case 'delta': {
      if (
        hasDurableResult(state.events, msg.turnId) ||
        hasDurableMessage(state.events, msg.turnId, msg.messageId)
      ) return state
      const known = state.liveTurns.some((turn) => turn.turnId === msg.turnId)
      if (!known) {
        // A delta can outrun its turn_state; treat it as the start of the turn.
        const turn: LiveTurn = {
          turnId: msg.turnId,
          agentId: msg.agentId,
          messages: [{ messageId: msg.messageId, text: msg.text }],
          state: 'running',
          startedAt: now,
        }
        return { ...state, liveTurns: [...state.liveTurns, turn] }
      }
      return {
        ...state,
        liveTurns: state.liveTurns.map((turn) => {
          if (turn.turnId !== msg.turnId) return turn
          const hasMessage = turn.messages.some((message) => message.messageId === msg.messageId)
          return {
            ...turn,
            messages: hasMessage
              ? turn.messages.map((message) =>
                  message.messageId === msg.messageId ? { ...message, text: message.text + msg.text } : message,
                )
              : [...turn.messages, { messageId: msg.messageId, text: msg.text }],
          }
        }),
      }
    }

    case 'turn_state': {
      if (msg.state === 'running') {
        if (hasDurableResult(state.events, msg.turnId)) return state
        const known = state.liveTurns.some((turn) => turn.turnId === msg.turnId)
        if (known) {
          // A turn opened by an early delta learns its real start time here.
          return {
            ...state,
            liveTurns: state.liveTurns.map((turn) =>
              turn.turnId === msg.turnId
                ? {
                    ...turn,
                    state: 'running',
                    startedAt: msg.startedAt ?? turn.startedAt,
                    ...(msg.reset === true ? { messages: [] } : {}),
                  }
                : turn,
            ),
          }
        }
        const turn: LiveTurn = {
          turnId: msg.turnId,
          agentId: msg.agentId,
          messages: [],
          state: 'running',
          // The server's start time when it sent one; arrival time is the fallback
          // for a delta that outran its turn_state.
          startedAt: msg.startedAt ?? now,
        }
        return { ...state, liveTurns: [...state.liveTurns, turn] }
      }
      // Terminal states only keep unpersisted partial messages on screen. Completed
      // messages already live in events, so an empty live shell can go.
      const liveTurns = state.liveTurns
        .map((turn) => (turn.turnId === msg.turnId ? { ...turn, state: msg.state } : turn))
        .filter((turn) => turn.turnId !== msg.turnId || turn.messages.length > 0)
      return { ...state, liveTurns }
    }

    case 'turn_background': {
      const waiting = msg.agents + msg.commands > 0
      if (!state.liveTurns.some((turn) => turn.turnId === msg.turnId && (waiting || turn.background !== undefined))) return state
      return {
        ...state,
        liveTurns: state.liveTurns.map((turn) => {
          if (turn.turnId !== msg.turnId) return turn
          if (waiting) return { ...turn, background: { agents: msg.agents, commands: msg.commands } }
          const { background: _ended, ...rest } = turn
          return rest
        }),
      }
    }

    case 'turn_status': {
      const { status } = msg
      if (!state.liveTurns.some((turn) => turn.turnId === msg.turnId && (status !== undefined || turn.status !== undefined))) return state
      return {
        ...state,
        liveTurns: state.liveTurns.map((turn) => {
          if (turn.turnId !== msg.turnId) return turn
          if (status !== undefined) return { ...turn, status }
          const { status: _dropped, ...rest } = turn
          return rest
        }),
      }
    }

    case 'turn_context': {
      // Only a turn still on screen takes a reading; one that already ended has its result.
      const at = state.liveTurns.findIndex((turn) => turn.turnId === msg.turnId)
      if (at === -1 || hasDurableResult(state.events, msg.turnId)) return state
      const liveTurns = [...state.liveTurns]
      liveTurns[at] = { ...liveTurns[at]!, context: msg.context }
      return { ...state, liveTurns }
    }

    case 'turn_runtime':
      if (!state.liveTurns.some((turn) => turn.turnId === msg.turnId)) return state
      return { ...state, liveTurns: state.liveTurns.map((turn) => turn.turnId === msg.turnId ? { ...turn, runtime: msg.runtime } : turn) }

    case 'usage':
      return { ...state, usage: msg.perAgent }

    case 'chat_overrides':
      return {
        ...state,
        overrideBase: msg.perAgent,
        overrides: withOptimisticOverrides(msg.perAgent, state.optimisticOverrides),
      }
  }
}
