import { randomUUID } from 'node:crypto'
import {
  BROWSER_AGENT_STOPPED_MESSAGE,
  BROWSER_HUMAN_INTERRUPTED_MESSAGE,
  BROWSER_TAB_CHANGED_MESSAGE,
  BROWSER_WAIT_DEFAULT_MS,
  BROWSER_WAIT_MAX_MS,
  BROWSER_WAIT_MIN_MS,
  type BrowserToolName,
} from '@manor/contracts'
import type { BrowserActor, BrowserBroker, HeldBrowser } from './browserBroker.js'
import { InvalidBrowserCapabilityError } from './browserCapability.js'
import { browserReviewArguments } from './browserEffectReview.js'
import { parseBrowserSnapshot, summarizeBrowserChanges, type BrowserChangeReport } from './browserDiff.js'
import type { EffectBroker } from './effectBroker.js'
import type { EffectRequest } from './effectCapability.js'
import { browserEffect } from './effectPolicy.js'
import { BUILT_IN_BROWSER_MCP_NAME } from './mcp/browserAttachment.js'
import { isNonArrayRecord } from './isRecord.js'
import { scrubCredentialText } from './store.js'

export const MAX_BROWSER_RUN_STEPS = 12
export const MAX_BROWSER_RUN_MS = 60_000
const MAX_SELECTOR_CHARS = 2_000
const MAX_OPTION_CHARS = 1_000
const MAX_WAIT_TEXT_CHARS = 500
const DISPATCH_TIMEOUT_CAP_MS = 30_000
const WAIT_DISPATCH_MARGIN_MS = 2_000
const SNAPSHOT_DIFF_TIMEOUT_MS = 5_000
/** The closing snapshot's deadline once a run has spent its whole budget. */
const SNAPSHOT_OVER_BUDGET_TIMEOUT_MS = 3_000

type WaitState = 'visible' | 'hidden'
export type BrowserSelectArguments = { selector: string; value?: string; label?: string }
export type BrowserWaitArguments = { selector?: string; text?: string; state: WaitState; timeoutMs: number }

/** One step of a run: an action and exactly the arguments of the standalone tool it names. */
export type BrowserRunStep =
  | { action: 'navigate'; url: string }
  | { action: 'type'; selector: string; text: string }
  | ({ action: 'select' } & BrowserSelectArguments)
  | { action: 'click'; selector: string }
  | { action: 'press'; key: string }
  | { action: 'scroll'; deltaX: number; deltaY: number }
  | ({ action: 'wait' } & BrowserWaitArguments)
  | { action: 'snapshot' }

type StepAction = BrowserRunStep['action']

export interface BrowserRunStepSummary {
  index: number
  action: StepAction
  url?: string
  selector?: string
  value?: string
  label?: string
  key?: string
  state?: WaitState
}

export interface BrowserRunCompletedStep extends BrowserRunStepSummary {
  result?: Record<string, unknown>
}

export interface BrowserRunFailedStep extends BrowserRunStepSummary {
  error: string
}

export interface BrowserRunResult {
  ok: boolean
  error?: string
  completed: BrowserRunCompletedStep[]
  failed?: BrowserRunFailedStep
  notRun: BrowserRunStepSummary[]
  url?: string
  title?: string
  snapshot?: unknown
  changes?: BrowserChangeReport
}

export interface BrowserExecutionContext {
  chatId: string
  sessionId: string
  actor: BrowserActor
  turnId: string
  canApprove: boolean
  assertActive: () => void
}

interface BrowserExecutionPorts {
  broker: Pick<BrowserBroker, 'session'>
  effects: Pick<EffectBroker, 'authorize'>
}

const CHANGE_REPORT_TOOLS = new Set<BrowserToolName>([
  'browser_navigate',
  'browser_click',
  'browser_type',
  'browser_select',
  'browser_press',
  'browser_scroll',
  'browser_wait',
])

const stepKeys = (...fields: string[]): ReadonlySet<string> => new Set(['action', ...fields])

