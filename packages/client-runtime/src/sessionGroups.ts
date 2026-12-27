import type { ProjectIcon, WorkThread } from '@manor/contracts'
import { needsUser } from './sessionStatus'
import { overviewGroup, type SessionOverview, type SessionOverviewGroup, type SessionOverviewRow, type SessionRowState } from './workspaceSelectors'

/** What a row under a group's head says of itself, the same on the Mac and the phone. A working one says how long. */
export const SESSION_ROW_TEXT: Partial<Record<SessionRowState, string>> = {
  question: 'Question', attention: 'Needs you', ready: 'Ready', blocked: 'Blocked', proposed: 'Proposed', goal: 'Approve',
  failed: 'Failed', stopped: 'Stopped', planned: 'Planned', merged: 'In thread', dropped: 'Dropped',
}

/** What a row by itself in Needs you says beside its title. The heading already says it needs the user, so only a word that says more stands there. */
export const ownRowText = (state: SessionRowState): string | undefined => state === 'attention' ? undefined : SESSION_ROW_TEXT[state]

/** Several Sessions under one head: a work thread, or the Session that proposed the others. */
export interface SessionGroup {
  /** The work thread's id or the head Session's own key, which its fold is remembered under. */
  key: string
  title: string
  head: { kind: 'thread'; thread: WorkThread; chatId: string } | { kind: 'session'; row: SessionOverviewRow }
  /** The rows under the head. A head Session is no child of itself. */
  children: SessionOverviewRow[]
  /** What a work thread itself waits on the user for. */
  asks: SessionOverviewRow | null
  /** Confirmed or dropped in a work thread; done in a group under a Session, its head included. */
  done: number
  total: number
  running: boolean
  needsYou: boolean
  /** When anything in it last moved. */
  at: number
}

/** The group a Session standing by itself in Needs you belongs to, named on its second line. A Session head has no icon. */
export interface GroupName {
  title: string
  icon?: ProjectIcon
  /** The work thread's chat, which a row without a Session of its own opens. */
  chatId?: string
}

/** The card a row without a Session leads to in its thread: a work thread's goal, or its step to main. */
export const threadCardKey = (row: Pick<SessionOverviewRow, 'key'>): string => row.key.startsWith('land:') ? row.key.replace('land:', 'step:') : row.key.replace(/^(?:item|asks):([^:]+).*$/, 'goal:$1')

/** One place in a Sessions list. */
export type SessionEntry =
  | { kind: 'session'; key: string; row: SessionOverviewRow; from?: GroupName }
  | { kind: 'group'; key: string; group: SessionGroup }

export type GroupedOverview = Record<SessionOverviewGroup, SessionEntry[]>

/** Every row a group stands for, its head Session or its thread's own ask first. */
const rowsIn = ({ head, asks, children }: SessionGroup): SessionOverviewRow[] =>
  [...head.kind === 'session' ? [head.row] : asks === null ? [] : [asks], ...children]

const entryAt = (entry: SessionEntry): number => entry.kind === 'group' ? entry.group.at : entry.row.at

/** While nothing runs, a group's rows stand by what asks most of the user, else by what comes first. */
const REST_ORDER: Record<SessionRowState, number> = {
  goal: 0, question: 0, attention: 0, blocked: 0, failed: 0, ready: 1, proposed: 1,
  planned: 2, working: 3, idle: 3, stopped: 3, waiting: 4, merged: 5, done: 6, dropped: 7,
}

function sessionGroup(input: Pick<SessionGroup, 'key' | 'title' | 'head' | 'children' | 'asks' | 'done' | 'total'>, at: number): SessionGroup {
  const group: SessionGroup = { ...input, running: false, needsYou: false, at }
  const rows = rowsIn(group)
  const running = rows.some((row) => row.status === 'working')
  return {
    ...group, running,
    needsYou: rows.some((row) => needsUser(row.status)),
    // A working group keeps its order, so no row moves under the pointer while states change.
    children: running ? group.children : [...group.children].sort((a, b) => REST_ORDER[a.state] - REST_ORDER[b.state]),
    at: Math.max(at, ...rows.map((row) => row.at)),
  }
}

/**
 * The section a group stands in (2026-12-26). It never leaves Working while one of its
 * Sessions runs; the ones that need the user then also stand by themselves in Needs you.
 */
