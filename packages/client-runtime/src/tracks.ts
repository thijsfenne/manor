import type { SingleRuntime, Track, TrackItem, TrackPlan, TrackPlanItem } from '@manor/contracts'
import { isDoneTrackPhase, trackCard, trackItemPhase, trackOf } from '@manor/contracts'
import type { Row, SessionMark } from './transcriptState'
import type { WorkspaceShape } from './quietState'
import { needsUser } from './sessionStatus'
import { trackFinished, trackLandingView, type TrackLandingView } from './trackLanding'
import { sessionLiveOf, trackOverview } from './workspaceSelectors'

/** A Track's goal card in the Track itself. Only the newest version is drawn. */
export interface GoalCardRow {
  kind: 'goal_card'
  key: string
  track: Track
  plan: TrackPlan
}

/** A Track's row in the project thread that proposed it, which opens it. */
export interface TrackDoorRow {
  kind: 'track_door'
  key: string
  chatId: string
  title: string
  icon: Track['icon']
  mark: SessionMark
  done: number
  total: number
}

/**
 * The one step a Track offers at its foot: carry on after Stop, bring its work to
 * main, or put it away once every Session is done and nothing waits for main.
 */
export interface TrackStepRow {
  kind: 'track_step'
  key: string
  track: Track
  step: 'resume' | 'settle' | 'land'
  /** What goes along with `land`. */
  landing?: TrackLandingView
}

type TrackRowsState = Pick<WorkspaceShape, 'tracks' | 'projects' | 'chats' | 'workHandoffs' | 'activity' | 'subagents' | 'backgroundWork' | 'houseSettings'>

/**
 * The rows a Track adds to a chat. Its notes hold the words for the Track's own
 * context; here the goal note becomes the card and the project thread's note the row. The
 * other notes are not drawn, since the Sessions list shows what they say. A version that
 * was replaced, and the row of a rejected Track, are gone.
 */
export function withTracks(rows: readonly Row[], state: TrackRowsState, chatId: string): Row[] {
  if (state.tracks.length === 0) return rows as Row[]
  const shown = rows.flatMap((row): Row[] => {
    const note = row.kind === 'event' && row.event.type === 'system_note' ? row.event.track : undefined
    if (note === undefined) return [row]
    if (note.as === 'line') return []
    const track = state.tracks.find((entry) => entry.id === note.id)
    if (track === undefined || track.state === 'rejected') return []
    if (note.as === 'door') return [doorRow(state, track, row.key)]
    const plan = trackCard(track)
    return plan === undefined || plan.revision !== note.revision ? [] : [{ kind: 'goal_card', key: `goal:${track.id}`, track, plan }]
  })
  const own = trackOf(state.tracks, chatId)
  const step = own === undefined ? undefined : stepOf(own, state)
  if (own !== undefined && step !== undefined) shown.push({ kind: 'track_step', key: `step:${own.id}`, track: own, ...step })
  return shown
}

function doorRow(state: TrackRowsState, track: Track, key: string): TrackDoorRow {
  const overview = trackOverview(state, track)
  const rows = overview?.rows ?? []
  return {
    kind: 'track_door', key, chatId: track.chatId, title: track.title, icon: track.icon,
    mark: track.state === 'settled' ? 'done'
      : overview?.asks != null || rows.some((row) => needsUser(row.status)) ? 'waiting'
        : rows.some((row) => row.status === 'working') ? 'working' : 'started',
    done: overview?.done ?? 0, total: rows.length,
  }
}

function stepOf(track: Track, state: Pick<WorkspaceShape, 'workHandoffs' | 'chats'>): Pick<TrackStepRow, 'step' | 'landing'> | undefined {
  if (track.state !== 'active') return undefined
  if (track.stoppedAt !== undefined) return { step: 'resume' }
  const landing = trackLandingView(state, track)
  if (landing !== undefined) return { step: 'land', landing }
  if (track.proposal !== undefined || track.items.length === 0) return undefined
  const done = track.branch === undefined ? track.items.every((item) => isDoneTrackPhase(itemPhase(item, state))) : trackFinished(state, track)
  return done ? { step: 'settle' } : undefined
}

function itemPhase(item: TrackItem, state: Pick<WorkspaceShape, 'workHandoffs' | 'chats'>) {
  const handoff = item.handoffId === undefined ? undefined : state.workHandoffs.find((entry) => entry.id === item.handoffId)
  return trackItemPhase(item, handoff, state.chats.find((chat) => chat.id === handoff?.workChatId))
}

