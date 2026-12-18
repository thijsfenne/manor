import { EFFORTS, ANTIGRAVITY_MODEL_PREFIX, apiPricedInputEquivalent, type AttachedMcpServer, type Effort, type FileEdit, type AntigravityModel, type ProviderUsage, type RuntimeEvent, type Usage } from '@manor/contracts'
import { type JsonRecord } from '../mcp/stdio.js'
import { AcpError } from './acpConnection.js'
import { describeCommand } from './commands.js'
import { buildEdit } from './edits.js'
import { todosFromToolInput } from './todos.js'
import { describeMcpTool, describeTool, errorText } from './toolActivity.js'
import { isRecord } from '../isRecord.js'

// What `agy acp` says, as Manor reads it: models, tool calls, usage and what went wrong.

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim().length > 0 ? value : undefined)
const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const records = (value: unknown): JsonRecord[] => (Array.isArray(value) ? value.filter(isRecord) : [])

// ---------------------------------------------------------------------------
// Models and effort
// ---------------------------------------------------------------------------

interface SelectOption { id: string; current: string | undefined; choices: { value: string; name: string }[] }

const selectOption = (configOptions: unknown, matches: (option: JsonRecord) => boolean): SelectOption | undefined => {
  const option = records(configOptions).find((entry) => entry['type'] === 'select' && matches(entry))
  const id = text(option?.['id'])
  if (option === undefined || id === undefined) return undefined
  // Choices may come in named groups.
  const choices = records(option['options']).flatMap((entry) => (Array.isArray(entry['options']) ? records(entry['options']) : [entry]))
  return {
    id,
    current: text(option['currentValue']),
    choices: choices.flatMap((choice) => {
      const value = text(choice['value'])
      return value === undefined ? [] : [{ value, name: text(choice['name']) ?? value }]
    }),
  }
}

export const modelOption = (configOptions: unknown): SelectOption | undefined =>
  selectOption(configOptions, (option) => option['id'] === 'model' || option['category'] === 'model')
const thinkingOption = (configOptions: unknown): SelectOption | undefined =>
  selectOption(configOptions, (option) => option['category'] === 'thought_level')

const EFFORT_NAMES: Record<string, Effort> = { low: 'low', medium: 'medium', high: 'high', extra: 'xhigh', xhigh: 'xhigh', 'extra high': 'xhigh', max: 'max' }
const effortOf = (choice: { value: string; name: string }): Effort | undefined =>
  EFFORT_NAMES[choice.value.toLowerCase()] ?? EFFORT_NAMES[choice.name.toLowerCase()]

/** Levels an account's model takes before a session on it has said so. */
const UNSEEN_EFFORTS: Effort[] = ['low', 'medium', 'high']
/** A model without a thinking setting still needs one row; every level runs the same there. */
const NO_EFFORTS: Effort[] = ['high']

const selectedEfforts = (configOptions: unknown): Effort[] => {
  const levels = (thinkingOption(configOptions)?.choices ?? []).flatMap((choice) => effortOf(choice) ?? [])
  return levels.length === 0 ? NO_EFFORTS : EFFORTS.map((option) => option.value).filter((level) => levels.includes(level))
}

/** The session option and value for an effort, at the nearest lower level the model offers, else its lowest. */
export function thinkingChoice(configOptions: unknown, effort: Effort): { id: string; value: string } | undefined {
  const option = thinkingOption(configOptions)
  if (option === undefined) return undefined
  const rank = (level: Effort) => EFFORTS.findIndex((entry) => entry.value === level)
  const levels = option.choices
    .flatMap((choice) => {
      const level = effortOf(choice)
      return level === undefined ? [] : [{ value: choice.value, rank: rank(level) }]
    })
    .sort((left, right) => left.rank - right.rank)
  const best = levels.filter((level) => level.rank <= rank(effort)).at(-1) ?? levels[0]
  return best === undefined || best.value === option.current ? undefined : { id: option.id, value: best.value }
}

