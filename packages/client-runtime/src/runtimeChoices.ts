import {
  SINGLE_CHAT_VOICE,
  SingleRuntimeSchema,
  autoRequested,
  contextWindowFor,
  readAntigravityModels,
  readGrokModels,
  setAntigravityModels,
  setGrokModels,
  driverForModel,
  effectiveSpeed,
  supportsFastMode,
  type AgentConfig,
  type ChatKind,
  type ChatOverride,
  type DriverName,
  type Effort,
  type ListedModel,
  type SingleRuntime,
} from '@manor/contracts'
import { EFFORTS, MODELS, PROVIDERS, chatEffortsFor, defaultModel, modelLabel, type Option } from './runtimes'

/**
 * The rules behind the composer's runtime controls, kept out of the components
 * because two surfaces render them: one menu per persona while the chat is small,
 * and a folded roster panel once it is not. Two copies of "what does picking this
 * mean" is how the two surfaces would quietly start disagreeing.
 */

export interface ModelRow {
  value: string
  label: string
  /** Turned off in Settings, Models. Listed only while this chat still runs on it, and not pickable. */
  off?: true
}

export { SINGLE_DRIVERS, defaultSingleRuntime, isSingleDriver, runtimeOn } from '@manor/contracts'

export function readSingleRuntime(override: ChatOverride | undefined, fallback: SingleRuntime): SingleRuntime {
  const parsed = SingleRuntimeSchema.safeParse(override)
  return parsed.success ? parsed.data : fallback
}

/**
 * The Single pin a chat's controls read. A Browser chat never runs Auto (the server
 * skips it there), so an empty or Auto pin reads as the concrete runtime it will run.
 */
export function singleChatOverride(kind: ChatKind, override: ChatOverride, fallback: SingleRuntime): ChatOverride {
  return kind === 'browser' ? { ...readSingleRuntime(override, fallback), auto: false } : override
}

/** The anonymous runtime as the existing picker primitives expect to receive it. */
export function singleRuntimeVoice(runtime: SingleRuntime): AgentConfig {
  return {
    ...SINGLE_CHAT_VOICE,
    color: '',
    character: '',
    driver: runtime.driver,
    model: runtime.model,
    effort: runtime.effort,
    ...(runtime.speed === 'fast' ? { speed: 'fast' as const } : {}),
    allowedTools: [],
    mcpServers: [],
    memoryScope: false,
    description: '',
    role: '',
    isCos: false,
  }
}

export type RuntimeSpeed = 'standard' | 'fast'

/**
 * Whether the host this client talks to has Auto at all. A fact about the one host,
 * not about a chat, so it is one small store instead of a field on every override.
 * The connection sets it from `host_capabilities`, which the server sends before the
 * directory. A screen reads it with `useSyncExternalStore` and hands it to the
 * functions below as `hostAuto`, so they stay pure and a changed answer redraws.
 */
let hostAuto = true
const hostAutoListeners = new Set<() => void>()
export const readHostAuto = (): boolean => hostAuto
export function subscribeHostAuto(listener: () => void): () => void {
  hostAutoListeners.add(listener)
  return () => { hostAutoListeners.delete(listener) }
}
export function setHostAuto(available: boolean): void {
  if (available === hostAuto) return
  hostAuto = available
  for (const listener of hostAutoListeners) listener()
}

/**
 * The models turned off in Settings, Models, as the house settings last said. Kept like
 * `hostAuto` above: one small store the connection fills, read by a screen with
 * `useSyncExternalStore` and handed to the pure functions below as `off`.
 */
let offModels: readonly string[] = []
const offModelListeners = new Set<() => void>()
export const readOffModels = (): readonly string[] => offModels
export function subscribeOffModels(listener: () => void): () => void {
  offModelListeners.add(listener)
  return () => { offModelListeners.delete(listener) }
}
export function setOffModels(next: readonly string[]): void {
  if (next.length === offModels.length && next.every((model, index) => model === offModels[index])) return
  offModels = next
  for (const listener of offModelListeners) listener()
}

