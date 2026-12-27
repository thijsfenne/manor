import type { WorkspaceState } from './state'
import type { RequestResponse } from './useRequest'

/** What a request reads when its connection dropped before the server answered it. */
export const LOST_ANSWER = 'The connection dropped before this was answered. Check whether it went through before you try again.'

/** The refusal a request gets when no answer can come any more, so nothing waits for good. */
export const lostAnswer = (requestId: string): Extract<RequestResponse, { type: 'notice' }> =>
  ({ type: 'notice', kind: 'error', text: LOST_ANSWER, requestId })

/**
 * Lets go of every note and file save, new folder and delete still waiting on the socket
 * that closed. A save goes out again from its editor, where the revision check refuses it
 * if the first one did land; the other two are refused in their own dialog.
 */
export function forgetLostSaves(state: WorkspaceState): WorkspaceState {
  const { write, folderWrite, deletion } = state.vault
  const answered = Object.entries(state.repoFileWrites).filter(([, entry]) => entry.result !== null)
  const rejected = { status: 'rejected' as const, message: LOST_ANSWER }
  const vault = {
    ...state.vault,
    write: write?.result === null ? null : write,
    ...(folderWrite?.result === null ? { folderWrite: { ...folderWrite, result: rejected } } : {}),
    ...(deletion?.result === null ? { deletion: { ...deletion, result: rejected } } : {}),
  }
  return { ...state, vault, repoFileWrites: Object.fromEntries(answered) }
}
