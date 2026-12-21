import type { SessionOverviewGroup } from './state'

/** Settled and Archived open on one page and grow a page per click. */
export const QUIET_PAGE_SIZE = 20

export type SessionOverviewSection = SessionOverviewGroup | 'archived'

/** The folds of finished work, which always sit at the foot. A live fold sits there only while it has no rows. */
export const isQuietSection = (id: SessionOverviewSection) => id === 'settled' || id === 'archived'

/** What an opened fold with no rows says, the same on the Mac and the phone. Waiting and Archived show only with rows. */
export const SESSION_OVERVIEW_EMPTY: Partial<Record<SessionOverviewSection, string>> = {
  waiting: 'Nothing needs you',
  working: 'Nothing running',
  settled: 'Nothing settled yet',
}

/** What fills a project's Sessions while nothing is live: it never started one, or all of them are put down. */
export const projectSessionsEmpty = (started: boolean): { title: string; description?: string } =>
  started ? { title: 'No active sessions' } : { title: 'No Sessions yet', description: 'A proposal you accept in the thread starts one.' }

/** What the Sessions list says with nothing open: never started, work only in project threads, or all put down. */
export const sessionsListEmpty = (settledCount: number, projectWorkOpen: boolean): string =>
  settledCount === 0 ? 'No sessions yet' : projectWorkOpen ? 'Nothing else open' : 'All settled'

interface SessionOverviewUI {
  open: Record<SessionOverviewSection, boolean>
  visibleSettled: number
  visibleArchived: number
}

const defaults: SessionOverviewUI = {
  open: { waiting: true, working: true, background: true, settled: false, archived: false },
  visibleSettled: QUIET_PAGE_SIZE,
  visibleArchived: QUIET_PAGE_SIZE,
}

/**
 * Settled and Archived are the quiet sections, and one of them is open at a time, as in
 * the sidebar: two open together leave neither enough room to read.
 */
export const toggleSessionOverviewSection = (current: SessionOverviewUI, section: SessionOverviewSection): SessionOverviewUI => {
  const quiet = isQuietSection(section)
  const opening = !current.open[section]
  return {
    ...current,
    open: {
      ...current.open,
      ...(quiet && opening ? { settled: false, archived: false } : {}),
      [section]: opening,
    },
  }
}

/** Per project thread, for this app session. A visit to a Session unmounts its overview. */
const views = new Map<string, SessionOverviewUI>()
const listeners = new Set<() => void>()

export function readSessionOverviewUI(threadId: string) {
  return views.get(threadId) ?? defaults
}

export function subscribeSessionOverviewUI(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function updateSessionOverviewUI(threadId: string, update: (current: SessionOverviewUI) => SessionOverviewUI) {
  views.set(threadId, update(readSessionOverviewUI(threadId)))
  listeners.forEach((listener) => listener())
}
