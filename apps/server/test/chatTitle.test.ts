import { CHAT_TITLE_DEFAULTS, DEFAULT_HOUSE_SETTINGS, type AgentConfig, type Driver, type TurnInput } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import {
  CHAT_TITLE_FALLBACK_MODEL,
  chatTitleAttempts,
  cleanChatTitle,
  createChatTitleGenerator,
  fallbackChatTitle,
} from '../src/chatTitle.js'
import { liveAttempts } from '../src/sideAttempts.js'
import { scripted } from './helpers.js'

describe('chat titles', () => {
  it('runs a disposable title turn on the model and effort it is handed, with no tools and no MCP, and cleans its answer', async () => {
    const seen: TurnInput[] = []
    const driver = scripted(
      () => [{ type: 'result', text: 'Title: "Sidebar project navigation."' }],
      seen,
    )
    const generate = createChatTitleGenerator({
      attempts: [{ driver, runtime: 'claude', ...CHAT_TITLE_DEFAULTS }],
      ensureScratchDir: (threadId) => Promise.resolve(`/tmp/${threadId}`),
    })

    await expect(generate('chat_1', 'Maak de sidebar projectgericht')).resolves.toBe('Sidebar project navigation')
    expect(seen).toHaveLength(1)
    expect(seen[0]?.agent).toMatchObject({
      id: 'manor-title-writer',
      driver: 'claude',
      model: 'claude-sonnet-5-5',
      effort: 'medium',
      allowedTools: [],
      mcpServers: [],
      memoryScope: false,
    })
    expect(seen[0]?.threadId).toBe('title_chat_1')
    expect(seen[0]?.catchUp).toEqual([
      expect.objectContaining({ type: 'user_message', text: 'Maak de sidebar projectgericht' }),
    ])
  })

  it('hands naming to Luna when Claude is unavailable', async () => {
    const seen: TurnInput[] = []
    const claude = scripted(() => [{ type: 'error', message: 'provider unavailable' }], seen)
    const luna = scripted(() => [{ type: 'result', text: 'Projectplan voor Manor' }], seen)
    const generate = createChatTitleGenerator({
      attempts: [
        { driver: claude, runtime: 'claude', model: CHAT_TITLE_DEFAULTS.model },
        { driver: luna, runtime: 'codex', model: CHAT_TITLE_FALLBACK_MODEL },
      ],
      ensureScratchDir: () => Promise.resolve('/tmp/title'),
    })

    await expect(generate('chat_1', '@Marlow Kun je een projectplan maken voor Manor?')).resolves.toBe(
      'Projectplan voor Manor',
    )
    expect(seen.map((input) => input.agent.model)).toEqual([CHAT_TITLE_DEFAULTS.model, CHAT_TITLE_FALLBACK_MODEL])
    expect(seen[1]?.agent).toMatchObject({ driver: 'codex', model: 'gpt-6-luna', allowedTools: [], memoryScope: false })
  })

  it('moves on when a provider exits cleanly without saying anything', async () => {
    const seen: TurnInput[] = []
    const silent = scripted(() => [], seen)
    const luna = scripted(() => [{ type: 'result', text: 'Projectplan voor Manor' }], seen)
    const generate = createChatTitleGenerator({
      attempts: [
        { driver: silent, runtime: 'claude', model: CHAT_TITLE_DEFAULTS.model },
        { driver: luna, runtime: 'codex', model: CHAT_TITLE_FALLBACK_MODEL },
      ],
      ensureScratchDir: () => Promise.resolve('/tmp/title'),
    })

    await expect(generate('chat_1', 'Kun je een projectplan maken?')).resolves.toBe('Projectplan voor Manor')
    expect(seen).toHaveLength(2)
  })

  it('falls back to the opening words when every attempt fails', async () => {
    const errors: unknown[] = []
    const failing = () => scripted(() => [{ type: 'error', message: 'provider unavailable' }], [])
    const generate = createChatTitleGenerator({
      attempts: [
        { driver: failing(), runtime: 'claude', model: CHAT_TITLE_DEFAULTS.model },
        { driver: failing(), runtime: 'codex', model: CHAT_TITLE_FALLBACK_MODEL },
      ],
      ensureScratchDir: () => Promise.resolve('/tmp/title'),
      onError: (error) => errors.push(error),
    })

    await expect(generate('chat_1', '@Marlow Kun je een projectplan maken voor Manor?')).resolves.toBe(
      'Kun je een projectplan maken voor Manor?',
    )
    expect(errors).toHaveLength(2)
  })

  it('keeps generated and fallback titles short enough for the sidebar', () => {
    expect(cleanChatTitle('# Chat title: Een korte, bruikbare naam!\nExtra uitleg', 'Fallback')).toBe(
      'Een korte, bruikbare naam',
    )
    expect(fallbackChatTitle('een twee drie vier vijf zes zeven acht negen tien')).toBe(
      'een twee drie vier vijf zes zeven acht…',
    )
  })

  it('ends a cut fallback title on a whole phrase with an ellipsis, inside the limit', () => {
    // Cut by words: the comma and the joining word go, then the ellipsis.
    expect(fallbackChatTitle('Plan a party with guest list, cake, and balloons everywhere')).toBe('Plan a party with guest list, cake…')
    expect(fallbackChatTitle('Maak een lijst voor gasten, taart, ballonnen en muziek erbij')).toBe('Maak een lijst voor gasten, taart, ballonnen…')
    // Cut by length: the ellipsis counts toward the limit of 64.
    const long = fallbackChatTitle('Extraordinarily elaborate documentation regarding interdepartmental reorganization')
    expect(long).toBe('Extraordinarily elaborate documentation regarding…')
    expect(fallbackChatTitle('Extraordinarilyelaboratedocumentationregardinginterdepartmentalreorganizationplans please').length).toBeLessThanOrEqual(64)
    // What fits stays as written, with no ellipsis, a model's title included.
    expect(fallbackChatTitle('Plan the party with the guest list and')).toBe('Plan the party with the guest list and')
    expect(cleanChatTitle('Plan the party and', 'Fallback')).toBe('Plan the party and')
  })
})