/** The Track kept in this chat while Stop has something to stop: a Session at work, or one still to start. */
export function runningTrack(state: Pick<WorkspaceShape, 'tracks' | 'workHandoffs' | 'chats' | 'activity' | 'subagents' | 'backgroundWork'>, chatId: string): Track | undefined {
  const track = trackOf(state.tracks, chatId)
  if (track === undefined || track.state !== 'active' || track.stoppedAt !== undefined) return undefined
  const live = sessionLiveOf(state)
  return track.items.some((item) => {
    const phase = itemPhase(item, state)
    if (phase !== 'running') return phase === 'starting' || phase === 'planned'
    const workChatId = state.workHandoffs.find((handoff) => handoff.id === item.handoffId)?.workChatId
    return workChatId != null && live(workChatId).running
  }) ? track : undefined
}

/** Rows a goal card shows before the rest folds behind "Show all". */
const GOAL_ROWS = 5

/** The planned Sessions a goal card draws. A list that folds always hides at least two, so the line saves a row. */
export const shownPlan = <T>(items: readonly T[], open: boolean): readonly T[] =>
  open || items.length <= GOAL_ROWS + 1 ? items : items.slice(0, GOAL_ROWS)

/** "After Less memory in long chats": what a planned Session builds on, or undefined. */
export function planAfter(item: TrackPlanItem, track: Pick<Track, 'items'>, plan: Pick<TrackPlan, 'items'>): string | undefined {
  const titles = item.after.flatMap((key) => [...plan.items, ...track.items].find((entry) => entry.key === key)?.title ?? [])
  return titles.length === 0 ? undefined : `After ${titles.join(', ')}`
}

/**
 * What the user picked on a goal card before Accept, kept outside the card so it survives a
 * visit to another chat. Per version: a new one starts from its own models. The Track's own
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
const draftKey = (trackId: string, revision: number) => `${trackId}:${revision}`

export const readGoalDraft = (trackId: string, revision: number): GoalDraft => drafts.get(draftKey(trackId, revision)) ?? NO_DRAFT

export function subscribeGoalDrafts(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function updateGoalDraft(trackId: string, revision: number, patch: Partial<GoalDraft>): void {
  drafts.set(draftKey(trackId, revision), { ...readGoalDraft(trackId, revision), ...patch })
  for (const listener of listeners) listener()
}

export function pickGoalRuntime(trackId: string, revision: number, key: string, runtime: SingleRuntime): void {
  updateGoalDraft(trackId, revision, { runtimes: { ...readGoalDraft(trackId, revision).runtimes, [key]: runtime } })
}

/** What the user can ask of a Track; the server answers each one. */
export type TrackAction =
  | { type: 'accept_track'; trackId: string; revision: number; runtime: SingleRuntime; sessionRuntimes: Record<string, SingleRuntime> }
  | { type: 'reject_track'; trackId: string; revision: number }
  | { type: 'set_track_stopped'; trackId: string; stopped: boolean }
  | { type: 'settle_track'; trackId: string; unmerged?: true }
  | { type: 'land_track'; trackId: string; sessions: { key: string; mergedAt: number }[] }

/** Confirm on the card for main: exactly the Sessions and merges it shows. */
export const landAction = (track: Pick<Track, 'id'>, { sessions }: TrackLandingView): TrackAction =>
  ({ type: 'land_track', trackId: track.id, sessions: sessions.map(({ key, mergedAt }) => ({ key, mergedAt })) })

/** Decides a goal card once. A second press while one is on its way is ignored; a refusal stays on the card. */
export async function decideGoal(
  { track, plan }: Pick<GoalCardRow, 'track' | 'plan'>,
  decision: { accept: SingleRuntime } | 'reject',
  act: (action: TrackAction) => Promise<unknown>,
): Promise<boolean> {
  const { id } = track
  const { revision } = plan
  const draft = readGoalDraft(id, revision)
  if (draft.busy !== null) return false
  updateGoalDraft(id, revision, { busy: decision === 'reject' ? 'reject' : 'accept', error: null })
  try {
    await act(decision === 'reject'
      ? { type: 'reject_track', trackId: id, revision }
      : {
          type: 'accept_track', trackId: id, revision, runtime: decision.accept,
          sessionRuntimes: Object.fromEntries(plan.items.map((item) => [item.key, draft.runtimes[item.key] ?? item.runtime])),
        })
    updateGoalDraft(id, revision, { busy: null })
    return true
  } catch (cause) {
    updateGoalDraft(id, revision, { busy: null, error: cause instanceof Error ? cause.message : 'Manor did not answer. Try again.' })
    return false
  }
}