function sectionOf(group: SessionGroup): SessionOverviewGroup {
  if (group.running) return 'working'
  if (group.needsYou) return 'waiting'
  if (group.head.kind === 'thread' && group.head.thread.state === 'settled') return 'settled'
  const sections = rowsIn(group).map((row) => overviewGroup(row.status))
  if (sections.includes('background')) return 'background'
  // A work thread stays in view until the user settles it, also with every Session done.
  return group.head.kind === 'session' && sections.every((section) => section === 'settled') ? 'settled' : 'working'
}

/**
 * The overview as its lists draw it: every work thread with its Sessions, and each Session a
 * Session proposed under the one it came from. One level deep: what a child proposed goes under
 * the same head. A row whose source is archived, deleted or not in this list stands on its own.
 */
export function groupedOverview(overview: SessionOverview): GroupedOverview {
  const rows = [...overview.waiting, ...overview.working, ...overview.background, ...overview.settled]
  const byChat = new Map(rows.flatMap((row) => row.chat === null ? [] : [[row.chat.id, row] as const]))
  const headOf = (row: SessionOverviewRow): SessionOverviewRow => {
    const passed = new Set([row])
    let head = row
    for (;;) {
      const source = head.sourceChatId === undefined ? undefined : byChat.get(head.sourceChatId)
      if (source === undefined) return head
      // Sessions that name each other have no first one, so none of them hides another.
      if (passed.has(source)) return row
      passed.add(source)
      head = source
    }
  }
  const heads = new Map<SessionOverviewRow, SessionOverviewRow[]>(rows.flatMap((row) => headOf(row) === row ? [[row, []]] : []))
  for (const row of rows) {
    const head = headOf(row)
    if (head !== row) heads.get(head)!.push(row)
  }

  const grouped: GroupedOverview = { waiting: [], working: [], background: [], settled: [] }
  const place = (group: SessionGroup, name: GroupName) => {
    grouped[sectionOf(group)].push({ kind: 'group', key: group.key, group })
    if (!group.running) return
    for (const row of rowsIn(group)) {
      if (needsUser(row.status)) grouped.waiting.push({ kind: 'session', key: `asks:${row.key}`, row, from: name })
    }
  }
  for (const { thread, chat, rows: children, asks, done } of overview.threads) {
    place(sessionGroup({
      key: thread.id, title: thread.title, head: { kind: 'thread', thread, chatId: chat.id }, children, asks, done, total: children.length,
    }, chat.lastMessageAt), { title: thread.title, icon: thread.icon, chatId: chat.id })
  }
  for (const [head, children] of heads) {
    if (children.length === 0) {
      const section = overviewGroup(head.status)
      if (section !== null) grouped[section].push({ kind: 'session', key: head.key, row: head })
      continue
    }
    const started = (row: SessionOverviewRow) => row.chat?.createdAt ?? row.at
    children.sort((a, b) => started(a) - started(b))
    place(sessionGroup({
      key: head.key, title: head.title, head: { kind: 'session', row: head }, children, asks: null,
      done: [head, ...children].filter((row) => row.mark === 'done').length, total: children.length + 1,
    }, head.at), { title: head.title })
  }
  for (const entries of Object.values(grouped)) entries.sort((a, b) => entryAt(b) - entryAt(a))
  return grouped
}

/** The number beside a section: under Needs you every step the user owes, elsewhere its places. */
export const sectionCount = (id: SessionOverviewGroup, entries: readonly SessionEntry[]): number =>
  id !== 'waiting' ? entries.length : entries.reduce((count, entry) =>
    count + (entry.kind === 'session' ? 1 : rowsIn(entry.group).filter((row) => needsUser(row.status)).length), 0)

/** What a search leaves of an entry: all of it when its head matches, else the head with the children that do. */
export function matchEntry(entry: SessionEntry, needle: string): SessionEntry | null {
  const matches = (title: string) => title.toLowerCase().includes(needle)
  if (entry.kind === 'session') return matches(entry.row.title) ? entry : null
  if (matches(entry.group.title)) return entry
  const children = entry.group.children.filter((row) => matches(row.title))
  return children.length === 0 ? null : { ...entry, group: { ...entry.group, children } }
}