describe('chatTitleAttempts', () => {
  const driver = {} as Driver
  const order = (pick: Partial<typeof DEFAULT_HOUSE_SETTINGS>) =>
    chatTitleAttempts({ ...DEFAULT_HOUSE_SETTINGS, ...pick }, () => driver).map(({ runtime, model, effort }) => `${runtime}:${model}:${effort}`)
  const luna = 'codex:gpt-6-luna:medium'
  const sonnet = 'claude:claude-sonnet-5-5:medium'

  it('starts on Sonnet 5.5 at medium without a choice, then Luna', () => {
    expect(order({})).toEqual([sonnet, luna])
  })

  it('starts on the chosen model and effort, with Claude behind a pick from another provider', () => {
    expect(order({ chatTitleModel: 'claude-haiku-5-5', chatTitleEffort: 'low' })).toEqual(['claude:claude-haiku-5-5:low', luna])
    expect(order({ chatTitleModel: 'gpt-6.1-sol', chatTitleEffort: 'high' })).toEqual(['codex:gpt-6.1-sol:high', luna, sonnet])
    expect(order({ chatTitleModel: 'grok-4.7', chatTitleEffort: 'low' })).toEqual(['grok:grok-4.7:low', luna, sonnet])
  })

  it('tries no model twice', () => {
    expect(order({ chatTitleModel: 'gpt-6-luna', chatTitleEffort: 'xhigh' })).toEqual(['codex:gpt-6-luna:xhigh', sonnet])
    expect(order({ chatTitleModel: 'claude-sonnet-5-5', chatTitleEffort: 'high' })).toEqual(['claude:claude-sonnet-5-5:high', luna])
  })

  it('leaves out a model that is turned off, unknown or may not run in the background', () => {
    expect(order({ disabledModels: ['claude-sonnet-5-5'] })).toEqual([luna])
    expect(order({ chatTitleModel: 'grok-4.7', chatTitleEffort: 'low', disabledModels: ['grok-4.7'] })).toEqual([luna, sonnet])
    expect(order({ chatTitleModel: 'gone-1.0', chatTitleEffort: 'low' })).toEqual([luna, sonnet])
    expect(order({ chatTitleModel: 'antigravity:gemini-4-neon', chatTitleEffort: 'low' })).toEqual([luna, sonnet])
  })

  it('names the next chat on a new choice, and still gives a title when that model fails', async () => {
    const seen: TurnInput[] = []
    const answering = scripted(() => [{ type: 'result', text: 'Projectplan' }], seen)
    const failing = scripted(() => [{ type: 'error', message: 'provider unavailable' }], seen)
    let settings = DEFAULT_HOUSE_SETTINGS
    let able: AgentConfig['driver'][] = ['claude', 'codex', 'grok']
    const generate = createChatTitleGenerator({
      attempts: liveAttempts(
        () => chatTitleAttempts(settings, (runtime) => (runtime === 'grok' ? failing : answering)),
        () => able,
        () => undefined,
      ),
      ensureScratchDir: () => Promise.resolve('/tmp/title'),
    })
    const ran = () => seen.splice(0).map(({ agent }) => `${agent.model}:${agent.effort}`)

    await generate('chat_1', 'Maak een projectplan')
    expect(ran()).toEqual(['claude-sonnet-5-5:medium'])
    settings = { ...settings, chatTitleModel: 'grok-4.7', chatTitleEffort: 'low' }
    await expect(generate('chat_2', 'Maak een projectplan')).resolves.toBe('Projectplan')
    expect(ran()).toEqual(['grok-4.7:low', 'gpt-6-luna:medium'])
    // Only Claude signed in: the choice and Luna are skipped, not tried.
    able = ['claude']
    await expect(generate('chat_3', 'Maak een projectplan')).resolves.toBe('Projectplan')
    expect(ran()).toEqual(['claude-sonnet-5-5:medium'])
  })
})
