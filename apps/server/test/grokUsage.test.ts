import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { ListedModel } from '@manor/contracts'
import {
  grokListedModels,
  grokSubscription,
  grokWindowLabel,
  providerUsageFromGrok,
  readGrokProviderUsage,
} from '../src/drivers/grokUsage.js'

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly stdin = new PassThrough()
  killed = false

  kill(): boolean {
    this.killed = true
    return true
  }
}

const liveReply = {
  jsonrpc: '2.0',
  id: 2,
  result: {
    config: {
      currentPeriod: {
        type: 'USAGE_PERIOD_TYPE_WEEKLY',
        start: '2026-08-23T17:50:34.207953+00:00',
        end: '2026-08-30T17:50:34.207953+00:00',
      },
      onDemandCap: { val: 0 },
      onDemandUsed: { val: 0 },
    },
    subscription_tier: 'SuperGrok Heavy',
  },
}

describe('providerUsageFromGrok', () => {
  it('maps the live weekly response and mirrors the CLI\'s omitted-zero behaviour', () => {
    expect(providerUsageFromGrok(liveReply, 1_000)).toEqual({
      provider: 'grok',
      status: 'ok',
      plan: 'SuperGrok Heavy',
      fetchedAt: 1_000,
      windows: [{
        label: 'Weekly limit',
        usedPercent: 0,
        startsAt: Date.parse('2026-08-23T17:50:34.207953+00:00'),
        resetsAt: Date.parse('2026-08-30T17:50:34.207953+00:00'),
        minutes: 10_080,
      }],
    })
  })

  it('keeps a reported percentage and labels monthly windows', () => {
    const usage = providerUsageFromGrok({
      id: 2,
      result: {
        config: {
          creditUsagePercent: 42,
          currentPeriod: { type: 'USAGE_PERIOD_TYPE_MONTHLY', start: '2026-08-01', end: '2026-09-01' },
        },
      },
    }, 2_000)
    expect(usage.windows[0]).toMatchObject({ label: 'Monthly limit', usedPercent: 42 })
    expect(grokWindowLabel('FUTURE_WINDOW')).toBe('FUTURE_WINDOW')
  })

  it('is unavailable for a missing or invalid period', () => {
    expect(providerUsageFromGrok({}, 1).status).toBe('unavailable')
    expect(providerUsageFromGrok({ id: 2, result: { config: {
      currentPeriod: { type: 'WEEKLY', start: 'bad', end: 'also bad' },
    } } }, 1).status).toBe('unavailable')
  })
})

/** What grok 1.0.106 sends after `authenticate`, recorded against a local server. */
const access = (allow: boolean | null, tier: string | null) => ({
  jsonrpc: '2.0',
  method: '_x.ai/settings/update',
  params: { allow_access: allow, gate_message: allow === false ? 'Upgrade' : null, subscription_tier_display: tier },
})

describe('grokSubscription', () => {
  it('reads an ended plan only from a refused account without a plan', () => {
    expect(grokSubscription(access(false, null))).toBe('ended')
    expect(grokSubscription(access(false, 'SuperGrok'))).toBeUndefined()
  })

  it('reads a running plan, cancelled or not, and a free account that is let in as active', () => {
    expect(grokSubscription(access(true, 'SuperGrok'))).toBe('active')
    expect(grokSubscription(access(true, null))).toBe('active')
  })

  it('reads nothing from a lookup that failed', () => {
    expect(grokSubscription(access(null, null))).toBeUndefined()
    expect(grokSubscription({ method: '_x.ai/settings/update', params: {} })).toBeUndefined()
  })
})

describe('the subscription beside a reading', () => {
  /** A signed-in CLI that answers billing with `billing` and then reports `report`. */
  const read = async (billing: unknown, report?: unknown) => {
    const child = new FakeChild()
    let written = ''
    child.stdin.on('data', (chunk: Buffer) => { written += chunk.toString('utf8') })
    const usage = readGrokProviderUsage({
      command: 'grok', cwd: '/tmp', usageHome: '/tmp/manor-grok-usage', grokHome: '/tmp/real-grok-home',
      accessGraceMs: 20, spawnFn: () => child,
    })
    await vi.waitFor(() => expect(written).toContain('"method":"initialize"'))
    child.stdout.write(`${JSON.stringify({ id: 1, result: { authMethods: [{ id: 'cached_token' }, { id: 'grok.com' }] } })}\n`)
    await vi.waitFor(() => expect(written).toContain('"methodId":"cached_token"'))
    child.stdout.write(`${JSON.stringify(billing)}\n`)
    if (report !== undefined) child.stdout.write(`${JSON.stringify(report)}\n`)
    return usage
  }

  it('reports an ended plan even when billing has no answer', async () => {
    expect(await read({ id: 2, error: { code: -32000 } }, access(false, null))).toMatchObject({ status: 'unavailable', subscription: 'ended' })
  })

  it('keeps a spent limit an ordinary reading of a running plan', async () => {
    const spent = { ...liveReply, result: { ...liveReply.result, config: { ...liveReply.result.config, creditUsagePercent: 100 } } }
    const usage = await read(spent, access(true, 'SuperGrok'))
    expect(usage).toMatchObject({ status: 'ok', subscription: 'active' })
    expect(usage.windows[0]?.usedPercent).toBe(100)
  })

  it('says nothing about the plan when the CLI could not look it up or stays silent', async () => {
    expect(await read({ id: 2, error: { code: -32000 } }, access(null, null))).not.toHaveProperty('subscription')
    const silent = await read(liveReply)
    expect(silent.status).toBe('ok')
    expect(silent).not.toHaveProperty('subscription')
  })
})