/**
 * What an account lists itself, into the shared catalogue. Every picker that reads the
 * catalogue also reads the models that are off, so a fresh array there redraws them all.
 */
export function applyListedModels(provider: 'antigravity' | 'grok', models: readonly ListedModel[]): void {
  const [read, set] = provider === 'grok' ? [readGrokModels, setGrokModels] : [readAntigravityModels, setAntigravityModels]
  if (JSON.stringify(models) === JSON.stringify(read())) return
  set(models)
  offModels = [...offModels]
  for (const listener of offModelListeners) listener()
}

/**
 * Whether Auto is armed for this persona in this chat. Undecided reads as on here,
 * because a chat nobody has touched is the one Auto exists for; the server fills the
 * same gap in with its own conditions.
 */
export const isAutoOn = (override: ChatOverride, hostAuto: boolean): boolean => hostAuto && (autoRequested(override) ?? true)

/**
 * Auto has not chosen a provider yet, so showing the current provider would lie.
 * The persona is the other half of the question: the server skips a mock persona, so
 * her own runtime is what runs and the label says so. Side chats hand in an override
 * that says `auto: false`, the same value their own picks write. Single can run Auto
 * until the first turn resolves.
 */
export const isAutoPending = (agent: AgentConfig, override: ChatOverride, hostAuto: boolean): boolean =>
  isAutoOn(override, hostAuto) && override.autoResolved !== true && agent.driver !== 'mock'

/**
 * Auto leaves runtime pins untouched; the server snapshots settings at the first turn.
 * Both values are written rather than off being an absence: absent is what an untouched
 * chat carries and that now means on, so a switch-off with nothing behind it would read
 * back as on the next time the chat is opened.
 */
export function withAuto(override: ChatOverride, enabled: boolean): ChatOverride {
  return { ...override, auto: enabled }
}

export { supportsFastMode }

/** What the chat actually asks for; unsupported stale pins always read as Standard. */
export function activeSpeed(agent: AgentConfig, override: ChatOverride): RuntimeSpeed {
  return effectiveSpeed(agent, override) ?? 'standard'
}

/**
 * The pin's provider, or nothing when it names the one she is already on.
 *
 * A pin equal to the roster value is not a pin, and saying so in one place is what
 * keeps a reachable dead end out of the menu: pin a chat to Codex, later make Codex
 * her default, and the Codex row is both the selection and the default, with nothing
 * left to click that removes the pin. Everything downstream of a *pinned* provider —
 * the model rows, the way out, whether she counts as off her own settings — reads this
 * rather than `override.driver`, so the redundant state simply is not one. The server's
 * merge holds the same rule, where the same pin would otherwise keep suppressing her
 * roster model.
 */
export const pinnedDriver = (agent: AgentConfig, override: ChatOverride): DriverName | undefined =>
  override.driver === agent.driver ? undefined : override.driver

/** The provider this chat runs her on, which every other choice here reads first. */
export const effectiveDriver = (agent: AgentConfig, override: ChatOverride): DriverName =>
  override.driver ?? agent.driver

/**
 * A pinned provider takes the persona's own model with it, exactly as the server's
 * merge does and as the persona form does when the provider changes there: a model
 * id belongs to one CLI, so hers means nothing under another one. An unpinned
 * model under a pinned provider, or a leftover persona with none, names that
 * driver's default model rather than an unnamed default.
 */
export const activeModel = (agent: AgentConfig, override: ChatOverride): string | undefined =>
  override.model ??
  (pinnedDriver(agent, override) === undefined ? agent.model : undefined) ??
  defaultModel(effectiveDriver(agent, override))

/**
 * A pinned effort the effective model does not honour is not what will run. Shown as
 * what the CLI will actually do, so the label agrees with the turn rather than with
 * the pick.
 */
