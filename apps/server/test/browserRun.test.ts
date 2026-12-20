import { createServer } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { BrowserBroker, type BrowserHostSocket } from '../src/browserBroker.js'
import { MAX_BROWSER_DIFF_CHARS, summarizeBrowserChanges } from '../src/browserDiff.js'
import {
  MAX_BROWSER_RUN_STEPS,
  executeBrowserAction,
  executeBrowserRun,
  parseBrowserRunSteps,
} from '../src/browserRun.js'
import { EffectBroker } from '../src/effectBroker.js'
import { browserMcpServer } from '../src/mcp/browserServer.js'
import { BROWSER_WAIT_MAX_MS, type UserInputAnswers } from '@manor/contracts'

const actor = { id: 'sage', name: 'Sage' }
const baseContext = (overrides: Partial<{ canApprove: boolean; assertActive: () => void }> = {}) => ({
  chatId: 'chat_1',
  sessionId: 'chat_1',
  actor,
  turnId: 'turn_1',
  canApprove: overrides.canApprove ?? true,
  assertActive: overrides.assertActive ?? (() => {}),
})

const pageSnapshot = (overrides: Record<string, unknown> = {}) => ({
  url: 'http://127.0.0.1:4444/form',
  title: 'Order form',
  focusedSelector: '#name',
  visibleText: 'Order form\nName\nPlan\nSubmit',
  interactiveElements: [
    { selector: '#name', tag: 'input', type: 'text', label: 'Name', bounds: { x: 0, y: 0, width: 100, height: 30 } },
    {
      selector: '#plan',
      tag: 'select',
      label: 'Plan',
      value: 'starter',
      options: [
        { value: 'starter', label: 'Starter', selected: true },
        { value: 'pro', label: 'Pro' },
      ],
      bounds: { x: 0, y: 40, width: 100, height: 30 },
    },
    { selector: '#submit', tag: 'button', text: 'Submit', bounds: { x: 0, y: 80, width: 100, height: 30 } },
  ],
  console: [],
  ...overrides,
})

interface HostRequest {
  requestId: string
  tool: string
  arguments: Record<string, unknown>
  runId?: string
}

function fakeDesktop(
  broker: BrowserBroker,
  handler: (request: HostRequest) => { ok: true; result: unknown } | { ok: false; error: string } | Promise<{ ok: true; result: unknown } | { ok: false; error: string }>,
): { requests: HostRequest[]; socket: BrowserHostSocket } {
  const requests: HostRequest[] = []
  const socket: BrowserHostSocket = {
    send(payload) {
      const parsed = JSON.parse(payload) as HostRequest
      requests.push(parsed)
      queueMicrotask(async () => {
        const answer = await handler(parsed)
        broker.settle(socket, { requestId: parsed.requestId, ...answer })
      })
    },
  }
  broker.register(socket)
  return { requests, socket }
}

