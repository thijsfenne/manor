/** Whole Session is what Confirm or Commit would land; a turn is what one turn changed. */
export type DiffScope = { kind: 'session' } | { kind: 'turn'; turnId: string }

export const SESSION_SCOPE: DiffScope = { kind: 'session' }
