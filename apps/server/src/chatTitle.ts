import { CHAT_TITLE_DEFAULTS, driverForModel, isAttendedOnly, type AgentConfig, type Driver, type HouseSettings } from '@manor/contracts'
import { INFRASTRUCTURE_COLOR } from './agents.js'
import type { SideAttempt } from './sideAttempts.js'

export const NEW_CHAT_TITLE = 'New chat'
/** Second choice when the model from Settings cannot answer. */
export const CHAT_TITLE_FALLBACK_MODEL = 'gpt-6-luna'
const TITLE_LIMIT = 64
const WORD_LIMIT = 8

const TITLE_CHARACTER = [
  'Name a chat from its opening user message.',
  'Return only a short subject in the same language as the user.',
  'Use sentence case and three to seven words.',
  'Do not add quotes, labels, markdown, or terminal punctuation.',
].join(' ')

const titleAgent = ({ runtime, model, effort = 'low' }: SideAttempt): AgentConfig => ({
  id: 'manor-title-writer',
  name: 'Title writer',
  color: INFRASTRUCTURE_COLOR,
  character: TITLE_CHARACTER,
  driver: runtime,
  model,
  allowedTools: [],
  mcpServers: [],
  effort,
  memoryScope: false,
  // No role: this one never reaches a screen, and a job title is only for a screen.
  role: '',
  description: 'Invisible infrastructure for sidebar titles.',
  isCos: false,
})

export type GenerateChatTitle = (chatId: string, openingMessage: string) => Promise<string>

export type ChatTitlePick = Pick<HouseSettings, 'chatTitleModel' | 'chatTitleEffort' | 'disabledModels'>

/**
 * What names a chat, in order: the model from Settings, then Luna, then the default
 * when the pick was on another provider, so a Claude sign-in still stands in for it.
 * No model comes twice. A pick that is turned off, unknown or may not run in the
 * background is left out, and so is the default when it is turned off.
 *
 * Models go by full id, never by a CLI alias: an unresolvable name is silently swapped
 * for the session default, which would quietly name chats with Opus.
 */
export function chatTitleAttempts(
  { chatTitleModel, chatTitleEffort, disabledModels }: ChatTitlePick,
  driverOf: (runtime: AgentConfig['driver']) => Driver | undefined,
): SideAttempt[] {
  const isOn = (model: string) => !disabledModels.includes(model)
  const model = chatTitleModel ?? CHAT_TITLE_DEFAULTS.model
  const runtime = driverForModel(model)
  const standIn = driverForModel(CHAT_TITLE_DEFAULTS.model)
  const runs: (Pick<SideAttempt, 'model' | 'effort'> & { runtime: AgentConfig['driver'] | undefined })[] = [
    ...(isOn(model) ? [{ runtime, model, effort: chatTitleEffort ?? CHAT_TITLE_DEFAULTS.effort }] : []),
    { runtime: 'codex', model: CHAT_TITLE_FALLBACK_MODEL, effort: 'medium' },
    ...(runtime !== standIn && isOn(CHAT_TITLE_DEFAULTS.model) ? [{ runtime: standIn, ...CHAT_TITLE_DEFAULTS }] : []),
  ]
  return runs.flatMap(({ runtime, ...run }, index) => {
    if (runtime === undefined || isAttendedOnly(runtime) || runs.findIndex((other) => other.model === run.model) !== index) return []
    const driver = driverOf(runtime)
    return driver === undefined ? [] : [{ ...run, runtime, driver }]
  })
}

interface ChatTitleGeneratorOptions {
  /**
   * Tried in order until one returns text. Every kind of unavailability the CLIs
   * express (a weekly cap, an overloaded provider, a missing binary, the idle
   * timeout) arrives here as a thrown error or an error event, so the list needs no
   * separate health check to know it should move on.
   */
  /** Walked on every run; `liveAttempts` hands a list that follows what is signed in. */
  attempts: Iterable<SideAttempt>
  ensureScratchDir: (threadId: string) => Promise<string>
  onError?: (error: unknown, attempt: SideAttempt) => void
}

/** Generates one disposable title turn through the normal runtime interface. */
export function createChatTitleGenerator({
  attempts,
  ensureScratchDir,
  onError,
}: ChatTitleGeneratorOptions): GenerateChatTitle {
  return async (chatId, openingMessage) => {
    const fallback = fallbackChatTitle(openingMessage)
    for (const attempt of attempts) {
      try {
        return await runTitleTurn(attempt, chatId, openingMessage, fallback, ensureScratchDir)
      } catch (error) {
        onError?.(error, attempt)
      }
    }
    return fallback
  }
}