describe('summarizeBrowserChanges', () => {
  it('reports URL, title, text, control changes and new console errors concisely', () => {
    const before = pageSnapshot()
    const after = pageSnapshot({
      url: 'http://127.0.0.1:4444/done',
      title: 'Order confirmed',
      visibleText: 'Order form\nOrder #4821 confirmed for Ada',
      interactiveElements: [
        { selector: '#plan', tag: 'select', label: 'Plan', value: 'pro', bounds: { x: 0, y: 40, width: 100, height: 30 } },
        { selector: '#receipt', tag: 'a', text: 'View receipt', bounds: { x: 0, y: 120, width: 100, height: 30 } },
      ],
      console: [{ level: 'error', text: 'Analytics beacon failed', timestamp: 100 }],
    })
    const report = summarizeBrowserChanges(before, after)
    expect(report.status).toBe('changed')
    expect(report.url).toEqual({ from: 'http://127.0.0.1:4444/form', to: 'http://127.0.0.1:4444/done' })
    expect(report.title).toEqual({ from: 'Order form', to: 'Order confirmed' })
    expect(report.textAdded).toEqual(['Order #4821 confirmed for Ada'])
    expect(report.textRemoved).toEqual(['Name', 'Plan', 'Submit'])
    expect(report.controlsAdded).toEqual([
      { selector: '#plan', tag: 'select', label: 'Plan', value: 'pro' },
      { selector: '#receipt', tag: 'a', text: 'View receipt' },
    ])
    expect(report.newErrors).toEqual([{ level: 'error', text: 'Analytics beacon failed' }])
    expect(JSON.stringify(report).length).toBeLessThanOrEqual(MAX_BROWSER_DIFF_CHARS)
  })

  it('says plainly when nothing visible changed', () => {
    const snap = pageSnapshot()
    expect(summarizeBrowserChanges(snap, snap)).toEqual({
      status: 'unchanged',
      summary: 'No visible page change.',
    })
  })

  it('says plainly when the change is too large to summarise and stays bounded', () => {
    const before = pageSnapshot({ visibleText: 'Intro' })
    const after = pageSnapshot({
      visibleText: Array.from({ length: 80 }, (_, index) => `Row ${index}: ${'details '.repeat(12)}`).join('\n'),
    })
    const report = summarizeBrowserChanges(before, after)
    expect(report.status).toBe('too_large')
    expect(report.summary).toContain('too much to summarise')
    expect(report.summary).toContain('browser_snapshot')
    expect(report.truncated).toBe(true)
    expect(report.counts?.textAdded).toBe(80)
    expect(JSON.stringify(report).length).toBeLessThanOrEqual(MAX_BROWSER_DIFF_CHARS)
  })

  it('scrubs credential shapes and never includes password field values', () => {
    const before = pageSnapshot()
    const after = pageSnapshot({
      visibleText: 'Order form\nToken sk-1234567890abcdefghijklmno\nAuth Bearer secret_token_value_123456',
      interactiveElements: [
        ...pageSnapshot().interactiveElements,
        { selector: '#pw', tag: 'input', type: 'password', label: 'Password', value: 'MyTopSecret99', bounds: { x: 0, y: 0, width: 100, height: 30 } },
      ],
    })
    const report = summarizeBrowserChanges(before, after)
    const serialized = JSON.stringify(report)
    expect(serialized).not.toContain('sk-1234567890abcdefghijklmno')
    expect(serialized).not.toContain('secret_token_value_123456')
    expect(serialized).not.toContain('MyTopSecret99')
    expect(serialized).toContain('[redacted]')
  })

  it('returns unavailable cleanly when snapshots are missing', () => {
    expect(summarizeBrowserChanges(undefined, pageSnapshot())).toEqual({
      status: 'unavailable',
      summary: 'Change report unavailable on this page.',
    })
  })
})

describe('parseBrowserRunSteps bounds', () => {
  it('enforces the step count and wait timeout bounds and rejects unsupported actions', () => {
    expect(() => parseBrowserRunSteps([])).toThrow(`between 1 and ${MAX_BROWSER_RUN_STEPS}`)
    const tooMany = Array.from({ length: MAX_BROWSER_RUN_STEPS + 1 }, () => ({ action: 'scroll', deltaX: 0, deltaY: 100 }))
    expect(() => parseBrowserRunSteps(tooMany)).toThrow(`at most ${MAX_BROWSER_RUN_STEPS}`)
    const exactMax = Array.from({ length: MAX_BROWSER_RUN_STEPS }, () => ({ action: 'scroll', deltaX: 0, deltaY: 100 }))
    expect(parseBrowserRunSteps(exactMax)).toHaveLength(MAX_BROWSER_RUN_STEPS)
    expect(() => parseBrowserRunSteps([{ action: 'fill_login' }])).toThrow('unsupported browser action')
    expect(() => parseBrowserRunSteps([{ action: 'wait', selector: '#ok', timeoutMs: BROWSER_WAIT_MAX_MS + 1 }])).toThrow(`${BROWSER_WAIT_MAX_MS}`)
    expect(() => parseBrowserRunSteps([{ action: 'wait', selector: '#ok', timeoutMs: 50 }])).toThrow('between 100')
    expect(() => parseBrowserRunSteps([{ action: 'click', selector: '#go', url: 'https://evil.test' }])).toThrow('does not accept "url"')
  })
})

