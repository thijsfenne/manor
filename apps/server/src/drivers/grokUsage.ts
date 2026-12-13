import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod/v4'
import { EffortSchema, GROK_MODEL_PREFIX, type Effort, type ListedModel, type ProviderUsage } from '@manor/contracts'
import { childProcessEnv } from '../childEnv.js'
import type { GrokChildLike, GrokSpawnFn } from './grokDriver.js'
import { isRecord } from '../mcp/stdio.js'
import { cliShutdownStarted, terminateCliTree, trackCliChild } from './childTermination.js'

/**
 * Grok's own ACP billing extension, which backs the Usage limit tab in `/usage`, and the
 * access it reports for the account, which backs the CLI's "subscription required" screen.
 */

const PROBE_TIMEOUT_MS = 10_000
const INITIALIZE_ID = 1
const BILLING_ID = 2
const AUTHENTICATE_ID = 3
/** How long a billing answer waits for the access report, which comes a moment later. */
const ACCESS_GRACE_MS = 4_000
const SAVED_LOGIN = 'cached_token'

const InitializeReplySchema = z.object({ result: z.object({ authMethods: z.array(z.object({ id: z.string() })) }) })

/** Sent by the CLI after it looked the account up. Every field is null when it could not. */
const AccessSchema = z.object({
  method: z.literal('_x.ai/settings/update'),
  params: z.object({ allow_access: z.boolean(), subscription_tier_display: z.string().nullish() }),
})

/**
 * Probed on grok 1.0.106 against a local server: an account refused for want of a plan
 * reports `allow_access: false` and no plan name; offline and server errors report null.
 * Refused with a plan name is something else, so it says nothing about the subscription.
 */
export function grokSubscription(payload: unknown): ProviderUsage['subscription'] {
  const access = AccessSchema.safeParse(payload)
  if (!access.success) return undefined
  if (access.data.params.allow_access) return 'active'
  return access.data.params.subscription_tier_display ? undefined : 'ended'
}

/** Sent by the CLI just before the access report, once it read what this account may run. */
const ModelsUpdateSchema = z.object({
  method: z.literal('_x.ai/models/update'),
  params: z.object({
    availableModels: z.array(z.object({
      modelId: z.string().min(1),
      name: z.string().nullish(),
      _meta: z.object({
        totalContextTokens: z.number().int().positive().nullish().catch(undefined),
        reasoningEfforts: z.array(z.object({ value: z.string() })).nullish().catch(undefined),
      }).nullish().catch(undefined),
    })),
  }),
})

/**
 * The other brands in the account's list, or undefined where it names no model at all: the
 * CLI also sends an empty list when its lookup failed. Grok's own models Manor knows itself,
 * and `auto` would leave the choice to the CLI.
 */
export function grokListedModels(payload: unknown): ListedModel[] | undefined {
  const update = ModelsUpdateSchema.safeParse(payload)
  if (!update.success || update.data.params.availableModels.length === 0) return undefined
  return update.data.params.availableModels
    .filter(({ modelId }) => !/^(grok-|auto|default$)/.test(modelId))
    .map(({ modelId, name, _meta }) => {
      const efforts = (_meta?.reasoningEfforts ?? []).map(({ value }) => EffortSchema.safeParse(value))
        .flatMap((effort): Effort[] => effort.success ? [effort.data] : [])
      return {
        value: `${GROK_MODEL_PREFIX}${modelId}`,
        label: name?.trim() || modelId,
        // A model without levels still needs one row in the picker.
        efforts: efforts.length > 0 ? efforts : ['high'],
        ...(_meta?.totalContextTokens ? { contextTokens: _meta.totalContextTokens } : {}),
      }
    })
}

const BillingReplySchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  result: z.object({
    config: z.object({
      creditUsagePercent: z.number().optional(),
      currentPeriod: z.object({
        type: z.string(),
        start: z.string(),
        end: z.string(),
      }).optional(),
    }).optional(),
    subscription_tier: z.string().optional(),
  }).optional(),
  error: z.unknown().optional(),
})

const unavailable = (fetchedAt: number): ProviderUsage => ({
  provider: 'grok',
  status: 'unavailable',
  fetchedAt,
  windows: [],
})

export function grokWindowLabel(type: string): string {
  if (type === 'USAGE_PERIOD_TYPE_WEEKLY') return 'Weekly limit'
  if (type === 'USAGE_PERIOD_TYPE_MONTHLY') return 'Monthly limit'
  return type
}