async function runTitleTurn(
  attempt: SideAttempt,
  chatId: string,
  openingMessage: string,
  fallback: string,
  ensureScratchDir: (threadId: string) => Promise<string>,
): Promise<string> {
  const threadId = `title_${chatId}`
  const cwd = await ensureScratchDir(threadId)
  const handle = attempt.driver.startTurn({
    agent: titleAgent(attempt),
    threadId,
    cwd,
    // Naming a chat never touches the project's folders, whatever it has linked.
    repoPaths: [],
    catchUp: [
      {
        id: 'evt_000001',
        ts: Date.now(),
        type: 'user_message',
        text: openingMessage,
        mentions: [],
      },
    ],
    isFullCatchUp: true,
    infrastructure: true,
    promptCaching: 'off',
  })

  let streamed = ''
  let result = ''
  let failure: string | undefined
  for await (const event of handle.events) {
    if (event.type === 'delta') streamed += event.text
    else if (event.type === 'result') result = event.text
    else if (event.type === 'error') failure ??= event.message
  }
  // A silent empty answer is treated as failure too, so an unavailable provider that
  // exits cleanly hands the naming to the next attempt instead of to the fallback.
  const raw = result || streamed
  if (raw.trim().length === 0) throw new Error(failure ?? 'the title turn returned nothing')
  return cleanChatTitle(raw, fallback)
}

/** Mock mode still exercises the rename without spending subscription cap. */
export const generateFallbackChatTitle: GenerateChatTitle = (_chatId, openingMessage) =>
  Promise.resolve(fallbackChatTitle(openingMessage))

export function cleanChatTitle(raw: string, fallback: string): string {
  const line = raw
    .split('\n')
    .map((part) => part.trim())
    .find((part) => part.length > 0)
  if (line === undefined) return fallback

  const cleaned = line
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*]\s+/, '')
    .replace(/^(?:chat\s+)?title\s*[:\-]\s*/i, '')
    .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '')
    .replace(/[.!?:;,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  return limitTitle(cleaned).title || fallback
}

/** Words a title may not end on, English and Dutch: they open a phrase the cut took away. */
const JOINING_WORDS = new Set([
  'and', 'or', 'the', 'a', 'to', 'of', 'with', 'for', 'in', 'on',
  'en', 'de', 'het', 'een', 'met', 'voor', 'van',
])
const TRAILING_PUNCTUATION = /[\s.,;:!?\-–—()[\]{}"'`“”‘’]+$/

/**
 * The title for a chat whose naming failed: the opening message. A message that fits
 * is the title as written; a longer one is cut at a word, loses the punctuation and
 * joining word it ended on, and says it goes on with "…" inside the same limit.
 */
export function fallbackChatTitle(openingMessage: string): string {
  const cleaned = openingMessage
    .replace(/@[\p{L}\p{N}_-]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  const whole = limitTitle(cleaned)
  if (!whole.cut) return whole.title || NEW_CHAT_TITLE
  const room = limitTitle(cleaned, TITLE_LIMIT - 1).title
  return `${withoutDanglingEnd(room)}…`
}

function withoutDanglingEnd(text: string): string {
  let words = text.replace(TRAILING_PUNCTUATION, '').split(' ')
  while (words.length > 1 && JOINING_WORDS.has((words.at(-1) ?? '').toLowerCase())) {
    words = words.slice(0, -1).join(' ').replace(TRAILING_PUNCTUATION, '').split(' ')
  }
  return words.join(' ') || text
}

/** The title cut to the word and length limits, and whether a cut took anything away. */
function limitTitle(value: string, limit = TITLE_LIMIT): { title: string; cut: boolean } {
  const all = value.split(' ').filter(Boolean)
  const byWords = all.slice(0, WORD_LIMIT).join(' ')
  const droppedWords = all.length > WORD_LIMIT
  if (byWords.length <= limit) return { title: byWords, cut: droppedWords }
  const clipped = byWords.slice(0, limit + 1)
  const boundary = clipped.lastIndexOf(' ')
  return { title: (boundary > 0 ? clipped.slice(0, boundary) : clipped.slice(0, limit)).trim(), cut: true }
}