/**
 * The account's models from a session's answer, its current model first on a fresh
 * session. Effort levels are only known for the model the session is on, so the others
 * keep what an earlier session said. Undefined when the answer lists no models at all.
 */
export function modelsFromSession(session: JsonRecord, known: readonly AntigravityModel[], fresh: boolean): AntigravityModel[] | undefined {
  const option = modelOption(session['configOptions'])
  const older = isRecord(session['models']) ? session['models'] : {}
  const current = option?.current ?? text(older['currentModelId'])
  const choices = option?.choices ?? records(older['availableModels']).flatMap((model) => {
    const value = text(model['modelId'])
    return value === undefined ? [] : [{ value, name: text(model['name']) ?? value }]
  })
  if (choices.length === 0) return undefined
  const names = choices.map((choice) => choice.name)
  const models = [...new Map(choices.map((choice) => [choice.value, choice])).values()].map((choice): AntigravityModel => {
    const value = `${ANTIGRAVITY_MODEL_PREFIX}${choice.value}`
    return {
      value,
      label: names.filter((name) => name === choice.name).length > 1 ? `${choice.name} (${choice.value})` : choice.name,
      efforts: choice.value === current && option !== undefined
        ? selectedEfforts(session['configOptions'])
        : known.find((model) => model.value === value)?.efforts ?? UNSEEN_EFFORTS,
    }
  })
  const first = fresh ? `${ANTIGRAVITY_MODEL_PREFIX}${current ?? ''}` : known[0]?.value
  return models.sort((left, right) => Number(right.value === first) - Number(left.value === first))
}

// ---------------------------------------------------------------------------
// What went wrong
// ---------------------------------------------------------------------------

export type AntigravityFailure = 'sign_in' | 'limit' | 'restricted' | 'other'

const AUTHENTICATION_REQUIRED = -32000

/** Google's own line for a spent limit, as the whole reply. */
const QUOTA_REPLY = /^(?:⚠\uFE0F?\s*)?Individual quota reached\.(?=.)(?: Please upgrade your subscription[^.\n]*\.)?(?: Resets in (?:\d+(?:\.\d+)?[dhms])+\.?)?$/

export function failureOf(message: string): AntigravityFailure {
  if (QUOTA_REPLY.test(message.trim())) return 'limit'
  if (/RESOURCE_EXHAUSTED|QUOTA_EXHAUSTED|\b(?:error|code) 429\b/i.test(message)) return 'limit'
  if (/VALIDATION_REQUIRED|SUBSCRIPTION_REQUIRED|PERMISSION_DENIED|\b(?:error|code) 403\b/i.test(message)) return 'restricted'
  if (/UNAUTHENTICATED|authentication required|please sign in|\b(?:error|code) 401\b/i.test(message)) return 'sign_in'
  return 'other'
}

const FAILURE_TEXT: Record<Exclude<AntigravityFailure, 'other'>, string> = {
  sign_in: 'Antigravity is not signed in. Sign in under Settings, Providers.',
  limit: 'Antigravity reached the usage limit of this Google account.',
  restricted: 'Google does not let this account use Antigravity right now. Run "agy" in Terminal to see what Google asks for.',
}
const resetText = (resetsAt: number): string => {
  const at = new Date(resetsAt)
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return at.toDateString() === new Date().toDateString() ? `at ${time}` : `on ${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })} at ${time}`
}
export const failureText = (failure: Exclude<AntigravityFailure, 'other'>, resetsAt?: number): string =>
  failure === 'limit' && resetsAt !== undefined ? `${FAILURE_TEXT.limit} It resets ${resetText(resetsAt)}.` : FAILURE_TEXT[failure]

/** When a spent limit ends, from words like `Resets in 2h6m15s.` */
export function limitResetsAt(message: string, now = Date.now()): number | undefined {
  const found = /\bResets in (?=\d)(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)(?:\.\d+)?s)?(?!\w)/.exec(message)
  if (found === null) return undefined
  const [days, hours, minutes, seconds] = found.slice(1).map((part) => Number(part ?? 0)) as [number, number, number, number]
  const ms = ((days * 24 + hours) * 60 + minutes) * 60_000 + seconds * 1_000
  return ms > 0 ? now + ms : undefined
}