describe('executeBrowserRun', () => {
  it('runs a multi-step form in one call and reports the late result in changes', async () => {
    const broker = new BrowserBroker()
    const effects = new EffectBroker({ request: vi.fn() }, undefined, true)
    let state = pageSnapshot({ url: 'about:blank', title: '', visibleText: '', interactiveElements: [] })
    const { requests } = fakeDesktop(broker, (req) => {
      if (req.tool === 'browser_snapshot') return { ok: true, result: state }
      if (req.tool === 'browser_navigate') {
        state = pageSnapshot()
        return { ok: true, result: { url: state.url, title: state.title } }
      }
      if (req.tool === 'browser_type') return { ok: true, result: { selector: req.arguments.selector } }
      if (req.tool === 'browser_select') {
        state = pageSnapshot({
          interactiveElements: pageSnapshot().interactiveElements.map((el) =>
            el.selector === '#plan' ? { ...el, value: 'pro' } : el,
          ),
        })
        return { ok: true, result: { selector: '#plan', value: 'pro', label: 'Pro' } }
      }
      if (req.tool === 'browser_click') return { ok: true, result: { url: state.url, title: state.title, selector: '#submit' } }
      if (req.tool === 'browser_wait') {
        state = pageSnapshot({
          visibleText: `${state.visibleText}\nOrder #4821 confirmed for Ada (Pro)`,
        })
        return { ok: true, result: { matched: true, elapsedMs: 320 } }
      }
      return { ok: false, error: `Unexpected tool ${req.tool}` }
    })

    const result = await executeBrowserRun({ broker, effects }, baseContext(), {
      steps: [
        { action: 'navigate', url: 'http://127.0.0.1:4444/form' },
        { action: 'type', selector: '#name', text: 'Ada' },
        { action: 'select', selector: '#plan', value: 'pro' },
        { action: 'click', selector: '#submit' },
        { action: 'wait', selector: '#result', text: 'confirmed', timeoutMs: 2_000 },
      ],
    })

    expect(result.ok).toBe(true)
    expect(result.completed).toHaveLength(5)
    expect(result.notRun).toEqual([])
    expect(result.changes?.status).toBe('changed')
    expect(result.changes?.url).toEqual({ from: 'about:blank', to: 'http://127.0.0.1:4444/form' })
    expect(result.changes?.textAdded).toEqual(['Order #4821 confirmed for Ada (Pro)'])
    // Every dispatched step carries the same runId so desktop can guard inter-step human input.
    const stepRequests = requests.filter((r) => r.tool !== 'browser_snapshot')
    expect(stepRequests.every((r) => typeof r.runId === 'string' && r.runId === stepRequests[0]?.runId)).toBe(true)
  })

  it('stops at the first failure and reports completed, failed and skipped steps', async () => {
    const broker = new BrowserBroker()
    const effects = new EffectBroker({ request: vi.fn() }, undefined, true)
    const state = pageSnapshot()
    const { requests } = fakeDesktop(broker, (req) => {
      if (req.tool === 'browser_snapshot') return { ok: true, result: state }
      if (req.tool === 'browser_type') return { ok: true, result: { selector: req.arguments.selector } }
      if (req.tool === 'browser_click') {
        return { ok: false, error: 'No unique, visible, enabled and unobstructed browser element matches #missing.' }
      }
      return { ok: true, result: {} }
    })

    const result = await executeBrowserRun({ broker, effects }, baseContext(), {
      steps: [
        { action: 'type', selector: '#name', text: 'Ada' },
        { action: 'click', selector: '#missing' },
        { action: 'wait', selector: '#result' },
        { action: 'snapshot' },
      ],
    })

    expect(result.ok).toBe(false)
    expect(result.completed).toEqual([{ index: 0, action: 'type', selector: '#name' }])
    expect(result.failed).toEqual({
      index: 1,
      action: 'click',
      selector: '#missing',
      error: 'No unique, visible, enabled and unobstructed browser element matches #missing.',
    })
    expect(result.notRun).toEqual([
      { index: 2, action: 'wait', selector: '#result', state: 'visible' },
      { index: 3, action: 'snapshot' },
    ])
    expect(requests.some((r) => r.tool === 'browser_wait')).toBe(false)
  })

  it('cancels immediately on human input mid-list without running remaining steps or reading again', async () => {
    const broker = new BrowserBroker()
    const effects = new EffectBroker({ request: vi.fn() }, undefined, true)
    const state = pageSnapshot()
    const { requests } = fakeDesktop(broker, (req) => {
      if (req.tool === 'browser_snapshot') return { ok: true, result: state }
      if (req.tool === 'browser_type') return { ok: true, result: { selector: '#name' } }
      if (req.tool === 'browser_select') {
        return { ok: false, error: 'Browser action interrupted by human input. Take a fresh browser_snapshot before continuing.' }
      }
      return { ok: true, result: {} }
    })

    const result = await executeBrowserRun({ broker, effects }, baseContext(), {
      steps: [
        { action: 'type', selector: '#name', text: 'Ada' },
        { action: 'select', selector: '#plan', value: 'pro' },
        { action: 'click', selector: '#submit' },
      ],
    })

    expect(result.ok).toBe(false)
    expect(result.error).toContain('interrupted by human input')
    expect(result.error).toContain('browser_snapshot')
    expect(result.completed).toHaveLength(1)
    expect(result.notRun).toEqual([{ index: 2, action: 'click', selector: '#submit' }])
    // Only the initial snapshot ran; no post-interruption snapshot touched the user's page.
    expect(requests.filter((r) => r.tool === 'browser_snapshot')).toHaveLength(1)
    expect(requests.some((r) => r.tool === 'browser_click')).toBe(false)
    expect(result.changes).toBeUndefined()
  })

  it('applies per-step review and approval cards inside a list, pausing the run clock while waiting on the user', async () => {
    let clock = 1_000
    const broker = new BrowserBroker()
    const asked: string[] = []
    const reviewed: Array<{ tool: string; reviewArgs: unknown }> = []
    const review = vi.fn(async (req) => {
      const args = await req.loadReviewArguments?.()
      reviewed.push({ tool: req.tool, reviewArgs: args })
      // Auto-allow type, require human card for submit click.
      return req.tool === 'browser_type'
    })
    const interactions = {
      request: vi.fn(async (_ctx, questions): Promise<UserInputAnswers> => {
        asked.push(questions[0].question)
        // Simulate the user taking 5 minutes (far longer than the 60s active run limit!) to approve.
        clock += 5 * 60_000
        return { allow_effect: 'Allow once' }
      }),
    }
    const effects = new EffectBroker(interactions, review, false)
    const state = pageSnapshot()
    fakeDesktop(broker, (req) => {
      if (req.tool === 'browser_snapshot') return { ok: true, result: state }
      if (req.tool === 'browser_type') return { ok: true, result: { selector: '#name' } }
      if (req.tool === 'browser_click') return { ok: true, result: { url: state.url, title: state.title, selector: '#submit' } }
      return { ok: true, result: {} }
    })

    const result = await executeBrowserRun(
      { broker, effects, maxRunMs: 10_000, now: () => clock },
      baseContext(),
      {
        steps: [
          { action: 'type', selector: '#name', text: 'Ada' },
          { action: 'click', selector: '#submit' },
        ],
      },
    )

    expect(result.ok).toBe(true)
    expect(reviewed.map((entry) => entry.tool)).toEqual(['browser_type', 'browser_click'])
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('browser.browser_click')
  })

  it('stops a multi-step list when the user denies an approval card', async () => {
    const broker = new BrowserBroker()
    const interactions = {
      request: vi.fn(async (): Promise<UserInputAnswers> => ({ allow_effect: 'Deny' })),
    }
    const effects = new EffectBroker(interactions, undefined, false)
    const state = pageSnapshot()
    const { requests } = fakeDesktop(broker, (req) => {
      if (req.tool === 'browser_snapshot') return { ok: true, result: state }
      return { ok: true, result: {} }
    })

    const result = await executeBrowserRun({ broker, effects }, baseContext(), {
      steps: [
        { action: 'scroll', deltaX: 0, deltaY: 200 },
        { action: 'click', selector: '#submit' },
        { action: 'wait', selector: '#result' },
      ],
    })

    expect(result.ok).toBe(false)
    expect(result.completed).toEqual([{ index: 0, action: 'scroll' }])
    expect(result.failed?.index).toBe(1)
    expect(result.failed?.error).toContain('browser.browser_click was denied')
    expect(result.notRun).toEqual([{ index: 2, action: 'wait', selector: '#result', state: 'visible' }])
    expect(requests.some((r) => r.tool === 'browser_click')).toBe(false)
  })

  it('refuses write steps inside a list in an unattended turn while allowing read steps', async () => {
    const broker = new BrowserBroker()
    const effects = new EffectBroker({ request: vi.fn() }, undefined, true)
    const state = pageSnapshot()
    const { requests } = fakeDesktop(broker, (req) => {
      if (req.tool === 'browser_snapshot') return { ok: true, result: state }
      if (req.tool === 'browser_scroll') return { ok: true, result: { deltaX: 0, deltaY: 100 } }
      return { ok: true, result: {} }
    })

    const result = await executeBrowserRun({ broker, effects }, baseContext({ canApprove: false }), {
      steps: [
        { action: 'scroll', deltaX: 0, deltaY: 100 },
        { action: 'select', selector: '#plan', value: 'pro' },
        { action: 'click', selector: '#submit' },
      ],
    })

    expect(result.ok).toBe(false)
    expect(result.completed).toEqual([{ index: 0, action: 'scroll' }])
    expect(result.failed).toMatchObject({
      index: 1,
      action: 'select',
      error: expect.stringContaining('unattended turn has no approval surface'),
    })
    expect(result.notRun).toEqual([{ index: 2, action: 'click', selector: '#submit' }])
    expect(requests.some((r) => r.tool === 'browser_select')).toBe(false)
  })

  it('stops when the active run time limit is exceeded and clamps wait timeout to remaining budget', async () => {
    let clock = 0
    const broker = new BrowserBroker()
    const effects = new EffectBroker({ request: vi.fn() }, undefined, true)
    const state = pageSnapshot()
    const { requests } = fakeDesktop(broker, (req) => {
      if (req.tool === 'browser_snapshot') return { ok: true, result: state }
      if (req.tool === 'browser_scroll') {
        clock += 4_200
        return { ok: true, result: { deltaX: 0, deltaY: 100 } }
      }
      if (req.tool === 'browser_wait') {
        clock += 900
        return { ok: true, result: { matched: true, elapsedMs: 500 } }
      }
      return { ok: true, result: {} }
    })

    const result = await executeBrowserRun(
      { broker, effects, maxRunMs: 5_000, now: () => clock },
      baseContext(),
      {
        steps: [
          { action: 'scroll', deltaX: 0, deltaY: 100 },
          { action: 'wait', selector: '#result', timeoutMs: 5_000 },
          { action: 'click', selector: '#submit' },
        ],
      },
    )

    // Step 1's wait timeout was clamped to the remaining 800ms budget.
    const waitReq = requests.find((r) => r.tool === 'browser_wait')
    expect(waitReq?.arguments.timeoutMs).toBe(800)
    // Step 2 stopped before executing because total active time reached 5100ms > 5000ms.
    expect(result.ok).toBe(false)
    expect(result.completed).toHaveLength(2)
    expect(result.failed).toMatchObject({
      index: 2,
      action: 'click',
      error: expect.stringContaining('time limit'),
    })
    expect(requests.some((r) => r.tool === 'browser_click')).toBe(false)
  })

  it('scrubs credentials from top-level URL/title and navigate results and filters warnings out of newErrors', async () => {
    const broker = new BrowserBroker()
    const effects = new EffectBroker({ request: vi.fn() }, undefined, true)
    const secretUrl = 'https://app.example.com/callback?token=sk-ant-api03-secretvalue1234567890'
    let navigated = false
    fakeDesktop(broker, (req) => {
      if (req.tool === 'browser_snapshot') {
        return {
          ok: true,
          result: pageSnapshot({
            url: navigated ? secretUrl : 'http://127.0.0.1:4444/form',
            title: navigated ? 'Bearer sk-ant-api03-secretvalue1234567890' : 'Order form',
            console: navigated
              ? [
                  { level: 'warning', text: 'Minor deprecation warning', timestamp: 1 },
                  { level: 'error', text: 'Real failure', timestamp: 2 },
                ]
              : [],
          }),
        }
      }
      if (req.tool === 'browser_navigate') {
        navigated = true
        return { ok: true, result: { url: secretUrl, title: 'Bearer sk-ant-api03-secretvalue1234567890' } }
      }
      return { ok: true, result: {} }
    })

    const result = await executeBrowserRun({ broker, effects }, baseContext(), {
      steps: [{ action: 'navigate', url: secretUrl }],
    })

    expect(result.ok).toBe(true)
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('sk-ant-api03-secretvalue1234567890')
    expect(result.changes?.newErrors).toEqual([{ level: 'error', text: 'Real failure' }])
  })

  it('aborts immediately without running later steps when the caller disconnects mid-run', async () => {
    const broker = new BrowserBroker()
    const effects = new EffectBroker({ request: vi.fn() }, undefined, true)
    let active = true
    const { requests } = fakeDesktop(broker, (req) => {
      if (req.tool === 'browser_snapshot') return { ok: true, result: pageSnapshot() }
      if (req.tool === 'browser_scroll') {
        active = false
        return { ok: true, result: { deltaX: 0, deltaY: 100 } }
      }
      return { ok: true, result: {} }
    })

    await expect(executeBrowserRun(
      { broker, effects },
      baseContext({
        assertActive: () => {
          if (!active) throw new Error('The browser tool caller disconnected before the action finished.')
        },
      }),
      {
        steps: [
          { action: 'scroll', deltaX: 0, deltaY: 100 },
          { action: 'click', selector: '#submit' },
        ],
      },
    )).rejects.toThrow('caller disconnected')
    expect(requests.some((r) => r.tool === 'browser_click')).toBe(false)
  })
})