/** The keys each step accepts; anything else is refused, so a typo never passes as a no-op. */
const STEP_KEYS: ReadonlyMap<string, ReadonlySet<string>> = new Map(Object.entries({
  navigate: stepKeys('url'),
  type: stepKeys('selector', 'text'),
  select: stepKeys('selector', 'value', 'label'),
  click: stepKeys('selector'),
  press: stepKeys('key'),
  scroll: stepKeys('deltaX', 'deltaY'),
  wait: stepKeys('selector', 'text', 'state', 'timeoutMs'),
  snapshot: stepKeys(),
} satisfies Record<StepAction, ReadonlySet<string>>))

const isFilled = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

export function validateWaitArguments(raw: Record<string, unknown>, label = 'browser_wait'): BrowserWaitArguments {
  const { selector, text } = raw
  if (selector !== undefined && (!isFilled(selector) || selector.length > MAX_SELECTOR_CHARS)) {
    throw new Error(`${label} selector must be a non-empty string up to ${MAX_SELECTOR_CHARS} characters.`)
  }
  if (text !== undefined && (!isFilled(text) || text.length > MAX_WAIT_TEXT_CHARS)) {
    throw new Error(`${label} text must be a non-empty string up to ${MAX_WAIT_TEXT_CHARS} characters.`)
  }
  if (selector === undefined && text === undefined) {
    throw new Error(`${label} needs a selector, text, or both.`)
  }
  const state = raw.state ?? 'visible'
  if (state !== 'visible' && state !== 'hidden') {
    throw new Error(`${label} state must be "visible" or "hidden".`)
  }
  const timeoutMs = raw.timeoutMs ?? BROWSER_WAIT_DEFAULT_MS
  if (!isFiniteNumber(timeoutMs) || timeoutMs < BROWSER_WAIT_MIN_MS || timeoutMs > BROWSER_WAIT_MAX_MS) {
    throw new Error(`${label} timeoutMs must be between ${BROWSER_WAIT_MIN_MS} and ${BROWSER_WAIT_MAX_MS}.`)
  }
  return {
    ...(selector === undefined ? {} : { selector }),
    ...(text === undefined ? {} : { text }),
    state,
    timeoutMs,
  }
}

export function validateSelectArguments(raw: Record<string, unknown>, label = 'browser_select'): BrowserSelectArguments {
  const { selector, value, label: optionLabel } = raw
  if (!isFilled(selector) || selector.length > MAX_SELECTOR_CHARS) {
    throw new Error(`${label} needs a CSS selector.`)
  }
  if (value !== undefined && (typeof value !== 'string' || value.length > MAX_OPTION_CHARS)) {
    throw new Error(`${label} value must be a string up to ${MAX_OPTION_CHARS} characters.`)
  }
  if (optionLabel !== undefined && (typeof optionLabel !== 'string' || optionLabel.length > MAX_OPTION_CHARS)) {
    throw new Error(`${label} label must be a string up to ${MAX_OPTION_CHARS} characters.`)
  }
  if (value === undefined && optionLabel === undefined) {
    throw new Error(`${label} needs an option value or label.`)
  }
  return {
    selector,
    ...(value === undefined ? {} : { value }),
    ...(optionLabel === undefined ? {} : { label: optionLabel }),
  }
}

const stepLabel = (index: number, action: StepAction): string => `Step ${index + 1} (${action})`

