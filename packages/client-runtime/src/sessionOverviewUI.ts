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

/** What the Sessions list says with nothing open: never started, or none active now. */
export const sessionsListEmpty = (settledCount: number): string =>
  settledCount === 0 ? 'No sessions yet' : 'No active sessions'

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

/** The groups the user folded or opened, by their key. One nobody touched is in neither state. */
type GroupFolds = Readonly<Record<string, boolean>>

let groupFolds: GroupFolds = {}
let saveGroupFolds: (stored: string) => void = () => undefined

/** Hands over what this device stored, and where a later choice goes. Each client calls it once, as it loads. */
export function keepGroupFolds(stored: string | null, save: (stored: string) => void) {
  saveGroupFolds = save
  let parsed: unknown = null
  try {
    parsed = JSON.parse(stored ?? 'null')
  } catch {
    // A file cut short holds no choices.
  }
  groupFolds = parsed === null || typeof parsed !== 'object' ? {}
    : Object.fromEntries(Object.entries(parsed).filter((fold): fold is [string, boolean] => typeof fold[1] === 'boolean'))
  listeners.forEach((listener) => listener())
}

export const readGroupFolds = (): GroupFolds => groupFolds

/** A group opens by itself while something in it is live, and stands folded once it is settled, until the user chooses. */
export const isGroupFolded = (folds: GroupFolds, key: string, section: SessionOverviewSection): boolean =>
  folds[key] ?? section === 'settled'

export function setGroupFolded(key: string, folded: boolean) {
  groupFolds = { ...groupFolds, [key]: folded }
  try {
    saveGroupFolds(JSON.stringify(groupFolds))
  } catch {
    // The choice still holds for this run of the app.
  }
  listeners.forEach((listener) => listener())
}
