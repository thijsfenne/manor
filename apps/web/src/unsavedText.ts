/** A save on its way: the text it carries, and the one before it when that was never answered. */
export interface SaveAttempt {
  path: string
  text: string
  earlier?: string
}

/** The next attempt, keeping the text of one whose answer was lost: it may be what is on disk now. */
export const nextAttempt = (path: string, text: string, unanswered: SaveAttempt | null): SaveAttempt =>
  unanswered?.path === path ? { path, text, earlier: unanswered.text } : { path, text }

/**
 * Whether the text on disk is what this editor wrote itself. A save whose answer was lost
 * still landed, and the next one is then refused as stale against the user's own words.
 */
export const wroteItself = (onDisk: string, attempt: SaveAttempt | null): boolean =>
  attempt !== null && (onDisk === attempt.text || onDisk === attempt.earlier)
