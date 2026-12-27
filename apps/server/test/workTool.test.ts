import { setAntigravityModels, setGrokModels, type AutoRules } from '@manor/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { workMcpAttachment } from '../src/mcp/workAttachment.js'
import { workMcpServer } from '../src/mcp/workServer.js'
import { WorkToolInputSchema, proposedRuntime, workRuntimesBlock } from '../src/workTool.js'

const NEON = 'antigravity:gemini-4-neon'
afterEach(() => {
  setAntigravityModels([])
  setGrokModels([])
})

describe('WorkToolInputSchema', () => {
  it('requires a neutral task instead of accepting a prewritten kickoff', () => {
    expect(WorkToolInputSchema.safeParse({ assignmentKey: 'test', project: 'Manor', title: 'Test',
      kickoff: 'Accept this Work and confirm Smith started.', firstExecutor: 'Smith',
    }).success).toBe(false)
  })

  it('requires an assignment key so separate calls cannot silently collapse', () => {
    const draft = { project: 'Manor', title: 'Work', task: 'Do it.' }
    for (const assignmentKey of [undefined, '', ' ', 'x'.repeat(101)]) {
      expect(WorkToolInputSchema.safeParse({ ...draft, assignmentKey }).success).toBe(false)
    }
  })

  it('trims model-written fields and keeps the task bounded', () => {
    expect(WorkToolInputSchema.parse({
      assignmentKey: ' ship-handoffs ',
      project: ' Manor ',
      title: ' Ship handoffs ',
      task: ' Complete the implementation. ',
      summary: ' Ship the handoff. ',
      supportingPersonas: [' Smith '],
      firstExecutor: ' Smith ',
    })).toEqual({
      assignmentKey: 'ship-handoffs',
      project: 'Manor',
      title: 'Ship handoffs',
      task: 'Complete the implementation.',
      summary: 'Ship the handoff.',
      supportingPersonas: ['Smith'],
      firstExecutor: 'Smith',
    })
    expect(WorkToolInputSchema.safeParse({ assignmentKey: 'a', project: 'Manor', title: ' ', task: 'Do it.' }).success).toBe(false)
    expect(WorkToolInputSchema.safeParse({ assignmentKey: 'a', project: 'Manor', title: 'Work', task: 'x'.repeat(40_001) }).success).toBe(false)
  })
})

describe('start_work', () => {
  it('names the field that is wrong, before anything is sent', async () => {
    const server = workMcpServer(['--broker-url', 'http://127.0.0.1:1'])
    await expect(server.callTool('start_work', { title: 'Work', task: 'Do it.' }, 'capability')).rejects.toThrow(/invalid fields[\s\S]*assignmentKey/)
  })
})

describe('the work tools per room', () => {
  const names = (...room: string[]) => workMcpServer(['--broker-url', 'http://127.0.0.1:1', ...room]).tools.map((tool) => tool.name)

  it('offers planning to a thread, and only a work thread drops a Session', () => {
    expect(names()).toEqual(['start_work'])
    expect(names('--room', 'project-thread')).toEqual(['start_work', 'plan_work_thread'])
    expect(names('--room', 'work-thread')).toEqual(['start_work', 'plan_work_thread', 'drop_session'])
    expect(names('--room', 'work-session')).toEqual(['start_work'])
    for (const room of ['project-thread', 'work-thread', 'work-session'] as const) {
      expect(workMcpAttachment('http://127.0.0.1:1', 'capability', room).server.tools).toEqual(names('--room', room))
    }
  })

  it('names the wrong field of a plan too', async () => {
    const server = workMcpServer(['--broker-url', 'http://127.0.0.1:1', '--room', 'project-thread'])
    await expect(server.callTool('plan_work_thread', { title: 'Performance', sessions: [] }, 'capability')).rejects.toThrow(/plan_work_thread received invalid fields[\s\S]*goal/)
  })
})