function parseStep(item: unknown, index: number): BrowserRunStep {
  if (!isNonArrayRecord(item) || typeof item.action !== 'string') {
    throw new Error(`Step ${index + 1} must be an object with an action.`)
  }
  const action = item.action as StepAction
  const allowed = STEP_KEYS.get(action)
  if (allowed === undefined) {
    throw new Error(`Step ${index + 1} has unsupported browser action ${JSON.stringify(action)}.`)
  }
  for (const key of Object.keys(item)) {
    if (!allowed.has(key)) throw new Error(`${stepLabel(index, action)} does not accept "${key}".`)
  }
  switch (action) {
    case 'navigate':
      if (!isFilled(item.url)) throw new Error(`${stepLabel(index, action)} needs an HTTP or HTTPS URL.`)
      return { action, url: item.url }
    case 'type':
      if (!isFilled(item.selector) || typeof item.text !== 'string') throw new Error(`${stepLabel(index, action)} needs a selector and text.`)
      return { action, selector: item.selector, text: item.text }
    case 'select':
      return { action, ...validateSelectArguments(item, stepLabel(index, action)) }
    case 'click':
      if (!isFilled(item.selector)) throw new Error(`${stepLabel(index, action)} needs a CSS selector.`)
      return { action, selector: item.selector }
    case 'press':
      if (!isFilled(item.key)) throw new Error(`${stepLabel(index, action)} needs a key.`)
      return { action, key: item.key }
    case 'scroll':
      if (!isFiniteNumber(item.deltaX) || !isFiniteNumber(item.deltaY)) {
        throw new Error(`${stepLabel(index, action)} needs numeric deltaX and deltaY values.`)
      }
      return { action, deltaX: item.deltaX, deltaY: item.deltaY }
    case 'wait':
      return { action, ...validateWaitArguments(item, stepLabel(index, action)) }
    case 'snapshot':
      return { action }
  }
}

export function parseBrowserRunSteps(raw: unknown): BrowserRunStep[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`browser_run needs between 1 and ${MAX_BROWSER_RUN_STEPS} steps.`)
  }
  if (raw.length > MAX_BROWSER_RUN_STEPS) {
    throw new Error(`browser_run accepts at most ${MAX_BROWSER_RUN_STEPS} steps per call (received ${raw.length}).`)
  }
  return raw.map(parseStep)
}

/** What a run echoes back of a step: enough to recognise it, never the text it typed. */
function summarizeStep(step: BrowserRunStep, index: number): BrowserRunStepSummary {
  const summary = { index, action: step.action }
  switch (step.action) {
    case 'navigate':
      return { ...summary, url: scrubCredentialText(step.url) }
    case 'type':
    case 'click':
      return { ...summary, selector: step.selector }
    case 'select':
      return {
        ...summary,
        selector: step.selector,
        ...(step.value === undefined ? {} : { value: step.value }),
        ...(step.label === undefined ? {} : { label: step.label }),
      }
    case 'press':
      return { ...summary, key: step.key }
    case 'wait':
      return { ...summary, ...(step.selector === undefined ? {} : { selector: step.selector }), state: step.state }
    case 'scroll':
    case 'snapshot':
      return summary
  }
}

/** The part of a host answer a step returns; the change report says what happened on the page. */
function compactStepResult(step: BrowserRunStep, raw: unknown): Record<string, unknown> | undefined {
  if (!isNonArrayRecord(raw)) return undefined
  const kept: Record<string, unknown> = {}
  switch (step.action) {
    case 'navigate':
      if (typeof raw.url === 'string') kept.url = scrubCredentialText(raw.url)
      if (typeof raw.title === 'string') kept.title = scrubCredentialText(raw.title)
      break
    case 'select':
      if (typeof raw.value === 'string') kept.value = raw.value
      if (typeof raw.label === 'string') kept.label = raw.label
      break
    case 'wait':
      if (typeof raw.elapsedMs === 'number') kept.elapsedMs = raw.elapsedMs
      break
    default:
      break
  }
  return Object.keys(kept).length > 0 ? kept : undefined
}

const PAGE_TAKEN_MESSAGES: readonly string[] = [
  BROWSER_HUMAN_INTERRUPTED_MESSAGE,
  BROWSER_AGENT_STOPPED_MESSAGE,
  BROWSER_TAB_CHANGED_MESSAGE,
]
const HOST_GONE_FRAGMENTS = ['desktop app closed', 'host is connected', 'host was replaced', 'browser session were closed']

/** The user or the host took the page away, so nothing may read it again for this call. */
function pageWasTaken(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return PAGE_TAKEN_MESSAGES.includes(message) || HOST_GONE_FRAGMENTS.some((fragment) => message.includes(fragment))
}

