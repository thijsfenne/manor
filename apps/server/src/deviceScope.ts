import type { ClientMessage, MessageSender, ServerMessage, ThreadEvent } from '@manor/contracts'
import type { InteractionBroker } from './interactionBroker.js'

/**
 * A socket from a paired device limited to one bot. It reaches that bot's DM and
 * nothing else: every frame it sends passes `scopeRefusal`, every frame the house would
 * send it passes `scopeOutbound`. Both are allowlists, so a message type added later
 * stays out of a limited device until someone decides it belongs there.
 */
export interface ScopedSocket {
  botId: string
  /** The bot's DM, the one chat this device may open. */
  chatId: string
  /** Who uses the device, as the bot hears it. */
  personName?: string
  /** Turns seen running in that chat: the only ones this device may stop. */
  turns: Set<string>
}

export const SCOPE_REFUSAL = 'This device may only talk to its one bot.'

/** Why a limited device may not send this frame, or undefined when it may. */
export function scopeRefusal(scope: ScopedSocket, message: ClientMessage): string | undefined {
  switch (message.type) {
    case 'ping':
    case 'register_push_token':
    case 'unregister_push_token':
    // A page title for a link in its own DM; the Mac reads only public pages.
    case 'get_link_titles':
      return undefined
    case 'stop':
      return scope.turns.has(message.turnId) ? undefined : SCOPE_REFUSAL
    case 'open_chat':
    case 'load_older':
    case 'send_message':
    case 'stop_background':
    case 'answer_user_input':
    case 'set_reaction':
    case 'get_dm_files':
    case 'find_in_chat':
      return message.chatId === scope.chatId ? undefined : SCOPE_REFUSAL
    default:
      return SCOPE_REFUSAL
  }
}

export const OWNER_ONLY_REFUSAL = 'Only the owner of this Manor can approve this.'
export const MAC_ONLY_REFUSAL = 'Answer this card on the Mac.'

/**
 * Why no paired phone, limited or not, may send this frame: the card approves something
 * that happens on the Mac. Phones hide its options, but an older build may not.
 * A secret card is not answered this way: the user may type its value on a phone.
 */
export function macOnlyRefusal(interactions: Pick<InteractionBroker, 'isDesktopOnly'>, message: ClientMessage): string | undefined {
  return message.type === 'answer_user_input' && interactions.isDesktopOnly(message.requestId) ? MAC_ONLY_REFUSAL : undefined
}

/** Why a limited device may not send this frame: allowing what its bot does is for the owner alone. */
export function ownerOnlyRefusal(interactions: Pick<InteractionBroker, 'isPermission'>, message: ClientMessage): string | undefined {
  return message.type === 'answer_user_input' && interactions.isPermission(message.requestId) ? OWNER_ONLY_REFUSAL : undefined
}

const pick = <T>(record: Record<string, T> | undefined, key: string): Record<string, T> | undefined =>
  record?.[key] === undefined ? undefined : { [key]: record[key] }

/**
 * A breadcrumb of the bot asking another bot names that bot, their private chat
 * and a preview of it. The device keeps the breadcrumb without them: dropping it would
 * change the event count a reconnect resumes from, and every reconnect would reload the DM.
 */
const withoutPeer = (event: ThreadEvent): ThreadEvent => {
  if (event.type !== 'bot_relay') return event
  const { preview: _preview, ...rest } = event
  return { ...rest, peerBotId: '', pairChatId: '' }
}

/**
 * A permission card is the owner's to answer. Marked `desktopOnly`, the device shows the
 * question without its options, as every phone does for a card only the Mac may answer.
 */
const forGuest = (event: ThreadEvent): ThreadEvent => event.type !== 'user_input_request' ? withoutPeer(event) : {
  ...event,
  questions: event.questions.map((question) => question.optionsOnly === true ? { ...question, desktopOnly: true } : question),
}

const noteTurn = (scope: ScopedSocket, turnId: string, running: boolean) => {
  if (running) scope.turns.add(turnId)
  else scope.turns.delete(turnId)
}

