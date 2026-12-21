import type { AgentConfig, Effort } from './index.js'

export interface Option<T extends string> {
  value: T
  label: string
}

/** Alphabetical by label within a provider, what an account lists itself last. Empty for the mock, which never reaches a model at all. */
export const MODELS: Record<AgentConfig['driver'], Option<string>[]> = {
  claude: [
    { value: 'claude-fable-5-2', label: 'Fable 5.2' },
    { value: 'claude-haiku-5-5', label: 'Haiku 5.5' },
    { value: 'claude-opus-5-5', label: 'Opus 5.5' },
    { value: 'claude-opus-5-6', label: 'Opus 5.6' },
    { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
    { value: 'claude-sonnet-5-6', label: 'Sonnet 5.6' },
  ],
  codex: [
    { value: 'gpt-6-astra', label: 'GPT-6 Astra' },
    { value: 'gpt-6-luna', label: 'GPT-6 Luna' },
    { value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
    { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
    { value: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
    { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
    { value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
  ],
  grok: [
    { value: 'grok-4.5', label: 'Grok 4.5' },
    { value: 'grok-4.6', label: 'Grok 4.6' },
    { value: 'grok-4.7', label: 'Grok 4.7' },
  ],
  // Filled from the signed-in Google account by `setAntigravityModels`; empty until it answered.
  antigravity: [],
  mock: [],
}

/** Every Antigravity id Manor stores carries this, because the account may list another provider's model ids. */
export const ANTIGRAVITY_MODEL_PREFIX = 'antigravity:'

/** Carried by the other brands Grok Build runs, such as Muse: `claude-opus-5-5` alone is Claude Code's own id. */
export const GROK_MODEL_PREFIX = 'grok:'

/** A model only an account's own list names. It comes and goes with that account, so nothing picks one by itself. */
export const isListedModel = (model: string): boolean =>
  model.startsWith(ANTIGRAVITY_MODEL_PREFIX) || model.startsWith(GROK_MODEL_PREFIX)

/** One model a signed-in account offers, with the effort levels it takes. */
export interface ListedModel {
  value: string
  label: string
  efforts: Effort[]
  /** The context window, where the CLI names one. */
  contextTokens?: number
}

export type AntigravityModel = ListedModel

const asOptions = (models: readonly ListedModel[]): Option<string>[] => models
  .map(({ value, label }) => ({ value, label }))
  .sort((left, right) => left.label.localeCompare(right.label))

const GROK_OWN = MODELS.grok.length
let grokModels: readonly ListedModel[] = []
export const readGrokModels = (): readonly ListedModel[] => grokModels

/** What the Grok Build account offers beside Grok itself, in place behind Grok's own rows. */
export function setGrokModels(models: readonly ListedModel[]): void {
  grokModels = models
  MODELS.grok.splice(GROK_OWN, MODELS.grok.length - GROK_OWN, ...asOptions(models))
}

/** The window an account's list gives a model. */
export const listedContextTokens = (model: string): number | undefined =>
  [...grokModels, ...antigravityModels].find((option) => option.value === model)?.contextTokens

let antigravityModels: readonly AntigravityModel[] = []
export const readAntigravityModels = (): readonly AntigravityModel[] => antigravityModels

/**
 * What the Google account offers right now, its own default first. The rows in `MODELS`
 * are replaced in place, so every reader of the catalogue follows the account.
 */
export function setAntigravityModels(models: readonly AntigravityModel[]): void {
  antigravityModels = models
  MODELS.antigravity.splice(0, MODELS.antigravity.length, ...asOptions(models))
}

const DEFAULT_MODELS: Record<Exclude<AgentConfig['driver'], 'antigravity'>, string | undefined> = {
  claude: 'claude-fable-5-2',
  codex: 'gpt-6-luna',
  grok: 'grok-4.7',
  mock: undefined,
}

/**
 * What a driver runs when nobody has said otherwise. Named per driver rather than
 * read off the list, which is sorted for reading. The menus no longer offer "whatever
 * the CLI defaults to": that setting was a label that could not say which model
 * answered. The mock driver reaches no provider and has none.
 */
export const defaultModel = (driver: AgentConfig['driver']): string | undefined =>
  driver === 'antigravity' ? antigravityModels[0]?.value : DEFAULT_MODELS[driver]

/** The providers that run real models, in the order Settings and the pickers list them. */
export const CATALOG_DRIVERS = ['claude', 'codex', 'grok', 'antigravity'] as const satisfies readonly AgentConfig['driver'][]

/** The short name a provider goes by beside its mark, in the usage views and the model list. */
export const PROVIDER_NAME: Record<(typeof CATALOG_DRIVERS)[number], string> = {
  claude: 'Claude',
  codex: 'Codex',
  grok: 'Grok Build',
  antigravity: 'Antigravity',
}

/** Whether Manor may choose this model itself: it is on, and it is not another brand in Grok Build, which may spend paid credit. */
export const mayLandOn = (model: string, off: readonly string[]): boolean =>
  !off.includes(model) && !model.startsWith(GROK_MODEL_PREFIX)

/**
 * What a switch to this provider lands on: its default model, or the first model
 * still on when the user has turned the default off in Settings, Models. A provider
 * with every model off keeps its default, so the caller still has a value to show.
 */
export const landingModel = (driver: AgentConfig['driver'], off: readonly string[] = []): string | undefined => {
  const fallback = defaultModel(driver)
  if (fallback === undefined || !off.includes(fallback)) return fallback
  return MODELS[driver].find((option) => mayLandOn(option.value, off))?.value ?? fallback
}

/** True when this off list leaves no catalog model to run. Settings keeps at least one on. */
export const everyModelOff = (off: readonly string[]): boolean =>
  CATALOG_DRIVERS.every((driver) => MODELS[driver].every((option) => off.includes(option.value)))

/** Models no picker offers any more, which older turns still name. The `cursor-` ids ran on Cursor, now Grok Build. */
const LEGACY_MODEL_LABELS: Record<string, string> = {
  'claude-fable-5-1': 'Fable 5.1',
  'cursor-claude-fable-5': 'Claude Fable 5',
  'cursor-claude-fable-5-1': 'Claude Fable 5.1',
  'cursor-claude-fable-5-2': 'Claude Fable 5.2',
  'claude-opus-5': 'Opus 5',
  'claude-sonnet-5': 'Sonnet 5',
  'cursor-claude-opus-5': 'Claude Opus 5',
  'cursor-claude-opus-5-5': 'Claude Opus 5.5',
  'cursor-claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'cursor-grok-4.6': 'Grok 4.6',
  'cursor-grok-4.7': 'Grok 4.7',
  'cursor-composer-2.5': 'Composer 2.5',
  'cursor-muse-spark-1.3': 'Muse Spark 1.3',
  'cursor-muse-wonder-1.0': 'Muse Wonder',
  'cursor-gemini-3.8-flash': 'Gemini 3.8 Flash',
  'cursor-kimi-k3': 'Kimi K3',
  'cursor-glm-5.2': 'GLM 5.2',
  'cursor-gpt-5.6-luna': 'GPT-5.6 Luna',
  'cursor-gpt-5.6-sol': 'GPT-5.6 Sol',
  'gpt-5.6-luna': 'GPT-5.6 Luna',
  'gpt-5.6-terra': 'GPT-5.6 Terra',
  'gpt-5.6-sol': 'GPT-5.6 Sol',
}

/** The label the composer shows for a model id the options list does not know. */
export const modelLabel = (driver: AgentConfig['driver'], model: string | undefined): string => {
  const id = model ?? defaultModel(driver)
  if (id === undefined) return 'No model'
  return MODELS[driver].find((option) => option.value === id)?.label ?? LEGACY_MODEL_LABELS[id] ??
    (isListedModel(id) ? id.slice(id.indexOf(':') + 1) : id)
}

export const EFFORTS: Option<Effort>[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra' },
  { value: 'max', label: 'Max' },
  { value: 'persistent', label: 'Persistent' },
]

/** The levels any turn may run at. Persistent is not one: only a Session's own picker offers it. */
export const STANDARD_EFFORTS: Option<Effort>[] = EFFORTS.filter((option) => option.value !== 'persistent')

/**
 * The levels one model actually honours. Grok 4.6 and 4.7 offer Extra; 4.5 stops at High,
 * and no Grok model accepts Max. Offering a level the driver will lower is a
 * setting that lies, so the model joins the provider in this lookup.
 */
export const effortsFor = (driver: AgentConfig['driver'], model?: string): Option<Effort>[] => {
  if (driver === 'antigravity' || (model !== undefined && isListedModel(model))) {
    // A model the account does not list right now keeps every level; its turn says what went wrong.
    const id = model ?? defaultModel(driver)
    const offered = [...grokModels, ...antigravityModels].find((option) => option.value === id)?.efforts
    return offered === undefined ? STANDARD_EFFORTS : STANDARD_EFFORTS.filter((option) => offered.includes(option.value))
  }
  if (driver === 'grok') {
    const supportsXhigh = model === undefined || model === 'grok-4.6' || model === 'grok-4.7'
    return STANDARD_EFFORTS.filter((option) => option.value !== 'max' && (supportsXhigh || option.value !== 'xhigh'))
  }
  return STANDARD_EFFORTS
}

/**
 * What the user may pick for one Session: the standard levels, plus Persistent on the
 * one model that has it. A persistent turn can work for a day, so Auto, agent defaults,
 * subagents and routines read `effortsFor` and never reach it.
 */
export const chatEffortsFor = (driver: AgentConfig['driver'], model?: string): Option<Effort>[] =>
  driver === 'codex' && model === 'gpt-6.3-astra' ? EFFORTS : effortsFor(driver, model)

/** True when this model would quietly turn the chosen level into a lower one. */
export const clampsEffort = (driver: AgentConfig['driver'], effort: Effort, model?: string): boolean =>
  !effortsFor(driver, model).some((option) => option.value === effort)
