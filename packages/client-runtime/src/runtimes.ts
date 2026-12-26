import type { AgentConfig } from '@manor/contracts'

/**
 * What the providers actually offer, as the form should present it. The model and
 * effort lists live in `@manor/contracts` and are re-exported here.
 */

export interface Option<T extends string> {
  value: T
  label: string
}

export const PROVIDERS: Option<AgentConfig['driver']>[] = [
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'grok', label: 'Grok Build' },
  { value: 'antigravity', label: 'Antigravity' },
  { value: 'mock', label: 'Mock (no provider)' },
]

export { MODELS, EFFORTS, CATALOG_DRIVERS, defaultModel, landingModel, everyModelOff, modelLabel, effortsFor, chatEffortsFor, STANDARD_EFFORTS } from '@manor/contracts'
