import { plainNotificationText, plainPreview } from '@manor/client-runtime/plain-preview'
import { COMPLETION_NOTICE_FLOOR_MS, type BotConfig, type Chat, type ThreadEvent, type UserInputQuestion } from '@manor/contracts'
import { z } from 'zod/v4'
import { newestEvents } from './chatTail.js'
import { NEW_CHAT_TITLE } from './chatTitle.js'
import type { DesktopPresence } from './desktopPresence.js'
import type { Store } from './store.js'

export const PUSH_NOTICE_FLOOR_MS = COMPLETION_NOTICE_FLOOR_MS
const PUSH_BATCH_SIZE = 100
const PUSH_PREVIEW_LINES = 3
const PUSH_PREVIEW_CHARS = 240
const RECEIPT_DELAY_MS = 15 * 60_000
const SEND_URL = 'https://exp.host/--/api/v2/push/send'
const RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts'

const PushResultSchema = z.object({
  data: z.array(z.discriminatedUnion('status', [
    z.object({ status: z.literal('ok'), id: z.string() }),
    z.object({
      status: z.literal('error'),
      message: z.string(),
      details: z.object({ error: z.string().optional() }).optional(),
    }),
  ])),
})

const ReceiptResultSchema = z.object({
  data: z.record(z.string(), z.discriminatedUnion('status', [
    z.object({ status: z.literal('ok') }),
    z.object({
      status: z.literal('error'),
      message: z.string().optional(),
      details: z.object({ error: z.string().optional() }).optional(),
    }),
  ])),
})

type Fetch = typeof fetch
type Schedule = (run: () => void, delay: number) => void

export interface PushNotifierOptions {
  store: Store
  bots: () => readonly BotConfig[]
  fetch?: Fetch
  now?: () => number
  schedule?: Schedule
  /** While the Mac reports the user at it, the desktop banner is enough and the phone stays quiet. */
  presence?: Pick<DesktopPresence, 'status'>
  /** One line per push decision, sent or held back; the trace for checking it on a real phone. */
  log?: (line: string) => void
  /**
   * The bot a push address's device is limited to, undefined for the owner's devices.
   * A limited device hears only about that bot's DM, and the Mac's presence does not
   * hold it back: the owner sitting at the Mac says nothing about the person holding it.
   */
  limitOf?: (token: string) => string | undefined
}

export interface PushNotifier {
  /**
   * `alert` skips the completion floor: a one-time routine's result is news however
   * quickly it came, because nobody watched it start.
   */
  notifyChatFinished(chatId: string, startedAt: number, options?: { alert?: boolean }): Promise<void>
  /**
   * A persona is blocked on the user: an ask card or a permission card. No floor, since
   * the turn cannot go on without them, however quickly it got there.
   */
  notifyAwaitingInput(chatId: string, botId: string, questions: readonly UserInputQuestion[]): Promise<void>
  /** A host problem with no chat behind it; tapping it opens Manor on its home. */
  notifyHost(title: string, body: string): Promise<void>
}

interface PushNotice {
  chatId?: string
  title: string
  body: string
  /**
   * The persona the notice speaks for, when the title is her name. The phone's
   * notification extension draws it as a message from her, with her face.
   */
  sender?: { botId: string; name: string }
}

/**
 * Server-owned native completion notices.
 *
 * Unlike the desktop banner, a push cannot depend on a renderer having witnessed
 * the start: the phone may be suspended or closed, which is exactly when it needs
 * the server to speak. The shared rules remain the same — one completed exchange,
 * no settled chat, and no fast answer that was over before the user could leave it.
 */