/** A snapshot for a change report: best effort, because a report is never worth failing an action. */
async function trySnapshot(session: HeldBrowser, timeoutMs = SNAPSHOT_DIFF_TIMEOUT_MS): Promise<unknown> {
  try {
    return await session.dispatch('browser_snapshot', {}, { timeoutMs })
  } catch {
    return undefined
  }
}

function effectRequest(
  context: BrowserExecutionContext,
  tool: BrowserToolName,
  loadReviewArguments: () => Promise<unknown>,
): EffectRequest {
  return {
    chatId: context.chatId,
    agentId: context.actor.id,
    turnId: context.turnId,
    canApprove: context.canApprove,
    connector: { id: 'builtin_browser', name: BUILT_IN_BROWSER_MCP_NAME },
    tool,
    effect: browserEffect(tool),
    loadReviewArguments,
  }
}

/**
 * Runs one standalone browser tool through the broker and effect policy, attaching a
 * bounded change report to action tools so the agent often needs no extra snapshot.
 */
export async function executeBrowserAction(
  { broker, effects }: BrowserExecutionPorts,
  context: BrowserExecutionContext,
  tool: BrowserToolName,
  action: Record<string, unknown>,
): Promise<unknown> {
  const arguments_ =
    tool === 'browser_wait' ? validateWaitArguments(action)
      : tool === 'browser_select' ? validateSelectArguments(action)
        : action
  const reportsChanges = CHANGE_REPORT_TOOLS.has(tool)
  return broker.session(context.sessionId, { ...context.actor, turnId: context.turnId }, async (session) => {
    context.assertActive()
    const before = reportsChanges ? await trySnapshot(session) : undefined
    // The snapshot just taken also serves the first review; a later review reads the page again.
    let unreviewed = before
    await effects.authorize(effectRequest(context, tool, async () => {
      const snapshot = unreviewed ?? await session.snapshot()
      unreviewed = undefined
      return browserReviewArguments(tool, arguments_, snapshot)
    }), { waitForHuman: (wait) => session.waitForHuman(wait, { samePage: true }) })
    context.assertActive()
    const result = await session.dispatch(tool, arguments_)
    if (!reportsChanges || !isNonArrayRecord(result)) return result
    return { ...result, changes: summarizeBrowserChanges(before, await trySnapshot(session)) }
  })
}

/**
 * Runs an ordered list of browser steps in one broker session, stopping at the first
 * failure. Every step crosses `effects.authorize` with the same classification, live
 * review snapshot, approval card, and unattended-turn refusal as calling that step alone.
 * Active execution time is bounded; time waiting on a human approval card pauses the
 * execution clock while releasing the browser lock.
 */