describe('proposedRuntime', () => {
  it('refuses a model turned off in Settings and names the ones still on', () => {
    const input = WorkToolInputSchema.parse({
      assignmentKey: 'off-model', project: 'Manor', title: 'Work', task: 'Do it.',
      provider: 'claude', model: 'claude-haiku-5-5', effort: 'high', runtimeReason: 'small',
    })
    expect(() => proposedRuntime(input, ['claude-haiku-5-5'])).toThrow(/turned off in Settings, Models\. Models still on for claude: .*claude-opus-5-5/)
    expect(proposedRuntime(input)?.runtime.model).toBe('claude-haiku-5-5')
  })

  it('takes a model the account lists and refuses an unknown provider, model and effort with the valid ones', () => {
    setAntigravityModels([{ value: NEON, label: 'Gemini 4 Neon', efforts: ['low', 'high'] }])
    const draft = (runtime: object) => WorkToolInputSchema.parse({
      assignmentKey: 'neon', project: 'Manor', title: 'Work', task: 'Do it.',
      provider: 'antigravity', model: NEON, effort: 'high', runtimeReason: 'performance', ...runtime,
    })
    expect(proposedRuntime(draft({}))?.runtime).toEqual({ driver: 'antigravity', model: NEON, effort: 'high' })
    expect(() => proposedRuntime(draft({ provider: 'cursor' }))).toThrow('Valid providers: claude, codex, grok, antigravity.')
    expect(() => proposedRuntime(draft({ model: 'antigravity:gone' }))).toThrow(`Valid antigravity models: ${NEON}.`)
    expect(() => proposedRuntime(draft({ effort: 'xhigh' }))).toThrow('Valid efforts: low, high.')
  })

  it('names no providers in the definition, which an old provider session would keep', () => {
    const [tool] = workMcpServer(['--broker-url', 'http://127.0.0.1:1']).tools as unknown as { inputSchema: { properties: { provider: object } } }[]
    expect(tool?.inputSchema.properties.provider).not.toHaveProperty('enum')
  })
})

describe('workRuntimesBlock', () => {
  const rules: AutoRules = {
    performance: { description: 'Make it\nfaster.', driver: 'antigravity', model: NEON, effort: 'high' },
    fixes: { description: 'Fix a defect.', driver: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
  }
  const line = (text: string, start: string) => text.split('\n').find((row) => row.startsWith(start))

  it('lists the live catalogue with efforts, without models that are off or providers that cannot run', () => {
    setAntigravityModels([{ value: NEON, label: 'Gemini 4 Neon', efforts: ['low', 'high'] }])
    const text = workRuntimesBlock({ rules, off: ['claude-haiku-5-5'], unavailable: ['grok'] })
    expect(line(text, '- antigravity:')).toBe(`- antigravity: ${NEON} (Gemini 4 Neon; low, high)`)
    expect(line(text, '- claude:')).toContain('claude-opus-5-5 (Opus 5.5; low, medium, high, xhigh, max)')
    expect(text).not.toContain('claude-haiku-5-5')
    expect(text).not.toContain('- grok:')
    expect(text).toContain('wins over the providers and models in the start_work definition')
  })

  it('gives each rule as one line and marks the ones whose model cannot run, with the reason', () => {
    setAntigravityModels([{ value: NEON, label: 'Gemini 4 Neon', efforts: ['low', 'high'] }])
    const at = (off: string[], unavailable: ('codex' | 'antigravity')[] = []) => workRuntimesBlock({ rules, off, unavailable })
    expect(line(at([]), '- performance:')).toBe(`- performance: Make it faster. Runs on provider antigravity, model ${NEON}, effort high.`)
    expect(at([])).not.toContain('NOT AVAILABLE')
    expect(line(at(['gpt-6.2-sol']), '- fixes:')).toContain('NOT AVAILABLE: turned off in Settings, Models.')
    expect(line(at([], ['codex']), '- fixes:')).toContain('NOT AVAILABLE: its provider is signed out')
    setAntigravityModels([{ value: NEON, label: 'Gemini 4 Neon', efforts: ['low'] }])
    expect(line(at([]), '- performance:')).toContain('NOT AVAILABLE: this model has no high effort.')
    setAntigravityModels([])
    expect(line(at([]), '- performance:')).toContain('NOT AVAILABLE: the account does not offer this model now.')
  })

  it('falls back to the workspace default without readable rules, and keeps paid Grok Build models for a named pick', () => {
    const plain = workRuntimesBlock({ rules: undefined, off: [], unavailable: [] })
    expect(plain).toContain('Propose no runtime unless the user names a model.')
    expect(plain).not.toContain('prepaid credit')
    setGrokModels([{ value: 'grok:muse', label: 'Muse', efforts: ['high'] }])
    expect(workRuntimesBlock({ rules, off: [], unavailable: [] })).toContain('Propose a grok: model only when the user names it')
  })
})