export function createPushNotifier(options: PushNotifierOptions): PushNotifier {
  const request = options.fetch ?? fetch
  const now = options.now ?? Date.now
  const schedule = options.schedule ?? ((run, delay) => {
    const timer = setTimeout(run, delay)
    timer.unref?.()
  })
  const report = (error: unknown) => console.warn('manor: mobile push failed', error)
  const log = options.log ?? ((line: string) => console.info(line))

  /**
   * The gate every phone push passes: once before the transcript is read, so a quiet
   * Mac costs nothing, and once more just before the request, because the Mac can start
   * reporting while the notice loads. Held back only on a fresh `active` report; never
   * reported, away and stale all send, so the phone is the default and the Mac has to
   * keep earning the silence. The final pass logs the decision before Expo is asked, so
   * a failed request still leaves its line.
   */
  const allowed = (kind: string, target: string, devices: number, final: boolean): boolean => {
    const status = options.presence?.status() ?? { active: false, why: 'never reported' as const }
    const base = `[manor] push kind=${kind} ${target} devices=${devices}`
    if (status.active) {
      log(`${base} skipped: mac active, last beat ${Math.round(status.ageMs / 1000)}s ago`)
      return false
    }
    if (final) log(`${base} sending: mac ${status.why}`)
    return true
  }

  const remove = async (token: string) => {
    try {
      await options.store.deletePushToken(token)
    } catch (error) {
      report(error)
    }
  }

  const receipts = async (tickets: Map<string, string>) => {
    const response = await request(RECEIPTS_URL, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [...tickets.keys()] }),
    })
    if (!response.ok) throw new Error(`Expo receipts answered ${response.status}`)
    const result = ReceiptResultSchema.parse(await response.json())
    for (const [id, receipt] of Object.entries(result.data)) {
      if (receipt.status === 'error' && receipt.details?.error === 'DeviceNotRegistered') {
        const token = tickets.get(id)
        if (token !== undefined) await remove(token)
      } else if (receipt.status === 'error') {
        report(new Error(receipt.message ?? receipt.details?.error ?? 'Expo rejected a push receipt'))
      }
    }
  }

  /** The owner's addresses and the limited ones that may hear about this chat (none without one). */
  const audience = async (tokens: readonly string[], chatId: string | undefined) => {
    const owner: string[] = []
    const guests: string[] = []
    let chat: Awaited<ReturnType<Store['getChat']>> | null = null
    for (const token of tokens) {
      const botId = options.limitOf?.(token)
      if (botId === undefined) { owner.push(token); continue }
      if (chatId === undefined) continue
      chat ??= await options.store.getChat(chatId)
      if (chat?.kind === 'dm' && chat.memberIds[0] === botId) guests.push(token)
    }
    return { owner, guests }
  }

  /**
   * Both of `allowed`'s passes for one notice: the owner's addresses wait on the Mac,
   * the limited ones only on their chat. Undefined when nobody is left to tell.
   */
  const recipients = async (kind: string, chatId: string | undefined, load: () => Promise<PushNotice | null>, ownerOnly = false) => {
    const tokens = await options.store.listPushTokens()
    // Until a phone opts in, completion adds no transcript read to every turn.
    if (tokens.length === 0) return
    const target = `chat=${chatId ?? '-'}`
    const { owner, guests } = await audience(tokens, ownerOnly ? undefined : chatId)
    const ownerFirst = owner.length > 0 && allowed(kind, target, owner.length, false)
    if (!ownerFirst && guests.length === 0) return
    const notice = await load()
    if (notice === null) return
    const to = [...(ownerFirst && allowed(kind, target, owner.length, true) ? owner : []), ...guests]
    if (guests.length > 0) log(`[manor] push kind=${kind} ${target} limited devices=${guests.length} sending`)
    if (to.length > 0) await deliver(notice, to)
  }

  const deliver = async (notice: PushNotice, tokens: readonly string[]) => {
    for (let at = 0; at < tokens.length; at += PUSH_BATCH_SIZE) {
      const batch = tokens.slice(at, at + PUSH_BATCH_SIZE)
      const response = await request(SEND_URL, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(batch.map((token) => ({
          to: token,
          sound: 'default',
          title: plainPreview(notice.title) || notice.title,
          body: notice.body,
          data: {
            ...(notice.chatId === undefined ? {} : { chatId: notice.chatId }),
            ...(notice.sender === undefined ? {} : { botId: notice.sender.botId, sender: plainPreview(notice.sender.name) || notice.sender.name }),
          },
          threadId: notice.chatId,
          // Lets the iOS extension rewrite the notice as a message from the persona.
          ...(notice.sender === undefined ? {} : { mutableContent: true }),
        }))),
      })
      if (!response.ok) throw new Error(`Expo push answered ${response.status}`)
      const result = PushResultSchema.parse(await response.json())
      const pending = new Map<string, string>()
      for (const [index, ticket] of result.data.entries()) {
        const token = batch[index]
        if (token === undefined) continue
        if (ticket.status === 'ok') pending.set(ticket.id, token)
        else if (ticket.details?.error === 'DeviceNotRegistered') await remove(token)
        else report(new Error(ticket.message))
      }
      if (pending.size > 0) {
        schedule(() => {
          void receipts(pending).catch(report)
        }, RECEIPT_DELAY_MS)
      }
    }
  }

  return {
    async notifyChatFinished(chatId, startedAt, finish) {
      if (finish?.alert !== true && now() - startedAt < PUSH_NOTICE_FLOOR_MS) return
      await recipients('chat-finished', chatId, () => completionNotice(options.store, options.bots(), chatId, startedAt))
    },
    async notifyAwaitingInput(chatId, botId, questions) {
      await recipients('awaiting-input', chatId, () => awaitingInputNotice(options.store, options.bots(), chatId, botId, questions),
        // Only the owner may approve, so a limited phone is not told that something waits.
        questions.some((question) => question.optionsOnly === true))
    },
    async notifyHost(title, body) {
      await recipients('host-notice', undefined, () => Promise.resolve({ title, body }))
    },
  }
}