/** The reason a request failed. Google's details may sit in the error's data. */
export function requestFailure(error: unknown): { failure: AntigravityFailure; message: string } {
  const message = error instanceof Error ? error.message : String(error)
  if (!(error instanceof AcpError)) return { failure: 'other', message }
  let detail = ''
  try {
    detail = error.data === undefined ? '' : typeof error.data === 'string' ? error.data : JSON.stringify(error.data)
  } catch { /* Only the message then. */ }
  const failure = failureOf(`${message}\n${detail}`)
  // The same code also covers other server errors, so a reason named in the text goes first.
  return { failure: failure === 'other' && error.code === AUTHENTICATION_REQUIRED ? 'sign_in' : failure, message }
}

/**
 * A reply that is really Google's error: the runtime prints one as an ordinary message
 * and ends the turn normally. Only a reply that opens like one counts, so an answer
 * about such an error is left alone.
 */
export function failedReply(reply: string): string | undefined {
  const trimmed = reply.trim()
  return trimmed.length < 4_000 && (QUOTA_REPLY.test(trimmed) || /^(?:Error \d{3}, Message:|[A-Z][A-Z_]+ \(code \d{3}\):)/.test(trimmed)) ? trimmed : undefined
}

const QUOTA_OPENING = 'Individual quota reached. '
const mayBeQuotaReply = (start: string): boolean => {
  const words = start.replace(/^⚠\uFE0F?\s*/, '')
  return words.startsWith(QUOTA_OPENING) ? words.length < 400 && !words.includes('\n') : start.length > 0 && QUOTA_OPENING.startsWith(words)
}

