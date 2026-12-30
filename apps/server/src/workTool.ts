import { z } from 'zod/v4'
import { ProjectIconSchema, EFFORTS, GROK_MODEL_PREFIX, MAX_MESSAGE_ATTACHMENTS, MODELS, SINGLE_DRIVERS, effortsFor, type AutoRule, type AutoRules, type DriverName, type SingleRuntime } from '@manor/contracts'

export const WORK_TOOL_NAME = 'start_work' as const

export const WorkToolInputSchema = z.object({
  assignmentKey: z.string().trim().min(1).max(100),
  // A project thread and its Sessions have one project, so a call there may leave it out.
  project: z.string().trim().min(1).max(200).optional(),
  title: z.string().trim().min(1).max(200),
  task: z.string().trim().min(1).max(40_000),
  summary: z.string().trim().min(1).max(300).optional(),
  firstExecutor: z.string().trim().min(1).max(200).optional(),
  supportingPersonas: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  // A project thread's proposed Single runtime (2026-10-11). Checked against the
  // catalog by `proposedRuntime`, so a refusal can name the valid choices.
  provider: z.string().trim().min(1).max(40).optional(),
  model: z.string().trim().min(1).max(100).optional(),
  effort: z.string().trim().min(1).max(20).optional(),
  runtimeReason: z.string().trim().min(1).max(120).optional(),
  // Images and files from this conversation the Session needs (2026-10-14).
  attachments: z.array(z.string().trim().min(1).max(1_000)).max(MAX_MESSAGE_ATTACHMENTS).optional(),
  // A follow-up for a Session the project's thread runs, by its title or id (2026-12-02).
  session: z.string().trim().min(1).max(200).optional(),
  // Only for a Session a Track adds within its approved goal (2026-12-26).
  serves: z.string().trim().min(1).max(1_000).optional(),
  // The user's own words in the Track, which approve the work as the goal does (2026-12-30).
  asked: z.string().trim().min(1).max(1_000).optional(),
  why: z.string().trim().min(1).max(300).optional(),
  after: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  files: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
}).strict()
export type WorkToolInput = z.infer<typeof WorkToolInputSchema>

export const PLAN_TOOL_NAME = 'plan_track' as const
export const DROP_TOOL_NAME = 'drop_session' as const
export const ORDER_TOOL_NAME = 'order_sessions' as const

const PlannedSessionSchema = z.object({
  key: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(300),
  task: z.string().trim().min(1).max(40_000),
  after: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  files: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
  provider: z.string().trim().min(1).max(40).optional(),
  model: z.string().trim().min(1).max(100).optional(),
  effort: z.string().trim().min(1).max(20).optional(),
  attachments: z.array(z.string().trim().min(1).max(1_000)).max(MAX_MESSAGE_ATTACHMENTS).optional(),
}).strict()
export type PlannedSessionInput = z.infer<typeof PlannedSessionSchema>

export const PlanToolInputSchema = z.object({
  title: z.string().trim().min(1).max(60),
  icon: ProjectIconSchema.optional().catch(undefined),
  goal: z.string().trim().min(1).max(1_000),
  sessions: z.array(PlannedSessionSchema).max(20),
}).strict()
export type PlanToolInput = z.infer<typeof PlanToolInputSchema>

export const DropToolInputSchema = z.object({
  session: z.string().trim().min(1).max(200),
  why: z.string().trim().min(1).max(300),
  asked: z.string().trim().min(1).max(1_000).optional(),
}).strict()
export type DropToolInput = z.infer<typeof DropToolInputSchema>

export const OrderToolInputSchema = z.object({
  order: z.array(z.object({
    session: z.string().trim().min(1).max(200),
    after: z.array(z.string().trim().min(1).max(200)).max(20),
  }).strict()).min(1).max(20),
}).strict()
export type OrderToolInput = z.infer<typeof OrderToolInputSchema>

/** What one chat's turn sees of the work tools. Fixed per chat, so its toolset never changes between turns. */
export type WorkToolRoom = 'project-thread' | 'track' | 'work-session'

export const WORK_TOOL_INPUTS = {
  [WORK_TOOL_NAME]: WorkToolInputSchema, [PLAN_TOOL_NAME]: PlanToolInputSchema, [DROP_TOOL_NAME]: DropToolInputSchema,
  [ORDER_TOOL_NAME]: OrderToolInputSchema,
} as const
export type WorkToolName = keyof typeof WORK_TOOL_INPUTS
export const isWorkToolName = (name: string): name is WorkToolName => Object.hasOwn(WORK_TOOL_INPUTS, name)
/** One parsed call, as the broker hands it on. */
export type WorkToolCall = { [Name in WorkToolName]: { tool: Name; input: z.infer<(typeof WORK_TOOL_INPUTS)[Name]> } }[WorkToolName]

export interface WorkToolContext {
  chatId: string
  botId: string
  turnId: string
  /**
   * A project thread wake: it sees `start_work` so the thread's toolset stays the same
   * on every turn, but only the user's message or a handed-over brief may propose work.
   * In a Track the call goes through and counts against the Sessions it adds by itself.
   */
  noProposal?: true
  /**
   * A running Session's lead: its card goes to the project's thread for separate work it
   * found, at most `MAX_SESSION_PROPOSALS` assignments per turn (2026-12-21).
   */
  fromSession?: true
}