export async function executeBrowserRun(
  {
    broker,
    effects,
    maxRunMs = MAX_BROWSER_RUN_MS,
    now = Date.now,
  }: BrowserExecutionPorts & { maxRunMs?: number; now?: () => number },
  context: BrowserExecutionContext,
  rawArguments: Record<string, unknown>,
): Promise<BrowserRunResult> {
  const steps = parseBrowserRunSteps(rawArguments.steps)
  const summaries = steps.map(summarizeStep)
  return broker.session(context.sessionId, { ...context.actor, turnId: context.turnId }, async (session) => {
    const runId = `run_${randomUUID()}`
    const startedAt = now()
    let humanWaitMs = 0
    const budgetLeftMs = () => maxRunMs - (now() - startedAt - humanWaitMs)
    const overBudget = (index: number) => new Error(
      `Browser run exceeded its ${Math.round(maxRunMs / 1000)}s time limit before step ${index + 1} (${steps[index]!.action}).`,
    )

    /** Authorizes and dispatches one step exactly as its standalone tool, within the run's budget. */
    const runStep = async (step: BrowserRunStep, index: number): Promise<unknown> => {
      if (budgetLeftMs() <= 0) throw overBudget(index)
      const { action, ...arguments_ } = step
      const tool: BrowserToolName = `browser_${action}`
      await effects.authorize(
        effectRequest(context, tool, async () => browserReviewArguments(tool, arguments_, await session.snapshot())),
        {
          waitForHuman: (wait) => session.waitForHuman(async () => {
            const pausedAt = now()
            try { return await wait() }
            finally { humanWaitMs += now() - pausedAt }
          }, { samePage: true }),
        },
      )
      context.assertActive()

      const leftMs = budgetLeftMs()
      if (step.action !== 'wait') {
        if (leftMs <= 0) throw overBudget(index)
        // Never shorten a non-wait step's broker timeout below the normal host budget, so
        // a write cannot still land after the run reports it failed.
        return session.dispatch(tool, arguments_, { timeoutMs: DISPATCH_TIMEOUT_CAP_MS, runId })
      }
      if (leftMs < BROWSER_WAIT_MIN_MS) throw overBudget(index)
      const timeoutMs = Math.min(step.timeoutMs, Math.floor(leftMs))
      // A small grace margin, so the page's clear timeout error always wins over the broker timer.
      const dispatchTimeoutMs = Math.min(DISPATCH_TIMEOUT_CAP_MS, timeoutMs + WAIT_DISPATCH_MARGIN_MS)
      return session.dispatch(tool, { ...arguments_, timeoutMs }, { timeoutMs: dispatchTimeoutMs, runId })
    }

    context.assertActive()
    const initialSnapshot = await trySnapshot(session)
    let baselineSnapshot = initialSnapshot
    let closingSnapshot: unknown
    let pageTaken = false
    const completed: BrowserRunCompletedStep[] = []
    let failed: BrowserRunFailedStep | undefined

    for (const [index, step] of steps.entries()) {
      context.assertActive()
      try {
        const answer = await runStep(step, index)
        const result = compactStepResult(step, answer)
        completed.push({ ...summaries[index]!, ...(result === undefined ? {} : { result }) })
        if (step.action === 'snapshot') closingSnapshot = answer
        // When navigate is followed by further interactions, measure the final diff from
        // the newly loaded page so form results are not buried under static page text.
        if (step.action === 'navigate' && index < steps.length - 1) {
          const leftMs = budgetLeftMs()
          const loaded = leftMs > 0
            ? await trySnapshot(session, Math.min(SNAPSHOT_DIFF_TIMEOUT_MS, Math.ceil(leftMs)))
            : undefined
          if (loaded !== undefined) baselineSnapshot = loaded
        }
      } catch (error: unknown) {
        if (error instanceof InvalidBrowserCapabilityError) throw error
        pageTaken = pageWasTaken(error)
        failed = {
          ...summaries[index]!,
          error: error instanceof Error ? error.message : 'The browser step failed.',
        }
        break
      }
    }

    let afterSnapshot: unknown
    let changes: BrowserChangeReport | undefined
    if (!pageTaken && completed.length > 0) {
      if (completed.at(-1)?.action === 'snapshot' && closingSnapshot !== undefined) {
        afterSnapshot = closingSnapshot
      } else {
        const leftMs = budgetLeftMs()
        afterSnapshot = await trySnapshot(
          session,
          leftMs > 0 ? Math.min(SNAPSHOT_DIFF_TIMEOUT_MS, Math.ceil(leftMs)) : SNAPSHOT_OVER_BUDGET_TIMEOUT_MS,
        )
      }
      // The diff starts at the last page a navigate step loaded, yet names where the run began.
      const initial = parseBrowserSnapshot(initialSnapshot)
      changes = summarizeBrowserChanges(
        baselineSnapshot,
        afterSnapshot,
        initial === undefined ? {} : { initialUrl: initial.url, initialTitle: initial.title },
      )
    }
    const after = parseBrowserSnapshot(afterSnapshot)

    return {
      ok: failed === undefined,
      ...(failed === undefined ? {} : { error: failed.error, failed }),
      completed,
      notRun: failed === undefined ? [] : summaries.slice(failed.index + 1),
      ...(after === undefined ? {} : {
        url: scrubCredentialText(after.url),
        title: scrubCredentialText(after.title),
      }),
      ...(closingSnapshot === undefined ? {} : { snapshot: closingSnapshot }),
      ...(changes === undefined ? {} : { changes }),
    }
  })
}
