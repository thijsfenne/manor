import type { SingleRuntime, WorkThread, WorkThreadItem, WorkThreadPlan, WorkThreadPlanItem } from '@manor/contracts'
import { isDoneWorkThreadPhase, workThreadCard, workThreadItemPhase, workThreadOf } from '@manor/contracts'
import type { Row, SessionMark } from './transcriptState'
import type { WorkspaceShape } from './quietState'
import { needsUser } from './sessionStatus'
import { threadFinished, threadLandingView, type ThreadLandingView } from './threadLanding'
import { sessionLiveOf, workThreadOverview } from './workspaceSelectors'

/** A work thread's goal card in the thread itself. Only the newest version is drawn. */
export interface GoalCardRow {
  kind: 'goal_card'
  key: string
  thread: WorkThread
  plan: WorkThreadPlan
}

/** A work thread's row in the project thread that proposed it, which opens it. */
export interface WorkThreadDoorRow {
  kind: 'work_thread_door'
  key: string
  chatId: string
  title: string
  icon: WorkThread['icon']
  mark: SessionMark
  done: number
  total: number
}

/**
 * The one step a work thread offers at its foot: carry on after Stop, bring its work to
 * main, or put it away once every Session is done and nothing waits for main.
 */
export interface WorkThreadStepRow {
  kind: 'work_thread_step'
  key: string
  thread: WorkThread
  step: 'resume' | 'settle' | 'land'
  /** What goes along with `land`. */
  landing?: ThreadLandingView
}

type ThreadRowsState = Pick<WorkspaceShape, 'workThreads' | 'projects' | 'chats' | 'workHandoffs' | 'activity' | 'subagents' | 'backgroundWork' | 'houseSettings'>

/**
 * The rows a work thread adds to a chat. Its notes hold the words for the thread's own
 * context; here the goal note becomes the card and the project thread's note the row. The
 * other notes are not drawn, since the Sessions list shows what they say. A version that
 * was replaced, and the row of a rejected thread, are gone.
 */
export function withWorkThreads(rows: readonly Row[], state: ThreadRowsState, chatId: string): Row[] {
  if (state.workThreads.length === 0) return rows as Row[]
  const shown = rows.flatMap((row): Row[] => {
    const note = row.kind === 'event' && row.event.type === 'system_note' ? row.event.workThread : undefined
    if (note === undefined) return [row]
    if (note.as === 'line') return []
    const thread = state.workThreads.find((entry) => entry.id === note.id)
    if (thread === undefined || thread.state === 'rejected') return []
    if (note.as === 'door') return [doorRow(state, thread, row.key)]
    const plan = workThreadCard(thread)
    return plan === undefined || plan.revision !== note.revision ? [] : [{ kind: 'goal_card', key: `goal:${thread.id}`, thread, plan }]
  })
  const own = workThreadOf(state.workThreads, chatId)
  const step = own === undefined ? undefined : stepOf(own, state)
  if (own !== undefined && step !== undefined) shown.push({ kind: 'work_thread_step', key: `step:${own.id}`, thread: own, ...step })
  return shown
}

function doorRow(state: ThreadRowsState, thread: WorkThread, key: string): WorkThreadDoorRow {
  const overview = workThreadOverview(state, thread)
  const rows = overview?.rows ?? []
  return {
    kind: 'work_thread_door', key, chatId: thread.chatId, title: thread.title, icon: thread.icon,
    mark: thread.state === 'settled' ? 'done'
      : overview?.asks != null || rows.some((row) => needsUser(row.status)) ? 'waiting'
        : rows.some((row) => row.status === 'working') ? 'working' : 'started',
    done: overview?.done ?? 0, total: rows.length,
  }
}

function stepOf(thread: WorkThread, state: Pick<WorkspaceShape, 'workHandoffs' | 'chats'>): Pick<WorkThreadStepRow, 'step' | 'landing'> | undefined {
  if (thread.state !== 'active') return undefined
  if (thread.stoppedAt !== undefined) return { step: 'resume' }
  const landing = threadLandingView(state, thread)
  if (landing !== undefined) return { step: 'land', landing }
  if (thread.proposal !== undefined || thread.items.length === 0) return undefined
  const done = thread.branch === undefined ? thread.items.every((item) => isDoneWorkThreadPhase(itemPhase(item, state))) : threadFinished(state, thread)
  return done ? { step: 'settle' } : undefined
}

function itemPhase(item: WorkThreadItem, state: Pick<WorkspaceShape, 'workHandoffs' | 'chats'>) {
  const handoff = item.handoffId === undefined ? undefined : state.workHandoffs.find((entry) => entry.id === item.handoffId)
  return workThreadItemPhase(item, handoff, state.chats.find((chat) => chat.id === handoff?.workChatId))
}