/** The CLI omits a zero percentage; its own Usage tab renders that omission as 0%. */
export function providerUsageFromGrok(payload: unknown, fetchedAt: number): ProviderUsage {
  const parsed = BillingReplySchema.safeParse(payload)
  const data = parsed.success ? parsed.data : undefined
  const period = data?.result?.config?.currentPeriod
  if (period === undefined) return unavailable(fetchedAt)
  const startsAt = Date.parse(period.start)
  const resetsAt = Date.parse(period.end)
  if (!Number.isFinite(startsAt) || !Number.isFinite(resetsAt) || resetsAt <= startsAt) {
    return unavailable(fetchedAt)
  }
  const usedPercent = data?.result?.config?.creditUsagePercent ?? 0

  return {
    provider: 'grok',
    status: 'ok',
    ...(data?.result?.subscription_tier === undefined
      ? {}
      : { plan: data.result.subscription_tier }),
    fetchedAt,
    windows: [{
      label: grokWindowLabel(period.type),
      usedPercent,
      resetsAt,
      startsAt,
      minutes: Math.round((resetsAt - startsAt) / 60_000),
    }],
  }
}

const defaultSpawn: GrokSpawnFn = (command, args, options) =>
  spawn(command, [...args], { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'] })

export interface GrokUsageProbeOptions {
  command: string
  spawnFn?: GrokSpawnFn
  cwd: string
  now?: () => number
  timeoutMs?: number
  accessGraceMs?: number
  usageHome?: string
  grokHome?: string
  /** The other brands this account offers; not called when the CLI could not tell. */
  onModels?: (models: ListedModel[]) => void
}

/** Handshake and ask only; creating a chat session would load tools for no reason. */
export async function readGrokProviderUsage(options: GrokUsageProbeOptions): Promise<ProviderUsage> {
  const now = options.now ?? Date.now
  const usageHome = options.usageHome ?? path.join(os.homedir(), '.manor', 'grok-usage-home')
  const grokHome = options.grokHome ?? path.join(os.homedir(), '.grok')
  try {
    await mkdir(usageHome, { recursive: true })
  } catch {
    return unavailable(now())
  }

  let child: GrokChildLike
  try {
    if (cliShutdownStarted()) return unavailable(now())
    child = (options.spawnFn ?? defaultSpawn)(options.command, ['agent', '--no-leader', 'stdio'], {
      cwd: options.cwd,
      // HOME prevents compatibility discovery of the user's other tools. GROK_HOME is
      // the real login home: unlike a copied token, it can be refreshed safely.
      env: childProcessEnv(process.env, [], { HOME: usageHome, GROK_HOME: grokHome }),
    })
    trackCliChild(child)
  } catch {
    return unavailable(now())
  }

  return await new Promise<ProviderUsage>((resolve) => {
    let settled = false
    let buffer = ''
    let billing: ProviderUsage | undefined
    let subscription: ProviderUsage['subscription']
    let listed: ListedModel[] | undefined
    /** The CLI will report the account's access, so the billing answer waits for it. */
    let accessPending = false
    let grace: NodeJS.Timeout | undefined
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(grace)
      void terminateCliTree(child)
      // A list with only Grok in it can be the CLI's own fallback, unless the account answered too.
      if (listed !== undefined && (listed.length > 0 || subscription === 'active')) options.onModels?.(listed)
      resolve({ ...(billing ?? unavailable(now())), ...(subscription === undefined ? {} : { subscription }) })
    }
    const timer = setTimeout(finish, options.timeoutMs ?? PROBE_TIMEOUT_MS)
    timer.unref?.()
    const send = (message: unknown) => {
      try {
        child.stdin?.write(`${JSON.stringify(message)}\n`)
      } catch {
        finish()
      }
    }

    child.stdout?.setEncoding?.('utf8')
    child.stdout?.on('data', (chunk: string | Buffer) => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (line.trim().length === 0) continue
        let payload: unknown
        try {
          payload = JSON.parse(line)
        } catch {
          continue
        }
        if (isRecord(payload) && payload['method'] === '_x.ai/models/update') {
          listed = grokListedModels(payload) ?? listed
          continue
        }
        if (isRecord(payload) && payload['method'] === '_x.ai/settings/update') {
          subscription = grokSubscription(payload)
          accessPending = false
          if (billing !== undefined) return finish()
          continue
        }
        const reply = BillingReplySchema.safeParse(payload)
        if (!reply.success || reply.data.id === undefined) continue
        if (reply.data.id === INITIALIZE_ID) {
          send({ jsonrpc: '2.0', id: BILLING_ID, method: '_x.ai/billing', params: {} })
          // Only with a saved login: without one this request starts a browser sign-in.
          const initialized = InitializeReplySchema.safeParse(payload)
          if (initialized.success && initialized.data.result.authMethods.some((method) => method.id === SAVED_LOGIN)) {
            accessPending = true
            send({ jsonrpc: '2.0', id: AUTHENTICATE_ID, method: 'authenticate', params: { methodId: SAVED_LOGIN } })
          }
          continue
        }
        if (reply.data.id === BILLING_ID) {
          billing = providerUsageFromGrok(payload, now())
          if (!accessPending) return finish()
          grace = setTimeout(finish, options.accessGraceMs ?? ACCESS_GRACE_MS)
        }
      }
    })

    child.stderr?.resume?.()
    child.on('error', finish)
    child.stdin?.on('error', finish)
    child.on('close', finish)
    send({
      jsonrpc: '2.0',
      id: INITIALIZE_ID,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'manor', version: '0.0.0' },
      },
    })
  })
}
