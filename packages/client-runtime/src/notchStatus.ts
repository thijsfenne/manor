import { NOTCH_ROW_LIMIT, projectThreadOf, workThreadOf, type Chat, type NotchGroupId, type NotchRow, type NotchStatus, type WorkHandoff } from '@manor/contracts'
import { goalWaits, noticeTitle, standsDone } from './notices'
import { landingAsks } from './threadLanding'
import type { WorkspaceShape } from './quietState'
import { needsUser, sessionStatus, QUIET_SESSION, type SessionStatus } from './sessionStatus'
import { chatOf, handoffIndex, isHomeRoom, orderAt, sessionLiveOf, sitsSettled } from './workspaceSelectors'

/**
 * What the status surface in the Mac's notch shows: every chat that is the user's move,
 * that runs, or that finished unread, in that order. Nothing here decides a status. A
 * Session reads `sessionStatus`, any other chat reads `sessionLiveOf`, Done is the dock's
 * own `standsDone`, and a settled chat stays out as it does for a notice.
 */

const LABELS: Record<NotchGroupId, string> = { needs: 'Needs you', working: 'Working', done: 'Done' }
const ORDER: readonly NotchGroupId[] = ['needs', 'working', 'done']

/** A title longer than this is cut on the surface anyway, so it never travels. */
const TEXT_LIMIT = 120

interface Standing {
  group: NotchGroupId
  row: NotchRow
  at: number
}

/** The slices the status reads, all of them ones the listed-chat selectors read too. */
export type NotchState = Pick<WorkspaceShape, 'chats' | 'projects' | 'bots' | 'workHandoffs' | 'workThreads' | 'activity' | 'subagents' | 'backgroundWork'>

export function notchStatus(state: NotchState): NotchStatus {
  const live = sessionLiveOf(state)
  const { byWorkChat, proposalsBySource } = handoffIndex(state)
  const standing: Standing[] = []

  /** A proposal waits on Accept in the chat that proposed it, so its row opens that chat. */
  const propose = (handoff: WorkHandoff) => {
    const source = chatOf(state, handoff.sourceChatId)
    if (source === null || source.archivedAt !== null || sitsSettled(state, source, live)) return
    standing.push({
      group: 'needs',
      row: { chatId: source.id, title: clip(handoff.title), detail: roomName(state, handoff.projectId) },
      at: handoff.createdAt,
    })
  }

  for (const chat of state.chats) {
    // A side chat and a helper's thread are reached through the chat they hang off.
    if (chat.archivedAt !== null || chat.kind === 'side' || chat.kind === 'subagent') continue
    const handoff = byWorkChat.get(chat.id)
    const session = live(chat.id)
    const status = handoff === undefined ? 'closed' : sessionStatus(handoff, chat, session)
    if (handoff !== undefined && status === 'proposed') {
      propose(handoff)
      continue
    }
    if (sitsSettled(state, chat, live)) continue
    const own = workThreadOf(state.workThreads, chat.id)
    const group = (goalWaits(own) || landingAsks(state, own) !== undefined ? 'needs' : groupOf(status, session)) ?? (standsDone(state, chat, live) ? 'done' : null)
    if (group === null) continue
    const thread = projectThreadOf(state.projects, chat)
    standing.push({
      group,
      row: {
        chatId: chat.id,
        title: clip(thread?.name ?? noticeTitle(state, chat)),
        detail: thread === undefined ? clip(detailOf(state, chat)) : '',
      },
      at: orderAt(state, chat),
    })
  }
  for (const proposals of proposalsBySource.values()) {
    for (const handoff of proposals) {
      if (sessionStatus(handoff, undefined, QUIET_SESSION) === 'proposed') propose(handoff)
    }
  }

  standing.sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || b.at - a.at)
  const shown = standing.slice(0, NOTCH_ROW_LIMIT)
  const count = (group: NotchGroupId) => standing.filter((item) => item.group === group).length
  const lead = ORDER.find((group) => count(group) > 0)
  return {
    rest: lead === undefined ? null : { kind: lead, count: count(lead) },
    groups: ORDER.flatMap((id) => {
      const rows = shown.filter((item) => item.group === id).map((item) => item.row)
      return rows.length === 0 ? [] : [{ id, label: LABELS[id], rows }]
    }),
    more: standing.length - shown.length,
  }
}

/**
 * The group a chat's live state puts it in, or null when only an unread answer could list
 * it. A Session's shared status decides for a Session; a plain chat, or a closed Session
 * no list shows, has only its own question and its own running turn.
 */
function groupOf(status: SessionStatus, live: { running: boolean; asking: boolean }): NotchGroupId | null {
  if (status === 'closed') return live.asking ? 'needs' : live.running ? 'working' : null
  if (needsUser(status)) return 'needs'
  // Background work the Session started still runs, so it is not finished yet.
  return status === 'working' || status === 'background' ? 'working' : null
}

/** The second thing a row says: the project a chat works in, or who is in it. A DM's title is already its bot. */
function detailOf(state: Pick<WorkspaceShape, 'projects' | 'bots'>, chat: Chat): string {
  if (chat.kind === 'dm') return ''
  if (chat.kind === 'run') return 'Routine'
  if (chat.projectId !== null) return roomName(state, chat.projectId)
  return chat.memberIds.flatMap((id) => state.bots.find((bot) => bot.id === id)?.name ?? []).join(', ')
}

const roomName = (state: Pick<WorkspaceShape, 'projects'>, projectId: string): string =>
  isHomeRoom(projectId) ? 'No project' : state.projects.find((project) => project.id === projectId)?.name ?? ''

const clip = (text: string) => (text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT - 1)}…` : text)