/** The work thread kept in this chat while Stop has something to stop: a Session at work, or one still to start. */
export function runningWorkThread(state: Pick<WorkspaceShape, 'workThreads' | 'workHandoffs' | 'chats' | 'activity' | 'subagents' | 'backgroundWork'>, chatId: string): WorkThread | undefined {
  const thread = workThreadOf(state.workThreads, chatId)
  if (thread === undefined || thread.state !== 'active' || thread.stoppedAt !== undefined) return undefined
  const live = sessionLiveOf(state)
  return thread.items.some((item) => {
    const phase = itemPhase(item, state)
    if (phase !== 'running') return phase === 'starting' || phase === 'planned'
    const workChatId = state.workHandoffs.find((handoff) => handoff.id === item.handoffId)?.workChatId
    return workChatId != null && live(workChatId).running
  }) ? thread : undefined
}

/** Rows a goal card shows before the rest folds behind "Show all". */
const GOAL_ROWS = 5

/** The planned Sessions a goal card draws. A list that folds always hides at least two, so the line saves a row. */
export const shownPlan = <T>(items: readonly T[], open: boolean): readonly T[] =>
  open || items.length <= GOAL_ROWS + 1 ? items : items.slice(0, GOAL_ROWS)

/** "After Less memory in long chats": what a planned Session builds on, or undefined. */
export function planAfter(item: WorkThreadPlanItem, thread: Pick<WorkThread, 'items'>, plan: Pick<WorkThreadPlan, 'items'>): string | undefined {
  const titles = item.after.flatMap((key) => [...plan.items, ...thread.items].find((entry) => entry.key === key)?.title ?? [])
  return titles.length === 0 ? undefined : `After ${titles.join(', ')}`
}

/**
 * What the user picked on a goal card before Accept, kept outside the card so it survives a
 * visit to another chat. Per version: a new one starts from its own models. The thread's own
 * model is not here, because that picker sets the chat's model, as its composer does.
 */
export interface GoalDraft {
  runtimes: Readonly<Record<string, SingleRuntime>>
  busy: 'accept' | 'reject' | null
  error: string | null
}

const NO_DRAFT: GoalDraft = { runtimes: {}, busy: null, error: null }
const drafts = new Map<string, GoalDraft>()
const listeners = new Set<() => void>()
const draftKey = (threadId: string, revision: number) => `${threadId}:${revision}`

export const readGoalDraft = (threadId: string, revision: number): GoalDraft => drafts.get(draftKey(threadId, revision)) ?? NO_DRAFT

export function subscribeGoalDrafts(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function updateGoalDraft(threadId: string, revision: number, patch: Partial<GoalDraft>): void {
  drafts.set(draftKey(threadId, revision), { ...readGoalDraft(threadId, revision), ...patch })
  for (const listener of listeners) listener()
}

export function pickGoalRuntime(threadId: string, revision: number, key: string, runtime: SingleRuntime): void {
  updateGoalDraft(threadId, revision, { runtimes: { ...readGoalDraft(threadId, revision).runtimes, [key]: runtime } })
}

/** What the user can ask of a work thread; the server answers each one. */
export type WorkThreadAction =
  | { type: 'accept_work_thread'; workThreadId: string; revision: number; runtime: SingleRuntime; sessionRuntimes: Record<string, SingleRuntime> }
  | { type: 'reject_work_thread'; workThreadId: string; revision: number }
  | { type: 'set_work_thread_stopped'; workThreadId: string; stopped: boolean }
  | { type: 'settle_work_thread'; workThreadId: string; unmerged?: true }
  | { type: 'land_work_thread'; workThreadId: string; sessions: { key: string; mergedAt: number }[] }

/** Confirm on the card for main: exactly the Sessions and merges it shows. */
export const landAction = (thread: Pick<WorkThread, 'id'>, { sessions }: ThreadLandingView): WorkThreadAction =>
  ({ type: 'land_work_thread', workThreadId: thread.id, sessions: sessions.map(({ key, mergedAt }) => ({ key, mergedAt })) })

/** Decides a goal card once. A second press while one is on its way is ignored; a refusal stays on the card. */
export async function decideGoal(
  { thread, plan }: Pick<GoalCardRow, 'thread' | 'plan'>,
  decision: { accept: SingleRuntime } | 'reject',
  act: (action: WorkThreadAction) => Promise<unknown>,
): Promise<boolean> {
  const { id } = thread
  const { revision } = plan
  const draft = readGoalDraft(id, revision)
  if (draft.busy !== null) return false
  updateGoalDraft(id, revision, { busy: decision === 'reject' ? 'reject' : 'accept', error: null })
  try {
    await act(decision === 'reject'
      ? { type: 'reject_work_thread', workThreadId: id, revision }
      : {
          type: 'accept_work_thread', workThreadId: id, revision, runtime: decision.accept,
          sessionRuntimes: Object.fromEntries(plan.items.map((item) => [item.key, draft.runtimes[item.key] ?? item.runtime])),
        })
    updateGoalDraft(id, revision, { busy: null })
    return true
  } catch (cause) {
    updateGoalDraft(id, revision, { busy: null, error: cause instanceof Error ? cause.message : 'Manor did not answer. Try again.' })
    return false
  }
}
