import { z } from 'zod/v4'

/**
 * A string `new URL` can read, kept exactly as written. The engine's own `.url()`
 * rewrites what it accepts (case, escapes), which would change stored links.
 */
export const UrlStringSchema = z.string().refine((value) => {
  try {
    new URL(value)
    return true
  } catch {
    return false
  }
}, 'Invalid url')