describe('readGrokProviderUsage', () => {
  it('returns unavailable when child stdin breaks', async () => {
    const child = new FakeChild()
    let spawned = false
    const usage = readGrokProviderUsage({
      command: 'grok', cwd: '/tmp', usageHome: '/tmp/manor-grok-usage',
      grokHome: '/tmp/real-grok-home', spawnFn: () => { spawned = true; return child },
    })
    await vi.waitFor(() => expect(spawned).toBe(true))
    child.stdin.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' }))
    expect((await usage).status).toBe('unavailable')
  })

  it('initializes ACP, asks billing directly, and kills the child', async () => {
    const child = new FakeChild()
    let written = ''
    child.stdin.on('data', (chunk: Buffer) => {
      written += chunk.toString('utf8')
    })
    let args: readonly string[] = []
    let env: NodeJS.ProcessEnv = {}

    const usage = readGrokProviderUsage({
      command: 'grok',
      cwd: '/tmp',
      usageHome: '/tmp/manor-grok-usage',
      grokHome: '/tmp/real-grok-home',
      now: () => 3_000,
      spawnFn: (_command, spawnArgs, options) => {
        args = spawnArgs
        env = options.env
        return child
      },
    })

    await vi.waitFor(() => expect(args).toEqual(['agent', '--no-leader', 'stdio']))
    expect(env.HOME).toBe('/tmp/manor-grok-usage')
    expect(env.GROK_HOME).toBe('/tmp/real-grok-home')
    expect(written).toContain('"method":"initialize"')

    child.stdout.write(`${JSON.stringify({ id: 1, result: { protocolVersion: 1 } })}\n`)
    await new Promise((resolve) => setImmediate(resolve))
    expect(written).toContain('"method":"_x.ai/billing"')
    // No saved login offered: authenticating now would open a browser.
    expect(written).not.toContain('"method":"authenticate"')

    child.stdout.write(`${JSON.stringify({ method: '_x.ai/settings/update', params: {} })}\n`)
    child.stdout.write(`${JSON.stringify(liveReply)}\n`)
    expect((await usage).windows[0]?.label).toBe('Weekly limit')
    expect(child.killed).toBe(true)
  })

  it('is unavailable when ACP exits without a billing reply', async () => {
    const child = new FakeChild()
    let spawned = false
    const usage = readGrokProviderUsage({
      command: 'grok',
      cwd: '/tmp',
      usageHome: '/tmp/manor-grok-usage',
      grokHome: '/tmp/real-grok-home',
      now: () => 4_000,
      spawnFn: () => {
        spawned = true
        return child
      },
    })
    await vi.waitFor(() => expect(spawned).toBe(true))
    child.emit('close', 1)
    expect((await usage).status).toBe('unavailable')
  })
})

/** The shape grok 1.0.112 sends after `authenticate`, with made-up other brands in it. */
const modelsUpdate = (...models: { modelId: string; [key: string]: unknown }[]) =>
  ({ jsonrpc: '2.0', method: '_x.ai/models/update', params: { currentModelId: 'grok-4.7', availableModels: models } })
const grokRow = { modelId: 'grok-4.7', name: 'Grok 4.7', _meta: { totalContextTokens: 1_000_000, reasoningEfforts: [{ value: 'high' }] } }
const museRow = { modelId: 'muse-wonder-1.0', name: 'Muse Wonder', _meta: { totalContextTokens: 400_000, reasoningEfforts: [{ value: 'low' }, { value: 'max' }, { value: 'odd' }] } }

describe('the other models an account offers', () => {
  it('takes every brand but Grok itself, with its levels and window', () => {
    expect(grokListedModels(modelsUpdate(
      grokRow, { modelId: 'default', name: 'Auto' }, { modelId: 'auto', name: 'Auto' }, museRow, { modelId: 'claude-opus-5-5' },
    ))).toEqual([
      { value: 'grok:muse-wonder-1.0', label: 'Muse Wonder', efforts: ['low', 'max'], contextTokens: 400_000 },
      { value: 'grok:claude-opus-5-5', label: 'claude-opus-5-5', efforts: ['high'] },
    ])
  })

  it('reads nothing from the empty list of a failed lookup', () => {
    expect(grokListedModels(modelsUpdate())).toBeUndefined()
    expect(grokListedModels({ method: '_x.ai/models/update', params: null })).toBeUndefined()
  })

  const read = async (...frames: unknown[]) => {
    const child = new FakeChild()
    let written = ''
    child.stdin.on('data', (chunk: Buffer) => { written += chunk.toString('utf8') })
    const heard: ListedModel[][] = []
    const usage = readGrokProviderUsage({
      command: 'grok', cwd: '/tmp', usageHome: '/tmp/manor-grok-usage', grokHome: '/tmp/real-grok-home',
      accessGraceMs: 20, spawnFn: () => child, onModels: (models) => heard.push(models),
    })
    await vi.waitFor(() => expect(written).toContain('"method":"initialize"'))
    for (const frame of [{ id: 1, result: { authMethods: [{ id: 'cached_token' }] } }, liveReply, ...frames]) {
      child.stdout.write(`${JSON.stringify(frame)}\n`)
    }
    await usage
    return heard
  }

  it('passes on a list, and an account that has only Grok once it is known to be let in', async () => {
    expect(await read(modelsUpdate(grokRow, museRow), access(true, null))).toEqual([[expect.objectContaining({ value: 'grok:muse-wonder-1.0' })]])
    expect(await read(modelsUpdate(grokRow), access(true, null))).toEqual([[]])
  })

  it('keeps the last list when the CLI could not look the account up', async () => {
    expect(await read(modelsUpdate(), access(true, null))).toEqual([])
    expect(await read(modelsUpdate(grokRow), access(null, null))).toEqual([])
    expect(await read(modelsUpdate(grokRow))).toEqual([])
    expect(await read()).toEqual([])
  })
})
