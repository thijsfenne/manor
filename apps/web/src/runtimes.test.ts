import { CATALOG_DRIVERS, driverForModel } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { defaultModel, modelLabel, MODELS } from './runtimes'

describe('the model lists', () => {
  it.each(Object.entries(MODELS))('lists %s models alphabetically', (_driver, models) => {
    const labels = models.map((option) => option.label)
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)))
  })

  it('keeps the defaults the lists used to start with', () => {
    expect((['claude', 'codex', 'grok', 'mock'] as const).map((driver) => defaultModel(driver)))
      .toEqual(['claude-fable-5-2', 'gpt-6-luna', 'grok-4.7', undefined])
  })

  it('names the retired Cursor models an old turn ran on, and offers none of them', () => {
    expect(modelLabel('grok', 'cursor-claude-opus-5-5')).toBe('Claude Opus 5.5')
    expect(modelLabel('grok', 'cursor-grok-4.6')).toBe('Grok 4.6')
    expect(modelLabel('grok', 'cursor-gpt-5.6-sol')).toBe('GPT-5.6 Sol')
    expect(driverForModel('cursor-grok-4.6')).toBeUndefined()
    expect(CATALOG_DRIVERS.flatMap((driver) => MODELS[driver]).filter(({ value }) => value.startsWith('cursor'))).toEqual([])
  })
})