export const activeEffort = (agent: AgentConfig, override: ChatOverride): Effort => {
  const chosen = override.effort ?? agent.effort
  const offered = chatEffortsFor(effectiveDriver(agent, override), activeModel(agent, override))
  // An Antigravity model may take only some levels, High not among them.
  return (offered.find((option) => option.value === chosen) ?? offered.find((option) => option.value === 'high') ?? offered[0])?.value ?? 'high'
}

/**
 * The usable context of what this chat actually runs her on, provider pin included.
 * The table itself lives in `@manor/contracts`, because the server measures against
 * it too: the note a routine posts when its thread crosses two thirds of the window
 * is decided where the run finishes, and two copies of these numbers would be two
 * things to keep in agreement. Every reader marks the result as an estimate.
 *
 * Here rather than beside that table's other reader, so it reads the pin through the
 * same two rules every label does: a provider pinned without a model is that
 * provider's default window, never the roster model's.
 */
export const contextWindow = (agent: AgentConfig, override: ChatOverride = {}): number =>
  contextWindowFor(effectiveDriver(agent, override), activeModel(agent, override))

/**
 * True when this override carries anything at all. Structural, and the question the
 * new-chat draft asks: an override with nothing in it has no key on the wire.
 */
export const isPinned = (override: ChatOverride): boolean =>
  override.driver !== undefined ||
  override.model !== undefined ||
  override.effort !== undefined ||
  override.speed !== undefined ||
  // Either value, because switching Auto off is itself a decision this chat holds.
  override.auto !== undefined ||
  override.autoResolved === true ||
  override.lastOn !== undefined

/**
 * True when this chat is actually running her on something other than her own
 * settings, which is the question a badge answers. Not the same as `isPinned`: a pin
 * naming the provider she is already on is a leftover, not a difference, and marking
 * her as off her own settings for it would be a dot pointing at nothing.
 */
export const differsFromRoster = (agent: AgentConfig, override: ChatOverride): boolean =>
  pinnedDriver(agent, override) !== undefined ||
  override.model !== undefined ||
  override.effort !== undefined ||
  activeSpeed(agent, override) !== activeSpeed(agent, {})

/**
 * What this chat runs her on, kept apart because the interface weights the model
 * and its reasoning/speed qualifiers differently. `RuntimeLabel` renders the parts.
 */
export function runtimeParts(
  agent: AgentConfig,
  override: ChatOverride,
  hostAuto: boolean,
): { model: string; effort: string; speed?: 'Fast' } {
  if (isAutoPending(agent, override, hostAuto)) return { model: 'Auto', effort: '' }
  const effort = activeEffort(agent, override)
  const speed = activeSpeed(agent, override)
  return {
    model: modelLabel(effectiveDriver(agent, override), activeModel(agent, override)),
    effort: EFFORTS.find((option) => option.value === effort)?.label ?? effort,
    ...(speed === 'fast' ? { speed: 'Fast' as const } : {}),
  }
}

/** The runtime parts as one string for a title or screen reader, with Fast when active. */
export function runtimeLabel(agent: AgentConfig, override: ChatOverride, hostAuto: boolean): string {
  const { model, effort, speed } = runtimeParts(agent, override, hostAuto)
  return [model, effort, speed].filter((part) => part !== undefined && part !== '').join(', ')
}

/** What a Session runs on, as its row in a project thread names it. */
export type SessionRuntime = Pick<SingleRuntime, 'driver' | 'model'> & Partial<Pick<SingleRuntime, 'effort'>>

/** The runtime a Session's own pin names; nothing without a model, or while Auto still has to choose one. */
export function sessionRuntime(override: ChatOverride | undefined): SessionRuntime | undefined {
  if (override?.model === undefined || (override.auto === true && override.autoResolved !== true)) return undefined
  const driver = override.driver ?? driverForModel(override.model)
  if (driver === undefined || driver === 'mock') return undefined
  return { driver, model: override.model, ...(override.effort === undefined ? {} : { effort: override.effort }) }
}