/**
 * What a limited device may see of a frame, or undefined when it sees none of it.
 * `direct` marks a reply to the device's own request: a notice is only ever that, since
 * a broadcast notice carries no chat and may speak about any of them.
 */
export function scopeOutbound(scope: ScopedSocket, message: ServerMessage, direct: boolean): ServerMessage | undefined {
  switch (message.type) {
    case 'ack':
    case 'heartbeat':
    case 'device_scope':
      return message
    case 'notice':
    case 'link_titles':
      return direct ? message : undefined
    case 'host_capabilities':
      // The version stays: a client that reads none takes this server for one too old to talk to.
      return { type: 'host_capabilities', externalBrowser: null, wire: message.wire }
    case 'roster':
      return { type: 'roster', bots: message.bots.filter((bot) => bot.id === scope.botId) }
    case 'directory': {
      const running = message.runningTurns?.[scope.chatId] ?? []
      for (const turnId of running) noteTurn(scope, turnId, true)
      const awaitingInput = pick(message.awaitingInput, scope.chatId)
      const runningTurns = pick(message.runningTurns, scope.chatId)
      const backgroundWork = pick(message.backgroundWork, scope.chatId)
      return {
        type: 'directory',
        projects: [],
        chats: message.chats.filter((chat) => chat.id === scope.chatId),
        workHandoffs: [],
        ...(awaitingInput === undefined ? {} : { awaitingInput }),
        ...(runningTurns === undefined ? {} : { runningTurns }),
        ...(message.backgroundChatIds === undefined ? {} : { backgroundChatIds: message.backgroundChatIds.filter((id) => id === scope.chatId) }),
        ...(backgroundWork === undefined ? {} : { backgroundWork }),
      }
    }
    case 'turn_state':
      if (message.chatId !== scope.chatId) return undefined
      noteTurn(scope, message.turnId, message.state === 'running')
      return message
    case 'snapshot':
      if (message.chatId !== scope.chatId) return undefined
      return {
        ...message,
        events: message.events.map(forGuest),
        ...(message.replaced === undefined ? {} : { replaced: message.replaced.map(forGuest) }),
      }
    case 'older_events':
      return message.chatId === scope.chatId ? { ...message, events: message.events.map(forGuest) } : undefined
    case 'event':
      return message.chatId === scope.chatId ? { ...message, event: forGuest(message.event) } : undefined
    case 'delta':
    case 'turn_background':
    case 'turn_status':
    case 'turn_context':
    case 'turn_runtime':
    case 'usage':
    case 'chat_overrides':
    case 'dm_files':
    case 'chat_find_results':
      return message.chatId === scope.chatId ? message : undefined
    default:
      return undefined
  }
}

/** What the server adds to a limited device's message: a line for the bot and a name for the transcript. */
export interface GuestMessage {
  /** The model-only line in front of the message, so the bot does not take its words for the owner's. */
  instruction: string
  sender: MessageSender
}

const ANONYMOUS_GUEST = 'Someone other than the user'
const GUEST_LINE = 'wrote this message on their own phone, which is paired to this chat only.'

const guestSender = (name: string | undefined): MessageSender => ({ name: name ?? 'Guest', guest: true })

export function guestMessage(scope: Pick<ScopedSocket, 'personName'>): GuestMessage {
  const who = scope.personName?.replace(/\s+/g, ' ').trim() || undefined
  return {
    instruction: `[Manor] ${who ?? ANONYMOUS_GUEST} ${GUEST_LINE} It is not from the user: answer ${who ?? 'them'}, not the user.\n\n`,
    sender: guestSender(who),
  }
}

/** Who sent a message stored before `sender` existed, read from the line `guestMessage` put in front of it. */
export function senderFromInstruction(instruction: string): MessageSender | undefined {
  const line = instruction.split('\n').find((candidate) => candidate.startsWith('[Manor] ') && candidate.includes(` ${GUEST_LINE}`))
  if (line === undefined) return undefined
  const who = line.slice('[Manor] '.length, line.indexOf(` ${GUEST_LINE}`))
  return guestSender(who === ANONYMOUS_GUEST ? undefined : who)
}
