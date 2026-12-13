import { EFFORTS, MODELS, defaultModel, effortsFor } from './runtimeCatalog.js'

/**
 * Cursor became Grok Build on 2026-11-30, so a choice saved for it runs on `grok`. The one
 * mapping, read by the migration, the rule file and a frame from a phone that never updated.
 */
const RETIRED_PREFIX = 'cursor-'

export const isCursorModel = (model: unknown): model is string =>
  typeof model === 'string' && model.startsWith(RETIRED_PREFIX)

/** The Grok twin of a Cursor model, else Grok 4.7. */
export const movedCursorModel = (model: string): string => {
  const twin = model.slice(RETIRED_PREFIX.length)
  return MODELS.grok.some((option) => option.value === twin) ? twin : 'grok-4.7'
}

/** The same level, or the strongest one below it the Grok model runs. */
export const movedCursorEffort = (model: string | undefined, effort: string): string => {
  const runs = effortsFor('grok', model ?? defaultModel('grok')).map((option) => option.value as string)
  const levels = EFFORTS.map((option) => option.value as string)
  return levels.slice(0, levels.indexOf(effort) + 1).filter((level) => runs.includes(level)).at(-1) ?? effort
}

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A saved runtime on Grok, or the very same object when it names no Cursor. */
export function moveCursorRuntime<T extends object>(runtime: T): T {
  let moved = runtime as Fields
  if (moved.driver === 'cursor' || isCursorModel(moved.model)) {
    const { speed: _speed, ...rest } = moved
    moved = rest
    if (moved.driver !== undefined) moved.driver = 'grok'
    if (isCursorModel(moved.model)) moved.model = movedCursorModel(moved.model)
    if (typeof moved.effort === 'string') {
      moved.effort = movedCursorEffort(typeof moved.model === 'string' ? moved.model : undefined, moved.effort)
    }
  }
  if (isFields(moved.lastOn) && 'cursor' in moved.lastOn) {
    const { cursor, ...others } = moved.lastOn
    moved = { ...moved, lastOn: { ...(isFields(cursor) ? { grok: moveCursorRuntime(cursor) } : {}), ...others } }
  }
  return moved as T
}

/** Every runtime inside a JSON value, moved. Text is never read, only `driver`, `model` and `lastOn` fields. */
export function moveCursorRuntimes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(moveCursorRuntimes)
  if (!isFields(value)) return value
  return moveCursorRuntime(Object.fromEntries(Object.entries(value).map(([key, field]) => [key, moveCursorRuntimes(field)])))
}