describe('executeBrowserAction', () => {
  it('attaches a bounded change report to standalone actions and survives sealed pages', async () => {
    const broker = new BrowserBroker()
    const effects = new EffectBroker({ request: vi.fn() }, undefined, true)
    let sealed = false
    let clicked = false
    fakeDesktop(broker, (req) => {
      if (req.tool === 'browser_snapshot') {
        if (sealed) return { ok: false, error: 'This page received a secret, so agents cannot read it.' }
        return {
          ok: true,
          result: pageSnapshot({
            visibleText: clicked ? 'Order form\nSaved!' : 'Order form',
          }),
        }
      }
      if (req.tool === 'browser_click') {
        clicked = true
        return { ok: true, result: { url: 'http://127.0.0.1:4444/form', title: 'Order form', selector: '#submit' } }
      }
      return { ok: true, result: {} }
    })

    const normal = await executeBrowserAction({ broker, effects }, baseContext(), 'browser_click', { selector: '#submit' })
    expect(normal).toMatchObject({
      selector: '#submit',
      changes: { status: 'changed', textAdded: ['Saved!'] },
    })

    sealed = true
    const onSealed = await executeBrowserAction({ broker, effects }, baseContext(), 'browser_click', { selector: '#submit' })
    expect(onSealed).toMatchObject({
      selector: '#submit',
      changes: { status: 'unavailable' },
    })
  })
})

describe('browserMcpServer', () => {
  it('registers browser_select, browser_wait and browser_run and posts over node:http with abort support', async () => {
    const received: unknown[] = []
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ result: { ok: true, completed: [{ index: 0, action: 'wait' }], notRun: [] } }))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address() as { port: number }
      const mcp = browserMcpServer(['--broker-url', `http://127.0.0.1:${address.port}/internal/browser-tool`])
      const names = mcp.tools.map((t) => t.name)
      expect(names).toEqual(expect.arrayContaining(['browser_select', 'browser_wait', 'browser_run']))

      const output = await mcp.callTool('browser_run', { steps: [{ action: 'wait', selector: '#ready' }] }, 'cap_1')
      expect(JSON.parse(String(output[0]?.text))).toMatchObject({ ok: true })
      expect(received).toHaveLength(1)

      const aborted = new AbortController()
      aborted.abort()
      await expect(mcp.callTool('browser_wait', { selector: '#ready' }, 'cap_1', aborted.signal)).rejects.toThrow('This turn has ended.')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
