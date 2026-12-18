/**
 * Any non-null object. An array passes too: reading a named field off one gives
 * undefined, which is what loosely typed provider and tool payloads rely on.
 */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** A non-null object that is not an array, for where a list must not pass as a record. */
export const isNonArrayRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