/**
 * Who is waiting and on what, for a card that blocks a turn. The same rooms stay quiet
 * as for a finished turn: a settled chat and a side chat. A permission card reads as a
 * request for approval, because Allow or Deny is the whole answer.
 */
export async function awaitingInputNotice(
  store: Store,
  bots: readonly BotConfig[],
  chatId: string,
  botId: string,
  questions: readonly UserInputQuestion[],
): Promise<PushNotice | null> {
  const chat = await store.getChat(chatId)
  const first = questions[0]
  if (chat === undefined || first === undefined || chat.kind === 'side' || chat.settledAt !== null) return null
  const bot = bots.find((candidate) => candidate.id === botId)
  const name = bot?.name ?? 'Manor'
  const sender = speakerIsPlace(chat) && bot !== undefined ? { sender: { botId: bot.id, name: bot.name } } : {}
  // Only that one waits: what it is for stays on the card.
  if (first.secret !== undefined) return { chatId, title: speakerIsPlace(chat) ? name : chat.title, body: 'A secret request is waiting', ...sender }
  const verb = first.optionsOnly === true ? 'is waiting for your approval' : 'asks'
  const ask = pushPreview(first.question)
  // A child's question is answered in the chat that started it, so the notice opens there.
  if (chat.kind === 'subagent') {
    let root = chat
    while (root.kind === 'subagent' && root.parentChatId !== null) {
      const parent = await store.getChat(root.parentChatId)
      if (parent === undefined) return null
      root = parent
    }
    return root.settledAt !== null ? null : { chatId: root.id, title: root.title, body: `${chat.title} ${verb}: ${ask}` }
  }
  return speakerIsPlace(chat)
    ? { chatId, title: name, body: `${verb[0]!.toUpperCase()}${verb.slice(1)}: ${ask}`, ...sender }
    : { chatId, title: chat.title, body: `${name} ${verb}: ${ask}` }
}

/** A dm, or a chat still without a real title, is named by who speaks rather than where. */
const speakerIsPlace = (chat: Chat) =>
  chat.kind === 'dm' || (chat.kind !== 'run' && (chat.title.trim() === '' || chat.title === NEW_CHAT_TITLE))

/** The latest speaker and enough of their answer to judge whether to open Manor. */
export async function completionNotice(
  store: Store,
  bots: readonly BotConfig[],
  chatId: string,
  startedAt: number,
): Promise<PushNotice | null> {
  const chat = await store.getChat(chatId)
  if (chat === undefined || chat.kind === 'side' || chat.settledAt !== null) return null

  const events = await newestEvents(store, chatId, (newest) => newest[0] !== undefined && newest[0].ts < startedAt)
  const result = events.filter((event) => event.type === 'turn_result' && event.ts >= startedAt).at(-1)
  if (result?.type === 'turn_result' && (result.routineOutcome === 'quiet' || result.quiet === true)) return null
  const latest = latestReply(events, startedAt)
  const botOf = (botId: string | undefined) =>
    botId === undefined ? undefined : bots.find((bot) => bot.id === botId)
  const speaker = botOf(latest?.botId) ?? (chat.kind === 'dm' ? botOf(chat.memberIds[0]) : undefined)
  const name = speaker?.name ?? 'Manor'
  const preview = latest === undefined
    ? chat.kind === 'run' ? 'Tap to open the result.' : 'The turn has ended.'
    : pushPreview(latest.text)
  if (!speakerIsPlace(chat)) return { chatId, title: chat.title, body: `${name}: ${preview}` }
  return { chatId, title: name, body: preview, ...(speaker === undefined ? {} : { sender: { botId: speaker.id, name: speaker.name } }) }
}

/** Push providers render plain text, Markdown included; keep at most three lines of words and 240 chars. */
export function pushPreview(text: string): string {
  // Flattening reads a bounded window, so a very long reply cannot stall the server.
  const window = PUSH_PREVIEW_CHARS * 4
  const lines = plainNotificationText(text.slice(0, window)).split('\n')
  const selected = lines.slice(0, PUSH_PREVIEW_LINES).join('\n')
  if (selected === '') return 'Replied.'
  const truncated = lines.length > PUSH_PREVIEW_LINES || selected.length > PUSH_PREVIEW_CHARS || text.length > window
  if (!truncated) return selected
  return `${selected.slice(0, PUSH_PREVIEW_CHARS - 1).trimEnd()}…`
}

function latestReply(events: readonly ThreadEvent[], startedAt: number) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.ts !== undefined && event.ts < startedAt) break
    if (event?.type === 'bot_message') return event
  }
  return undefined
}
