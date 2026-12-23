import { SESSION_MARK_GLYPH, type SessionMark } from '../state'

const FILL: Record<SessionMark, string> = {
  waiting: 'bg-warn',
  working: 'bg-busy',
  started: 'bg-bg',
  failed: 'bg-danger',
  stopped: 'bg-dim',
  done: 'bg-ok',
  rejected: 'bg-dim',
}

/** Where a Session or subagent stands, on the lower right of its round face. The face is its `relative` parent. */
export function StatusDot({ mark, edge }: {
  mark: SessionMark
  /** The border classes that give the dot's edge the colour of the surface behind the face. */
  edge: string
}) {
  const glyph = SESSION_MARK_GLYPH[mark]
  return (
    <span className={`absolute -right-1 -bottom-0.75 inline-flex size-3.5 items-center justify-center rounded-full border-2 text-bg ${edge} ${FILL[mark]}`}>
      {mark === 'working' ? <span className="session-pulse absolute inset-0 rounded-full bg-busy" /> : null}
      {mark === 'started' ? <span className="absolute inset-0 rounded-full border-[1.5px] border-muted" /> : null}
      {glyph === undefined ? null : (
        <svg width="10" height="10" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
          <path d={glyph} />
        </svg>
      )}
    </span>
  )
}