/** The message so far is such an error, or still too short to tell. */
export function mayBeFailedReply(reply: string): boolean {
  const start = reply.trimStart()
  return failedReply(reply) !== undefined || mayBeQuotaReply(start) ||
    (start.length < 40 && /^(?:Er{0,2}o?r? ?(?:\d.*)?|[A-Z][A-Z_]*(?: (?:\(.*)?)?)$/s.test(start))
}

// ---------------------------------------------------------------------------
// Tool calls
// ---------------------------------------------------------------------------

/** One tool call as its updates have filled it in so far. */
export interface AntigravityToolCall {
  id: string
  title: string
  name?: string
  kind?: string
  input: JsonRecord
  content: JsonRecord[]
  path?: string
  status: string
}

export function mergeToolCall(call: AntigravityToolCall | undefined, update: JsonRecord): AntigravityToolCall | undefined {
  const id = text(update['toolCallId'])
  if (id === undefined) return undefined
  const next: AntigravityToolCall = call ?? { id, title: '', input: {}, content: [], status: 'pending' }
  next.title = text(update['title']) ?? next.title
  next.name = text(update['name']) ?? next.name
  next.kind = text(update['kind']) ?? next.kind
  next.status = text(update['status']) ?? next.status
  next.path = text(records(update['locations'])[0]?.['path']) ?? next.path
  if (isRecord(update['rawInput']) && Object.keys(update['rawInput']).length > 0) next.input = update['rawInput']
  if (Array.isArray(update['content'])) next.content = records(update['content'])
  return next
}

/** The runtime's own name of the tool, from its field or from a title like `Run update_steps?`. */
const nativeName = (call: AntigravityToolCall): string | undefined =>
  call.name ?? /^Run(?:ning)? ([A-Za-z0-9_-]+)\??$/.exec(call.title)?.[1]

/** Work set to start later, by the runtime itself. */
export const startsSchedule = (call: AntigravityToolCall): boolean => nativeName(call) === 'schedule'

const commandOf = (call: AntigravityToolCall): string | undefined =>
  [call.input['CommandLine'], call.input['command_line'], call.input['command']].map(text).find((value) => value !== undefined)

const safeName = (name: string): string => name.replace(/[^A-Za-z0-9]/g, '_').toLowerCase()

/**
 * The connector a call goes to. `server` is undefined when it is a connector call to
 * one Manor did not attach. Undefined altogether for the runtime's own tools.
 */
export function mcpCall(call: AntigravityToolCall, attached: readonly AttachedMcpServer[]): { server: string | undefined; tool: string; input: unknown } | undefined {
  const named = text(call.input['ServerName'])
  const tool = text(call.input['ToolName'])
  if (named !== undefined && tool !== undefined) {
    return { server: attached.find(({ server }) => server.name === named && server.tools.includes(tool))?.server.name, tool, input: call.input['Arguments'] }
  }
  const name = nativeName(call)
  if (name === undefined || !name.startsWith('mcp_')) return undefined
  const rest = name.slice('mcp_'.length)
  // The whole name has to match: a connector of the user's own may start with the same words.
  const ours = attached.flatMap(({ server }) => server.tools.map((name) => ({ server: server.name, tool: name })))
    .filter((known) => safeName(`${known.server}_${known.tool}`) === safeName(rest))
  return { server: undefined, tool: rest, ...(ours.length === 1 ? ours[0] : {}), input: call.input }
}

/** The runtime's own checklist, which is the turn's plan rather than a tool row. */
export function planOf(call: AntigravityToolCall): Extract<RuntimeEvent, { type: 'todo_update' }>['todos'] | 'plan' | undefined {
  if (nativeName(call) !== 'update_steps') return undefined
  if (!Array.isArray(call.input['steps'])) return 'plan'
  return todosFromToolInput({ todos: records(call.input['steps']).map((step) => ({ content: step['title'], status: step['status'] })) }) ?? 'plan'
}

type ToolUse = Extract<RuntimeEvent, { type: 'tool_use' }>

const KIND_TOOLS: Record<string, string> = { read: 'Read', edit: 'Edit', delete: 'Edit', move: 'Edit', search: 'Search', fetch: 'WebFetch' }

export function describeCall(call: AntigravityToolCall, attached: readonly AttachedMcpServer[]): Omit<ToolUse, 'type' | 'toolCallId'> {
  const mcp = mcpCall(call, attached)
  if (mcp !== undefined) return describeMcpTool(mcp.server ?? 'unknown', mcp.tool, mcp.input)
  const summary = text(call.input['toolSummary'])
  const command = commandOf(call)
  if (command !== undefined) return describeCommand(command, undefined, summary)
  const name = nativeName(call)
  const tool = name !== undefined && /web_?search/i.test(name) ? 'WebSearch' : KIND_TOOLS[call.kind ?? '']
  if (tool === undefined) return { ...describeTool(name ?? 'Antigravity', call.input), ...(text(call.title) === undefined ? {} : { subject: summary ?? call.title }) }
  const first = (...keys: string[]) => keys.map((key) => text(call.input[key])).find((value) => value !== undefined)
  const target = call.path ?? first('AbsolutePath', 'TargetFile', 'SearchPath', 'DirectoryPath')
  return describeTool(tool, {
    ...call.input,
    ...(target === undefined ? {} : { path: target }),
    ...(first('Query', 'Pattern', 'query') === undefined ? {} : { query: first('Query', 'Pattern', 'query') }),
    ...(first('Url', 'url') === undefined ? {} : { url: first('Url', 'url') }),
  })
}

const MAX_EDITS = 20

/** How a finished call settles its row; undefined while it still runs. */
export function callResult(call: AntigravityToolCall): Extract<RuntimeEvent, { type: 'tool_result' }> | undefined {
  if (call.status !== 'completed' && call.status !== 'failed') return undefined
  if (call.status === 'failed') {
    const error = errorText(call.content.flatMap((entry) => (isRecord(entry['content']) ? [entry['content']] : [])))
    return { type: 'tool_result', toolCallId: call.id, outcome: 'error', ...(error === undefined ? {} : { error }) }
  }
  const edits = call.content.flatMap((entry): FileEdit[] => {
    const target = text(entry['path'])
    if (entry['type'] !== 'diff' || target === undefined || typeof entry['newText'] !== 'string') return []
    const before = typeof entry['oldText'] === 'string' ? entry['oldText'] : undefined
    return [buildEdit(target, before, entry['newText'], before === undefined)]
  }).slice(0, MAX_EDITS)
  return { type: 'tool_result', toolCallId: call.id, outcome: 'success', ...(edits.length === 0 ? {} : { edits }) }
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

/**
 * A turn's tokens, from what the runtime reported for each of its prompts. Its
 * `outputTokens` already hold the thinking; its `inputTokens` leave out what came from
 * the cache, which Manor counts as input too.
 */
export function turnUsage(prompts: readonly unknown[]): Usage | undefined {
  const sum = (key: string): number | undefined => {
    const counts = records(prompts).flatMap((prompt) => count(prompt[key]) ?? [])
    return counts.length === 0 ? undefined : counts.reduce((total, next) => total + next, 0)
  }
  const fresh = sum('inputTokens')
  const output = sum('outputTokens')
  if (fresh === undefined && output === undefined) return undefined
  const read = sum('cachedReadTokens')
  const parts = { freshInputTokens: fresh ?? 0, cacheWrite5mTokens: sum('cachedWriteTokens') ?? 0, cacheWrite1hTokens: 0, cacheReadTokens: read ?? 0 }
  return {
    inputTokens: parts.freshInputTokens + parts.cacheWrite5mTokens + parts.cacheReadTokens,
    outputTokens: output ?? 0,
    ...(read === undefined ? {} : { breakdown: { ...parts, apiPricedInputEquivalent: apiPricedInputEquivalent(parts) } }),
  }
}

const WINDOWS: Record<string, { label: string; minutes: number }> = {
  '5h': { label: '5 hours', minutes: 300 },
  weekly: { label: 'Weekly', minutes: 7 * 24 * 60 },
}

/**
 * The account's plan as a session's answer names it ("Google AI Pro"). `agy usage` has
 * no plan, so this is the only place it is said. Undefined when the answer names none.
 */
export function planFromSession(session: JsonRecord): string | undefined {
  const meta = isRecord(session['_meta']) && isRecord(session['_meta']['antigravity']) ? session['_meta']['antigravity'] : {}
  return isRecord(meta['tier']) ? text(meta['tier']['name']) : undefined
}

/** `agy usage --json`. A window the account did not report is left out, never filled in. */
export function usageFromOutput(output: string, fetchedAt: number): ProviderUsage {
  const unavailable: ProviderUsage = { provider: 'antigravity', status: 'unavailable', fetchedAt, windows: [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    return unavailable
  }
  const command = isRecord(parsed) && parsed['status'] === 'SUCCESS' && isRecord(parsed['command']) ? parsed['command'] : {}
  const groups = isRecord(command['data']) ? records(command['data']['groups']) : []
  const windows = groups.flatMap((group) => records(group['buckets']).flatMap((bucket): ProviderUsage['windows'] => {
    const left = count(bucket['remaining_fraction'])
    if (left === undefined) return []
    const window = WINDOWS[text(bucket['window']) ?? '']
    // The epoch stands for a window that has not started.
    const resetsAt = Date.parse(text(bucket['reset_time']) ?? '')
    return [{
      label: [groups.length > 1 ? text(group['name']) : undefined, window?.label ?? text(bucket['name']) ?? 'Limit'].filter(Boolean).join(' '),
      usedPercent: Math.min(100, Math.max(0, (1 - left) * 100)),
      ...(resetsAt > 0 ? { resetsAt } : {}),
      ...(window === undefined ? {} : { minutes: window.minutes }),
    }]
  }))
  return windows.length === 0 ? unavailable : { ...unavailable, status: 'ok', windows }
}