/** Distinct assignments one Session turn may propose; a revision of one of them is free. */
export const MAX_SESSION_PROPOSALS = 3

/**
 * The runtime a `start_work` call proposes, or undefined when it names none. All four
 * fields come together; anything outside the runtime catalog is refused with the valid
 * list, so the author can correct the call instead of guessing.
 */
export function proposedRuntime(input: WorkToolInput, off: readonly string[] = []): { runtime: SingleRuntime; reason: string } | undefined {
  const { provider, model, effort, runtimeReason } = input
  if (provider === undefined && model === undefined && effort === undefined && runtimeReason === undefined) return undefined
  if (provider === undefined || model === undefined || effort === undefined || runtimeReason === undefined) {
    throw new Error('A proposed runtime needs provider, model, effort and runtimeReason together, or none of them.')
  }
  return { runtime: checkedRuntime({ provider, model, effort }, off), reason: runtimeReason }
}

/** A provider, model and effort from a tool call, refused with the valid choices when the catalog lacks them. */
export function checkedRuntime({ provider, model, effort }: { provider: string; model: string; effort: string }, off: readonly string[] = []): SingleRuntime {
  const driver = SINGLE_DRIVERS.find((candidate) => candidate === provider)
  if (driver === undefined) throw new Error(`Unknown provider ${JSON.stringify(provider)}. Valid providers: ${SINGLE_DRIVERS.join(', ')}.`)
  const models = MODELS[driver].map((option) => option.value)
  if (!models.includes(model)) {
    throw new Error(`Unknown ${driver} model ${JSON.stringify(model)}. Valid ${driver} models: ${models.join(', ')}.`)
  }
  if (off.includes(model)) {
    const on = models.filter((value) => !off.includes(value))
    throw new Error(`${model} is turned off in Settings, Models. ${on.length === 0 ? `Every ${driver} model is off; pick another provider.` : `Models still on for ${driver}: ${on.join(', ')}.`}`)
  }
  const efforts = effortsFor(driver, model).map((option) => option.value)
  const level = EFFORTS.find((option) => option.value === effort)?.value
  if (level === undefined || !efforts.includes(level)) {
    throw new Error(`Effort ${JSON.stringify(effort)} is not available on ${model}. Valid efforts: ${efforts.join(', ')}.`)
  }
  return { driver, model, effort: level }
}

export interface WorkRuntimes {
  /** The model rules from Settings; undefined when the file cannot be read. */
  rules: AutoRules | undefined
  /** Models turned off in Settings, Models. */
  off: readonly string[]
  /** Providers that cannot run work now: missing, signed out, refused or at their limit. */
  unavailable: readonly DriverName[]
}

function ruleProblem({ driver, model, effort }: AutoRule, { off, unavailable }: WorkRuntimes): string | undefined {
  if (unavailable.includes(driver)) return 'its provider is signed out or cannot run work now'
  if (!MODELS[driver].some((option) => option.value === model)) return 'the account does not offer this model now'
  if (off.includes(model)) return 'turned off in Settings, Models'
  return effortsFor(driver, model).some((option) => option.value === effort) ? undefined : `this model has no ${effort} effort`
}

/**
 * The models a project thread may put on a card now, and the user's rules for choosing
 * one. It travels in the turn's message because a provider session keeps the tool
 * definition it loaded first: a thread from before a provider was added still reads the
 * old list there, while its call reaches `proposedRuntime` whatever that list says.
 */
export function workRuntimesBlock(runtimes: WorkRuntimes): string {
  const { rules, off, unavailable } = runtimes
  const models = SINGLE_DRIVERS.filter((driver) => !unavailable.includes(driver)).flatMap((driver) => {
    const on = MODELS[driver].filter((option) => !off.includes(option.value)).map(({ value, label }) =>
      `${value} (${label}; ${effortsFor(driver, value).map((level) => level.value).join(', ')})`)
    return on.length === 0 ? [] : [`- ${driver}: ${on.join('; ')}`]
  })
  const paid = !unavailable.includes('grok') && MODELS.grok.some(({ value }) => value.startsWith(GROK_MODEL_PREFIX) && !off.includes(value))
  const choices = Object.entries(rules ?? {}).map(([key, rule]) => {
    const problem = ruleProblem(rule, runtimes)
    return `- ${key}: ${rule.description.replace(/\s+/g, ' ')} Runs on provider ${rule.driver}, model ${rule.model}, effort ${rule.effort}.${problem === undefined ? '' : ` NOT AVAILABLE: ${problem}.`}`
  })
  return [
    '[Manor] Runtimes for start_work cards. This list is current and wins over the providers and models in the start_work definition you loaded, which may be older: Manor checks the call itself, so a provider missing from that definition still works.',
    'Available models per provider, with their efforts:',
    ...models,
    ...(paid ? [`Propose a ${GROK_MODEL_PREFIX} model only when the user names it, because it can spend prepaid credit.`] : []),
    ...(choices.length === 0
      ? ['The user\'s model rules cannot be read now. Propose no runtime unless the user names a model.']
      : ['The user\'s model rules, from Settings:', ...choices]),
  ].join('\n')
}