/**
 * "Opus 5.6, High", or the model alone when its effort is unknown. Read it when the row
 * draws and again on `subscribeOffModels`: an account's own model names can arrive later.
 */
export const sessionRuntimeLabel = ({ driver, model, effort }: SessionRuntime): string =>
  effort === undefined ? modelLabel(driver, model) : runtimeLabel(singleRuntimeVoice({ driver, model, effort }), {}, false)

/**
 * The providers this persona's menu offers. The mock is configuration, not a thing
 * to put a live thread on by accident, so it is offered only to a persona who is
 * already on it — where it is the way out of a pin and has to have its row.
 */
export function providerRowsFor(agent: AgentConfig, override: ChatOverride = {}, off: readonly string[] = []): Option<DriverName>[] {
  const current = effectiveDriver(agent, override)
  return PROVIDERS.filter((option) => option.value === current ||
    (option.value === 'mock' ? agent.driver === 'mock' : hasModelOn(option.value, off)))
}

/** Whether this provider still has a model on after Settings, Models; a provider without one is not offered. */
export const hasModelOn = (driver: DriverName, off: readonly string[]): boolean =>
  MODELS[driver].some((model) => !off.includes(model.value))

/**
 * The model rows this persona's menu offers for a provider, the one this chat runs her
 * on unless the user looks at another. A persona can be configured with a model the
 * curated list does not know (typed before the list existed, or added to a CLI since).
 * That value gets its own row, because the roster value is the way out of a pin: without
 * its row, a pin could never be cleared. Under another provider than her own none of
 * that applies, her model belongs to the other CLI, so the list is that provider's.
 *
 * A model turned off in Settings (`off`) leaves the list, except the one this chat
 * runs on now: that row stays, marked off, so the menu still says what answers.
 */
export function modelRowsFor(
  agent: AgentConfig,
  override: ChatOverride = {},
  off: readonly string[] = [],
  driver: DriverName = effectiveDriver(agent, override),
): ModelRow[] {
  const catalog = MODELS[driver]
  const active = driver === effectiveDriver(agent, override) ? activeModel(agent, override) : undefined
  const models: ModelRow[] = catalog.flatMap((option) => !off.includes(option.value) ? [option]
    : option.value === active ? [{ ...option, off: true as const }] : [])
  const own = driver === agent.driver ? agent.model : undefined
  if (own !== undefined && !catalog.some((option) => option.value === own)) {
    return [{ value: own, label: modelLabel(agent.driver, own) }, ...models]
  }
  return models
}

/**
 * A provider's models for a plain dropdown, without those turned off in Settings,
 * Models, except `current`: it keeps its row, labelled off, so the field still says
 * what it holds.
 */
export function modelOptionsFor(driver: DriverName, off: readonly string[], current?: string): Option<string>[] {
  return MODELS[driver].flatMap((option) => !off.includes(option.value) ? [option]
    : option.value === current ? [{ ...option, label: `${option.label}, off` }] : [])
}

/**
 * The whole next override after picking a model, on `driver` where that is another
 * provider than the chat runs on now: looking at a provider chooses nothing, so the model
 * picked there brings its provider along. Picking the persona's own value back drops that
 * half of the pin, which is what makes her roster model the way out. A leftover persona
 * with no roster model treats the driver's default model as that value, the same as the
 * persona form does on open. Under a pinned provider her own value is not on offer at
 * all, so anything picked there is a pin.
 *
 * A switch takes the effort the chat last had on that provider, else the one it has now.
 * Effort stays only where the new model honours it: dropping what would be silently
 * clamped keeps the stored pin equal to what actually runs.
 */
