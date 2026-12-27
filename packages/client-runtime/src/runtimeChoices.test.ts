import { describe, expect, it } from 'vitest'
import type { BotConfig } from '@manor/contracts'
import { isAutoOn, withAuto, withEffort, withModel, withSpeed } from './runtimeChoices'

describe('a runtime pick after Auto was switched off', () => {
  const sage = { id: 'sage', driver: 'claude', model: 'claude-opus-5-5', effort: 'high' } as unknown as BotConfig
  const off = withAuto({}, false)

  it.each([
    ['her own model', withModel(sage, { ...off, model: 'claude-sonnet-5-5' }, 'claude-opus-5-5')],
    ['her own effort', withEffort(sage, { ...off, effort: 'low' }, 'high')],
    ['her own speed', withSpeed(sage, { ...off, speed: 'fast' }, 'standard')],
  ])('keeps Auto off on %s', (_pick, next) => {
    expect(isAutoOn(next, true)).toBe(false)
  })

  it('still clears a pin made without touching the switch', () => {
    expect(withModel(sage, { model: 'claude-sonnet-5-5' }, 'claude-opus-5-5')).toEqual({})
  })
})