export function withModel(
  agent: AgentConfig,
  override: ChatOverride,
  value: string | undefined,
  driver: DriverName = effectiveDriver(agent, override),
): ChatOverride {
  const switches = driver !== effectiveDriver(agent, override)
  const ownModel = driver === agent.driver ? agent.model ?? defaultModel(driver) : undefined
  const remembered = switches ? override.lastOn?.[driver]?.effort : undefined
  const effort = remembered === undefined ? override.effort : remembered === agent.effort ? undefined : remembered
  const keepsEffort = effort !== undefined && chatEffortsFor(driver, value).some((option) => option.value === effort)
  const keepsSpeed = activeSpeed(agent, override) === 'fast' && supportsFastMode(driver)
  return {
    ...(driver === agent.driver ? {} : { driver }),
    ...(value === ownModel || value === undefined ? {} : { model: value }),
    ...(keepsEffort ? { effort } : {}),
    ...speedPin(agent, keepsSpeed, driver),
    ...carried(switches ? { ...override, lastOn: leaving(agent, override, driver) } : override),
  }
}

/** The same, for reasoning effort. Drops a leftover provider half the way the others do. */
export function withEffort(agent: AgentConfig, override: ChatOverride, value: Effort): ChatOverride {
  const pinned = pinnedDriver(agent, override)
  const keepsSpeed = activeSpeed(agent, override) === 'fast'
  return {
    ...(pinned === undefined ? {} : { driver: pinned }),
    ...(override.model === undefined ? {} : { model: override.model }),
    ...(value === agent.effort ? {} : { effort: value }),
    ...speedPin(agent, keepsSpeed, effectiveDriver(agent, override)),
    ...carried(override),
  }
}

/** What a pick never changes: the Auto marker, and where this chat was on its other providers. */
const carried = ({ autoResolved, lastOn }: ChatOverride): Pick<ChatOverride, 'autoResolved' | 'lastOn'> => ({
  ...(autoResolved ? { autoResolved } : {}),
  ...(lastOn === undefined ? {} : { lastOn }),
})

/** `lastOn` as it reads after a switch to `next`: the provider left is in it, `next` itself is not. */
function leaving(agent: AgentConfig, override: ChatOverride, next: DriverName): ChatOverride['lastOn'] {
  const lastOn = { ...override.lastOn }
  delete lastOn[next]
  const driver = effectiveDriver(agent, override)
  const model = activeModel(agent, override)
  if (driver !== next && model !== undefined) lastOn[driver] = { model, effort: activeEffort(agent, override) }
  return Object.keys(lastOn).length === 0 ? undefined : lastOn
}

/** Standard needs an explicit pin only when the persona defaults to Fast. */
function speedPin(agent: AgentConfig, fast: boolean, driver: DriverName): Pick<ChatOverride, 'speed'> {
  if (!supportsFastMode(driver)) return {}
  if (fast) return { speed: 'fast' }
  return agent.speed === 'fast' ? { speed: 'standard' } : {}
}

/** Changes speed without changing the other runtime choices. */
export function withSpeed(
  agent: AgentConfig,
  override: ChatOverride,
  value: RuntimeSpeed,
): ChatOverride {
  const pinned = pinnedDriver(agent, override)
  const keepsSpeed = value === 'fast' && supportsFastMode(effectiveDriver(agent, override))
  return {
    ...(pinned === undefined ? {} : { driver: pinned }),
    ...(override.model === undefined ? {} : { model: override.model }),
    ...(override.effort === undefined ? {} : { effort: override.effort }),
    ...speedPin(agent, keepsSpeed, effectiveDriver(agent, override)),
    ...carried(override),
  }
}

/**
 * The whole override set after one persona changed, for the new-chat stage, which
 * keeps its pins locally until `create_chat` carries them. An emptied override
 * drops its key, so "no pins" has exactly one representation on the wire.
 */
export function withOverride(
  overrides: Record<string, ChatOverride>,
  agentId: string,
  override: ChatOverride,
): Record<string, ChatOverride> {
  const next = { ...overrides }
  if (isPinned(override)) next[agentId] = override
  else delete next[agentId]
  return next
}

export { withOptimisticOverrides, type OptimisticChatOverride } from './optimisticOverrides'
