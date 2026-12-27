import type {
  ChatOverride,
  ChatMode,
  CheckoutRequest,
  ClientMessage,
  DocumentUpload,
  EventSync,
  FileAttachment,
  ImageAttachment,
  InlineQuote,
  MailLabel,
  PageContextAttachment,
  SecretLoginAnswer,
  ServerMessage,
  SingleRuntime,
  SlackRichText,
  ThreadEvent,
  UserInputAnswers,
} from '@manor/contracts'
import { SINGLE_CHAT_VOICE } from '@manor/contracts'
import { openChatRequest } from './connection'
import {
  askChildThread,
  askDirs,
  askMoreMyMindObjects,
  askRepoFile,
  askVaultFile,
  askVaultRefresh,
  echoChatOverride,
  settleChatOverride,
  withChatSettled,
  withRoutineRunsRead,
} from './workspaceActions'
import type { WorkspaceState } from './workspaceState'
import type { WorkThreadAction } from './workThreads'
import {
  archivingMailThread,
  labelledMailThread,
  linkedMailSender,
  openedMailThread,
  startingMailDraft,
  stoppedMailDraft,
  unarchivingMailThread,
  type MailState,
} from './mail'

export type NewChatTarget =
  | { kind: 'project'; projectId: string; mode?: ChatMode }
  | { kind: 'dm'; botId: string }
  | { kind: 'group'; memberIds: string[]; title?: string }
  /** A session beside the Browser surface: always one model, never personas. */
  | { kind: 'browser' }

export interface OpeningMessage {
  text: string
  images: ImageAttachment[]
  /** Text files staged with the opening message. Absent and empty mean the same. */
  files?: FileAttachment[]
  /** PDF and Word originals staged with the opening message. */
  documents?: DocumentUpload[]
  pageContexts?: PageContextAttachment[]
  quotes?: InlineQuote[]
}

export interface WorkAcceptanceOptions {
  checkout?: CheckoutRequest
  mode: ChatMode
  runtime?: SingleRuntime
  /** Set only when the user edited the proposed task on the card. */
  task?: string
}

/**
 * Builds the single wire command used by web and native clients to create a chat.
 * Keeping target normalization here prevents either client from inventing a subtly
 * different project, DM, or group shape.
 */
export function createChatMessage(
  target: NewChatTarget,
  openingMessage?: OpeningMessage,
  overrides?: Record<string, ChatOverride>,
  checkout?: CheckoutRequest,
  requestId?: string,
): ClientMessage {
  // A draft may retain both sets while switching modes. Only the selected runtime
  // crosses the wire; persona pins make a single-session create invalid.
  const single = target.kind === 'browser' || (target.kind === 'project' && target.mode === 'single')
  const selectedPins = Object.fromEntries(Object.entries(overrides ?? {}).filter(
    ([id]) => single === (id === SINGLE_CHAT_VOICE.id),
  ))
  const pins = Object.keys(selectedPins).length > 0 ? { overrides: selectedPins } : {}
  const where =
    target.kind === 'project'
      ? { projectId: target.projectId, ...(target.mode === undefined ? {} : { mode: target.mode }) }
      : target.kind === 'browser'
        ? { kind: 'browser' as const, mode: 'single' as const }
      : target.kind === 'dm'
        ? { kind: 'dm' as const, memberIds: [target.botId] }
        : {
            kind: 'group' as const,
            memberIds: target.memberIds,
            ...(target.title === undefined || target.title === '' ? {} : { title: target.title }),
          }

  return {
    type: 'create_chat',
    ...(requestId === undefined ? {} : { requestId }),
    ...where,
    ...pins,
    ...(checkout === undefined || checkout.mode === 'current' ? {} : { checkout }),
    ...(openingMessage === undefined
      ? {}
      : {
          openingMessage: {
            text: openingMessage.text,
            ...(openingMessage.images.length === 0 ? {} : { images: openingMessage.images }),
            ...(openingMessage.files === undefined || openingMessage.files.length === 0
              ? {}
              : { files: openingMessage.files }),
            ...(openingMessage.documents === undefined || openingMessage.documents.length === 0
              ? {}
              : { documents: openingMessage.documents }),
            ...(openingMessage.pageContexts === undefined || openingMessage.pageContexts.length === 0
              ? {}
              : { pageContexts: openingMessage.pageContexts }),
            ...(openingMessage.quotes === undefined || openingMessage.quotes.length === 0
              ? {}
              : { quotes: openingMessage.quotes }),
          },
        }),
  }
}

/** Work opens only after its own acknowledgement, including any Git preparation. */
export function createWorkAcceptance() {
  const pending = new Map<string, (error?: string, chatId?: string) => void>()
  const created = new Map<string, string>()
  return {
    accept(send: (message: ClientMessage) => boolean, requestId: string, handoffId: string, options: WorkAcceptanceOptions): Promise<string> {
      return new Promise((resolve, reject) => {
        const finish = (error?: string, chatId?: string) => {
          clearTimeout(timer)
          pending.delete(requestId)
          if (error === undefined && chatId !== undefined) resolve(chatId)
          else reject(new Error(error ?? 'No session confirmed. Try again.'))
        }
        const timer = setTimeout(() => finish('No confirmation received. Try again.'), 60_000)
        pending.set(requestId, finish)
        if (!send({
          type: 'accept_work_handoff',
          handoffId,
          requestId,
          mode: options.mode,
          ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
          ...(options.checkout === undefined ? {} : { checkout: options.checkout }),
          ...(options.task === undefined ? {} : { task: options.task }),
        })) {
          finish('Not connected. Try again when connected.')
        }
      })
    },
    /** Accept, Reject, Stop, Resume or Settle on a work thread, resolved on Manor's answer. */
    workThread(send: (message: ClientMessage) => boolean, requestId: string, action: WorkThreadAction): Promise<void> {
      return new Promise((resolve, reject) => {
        const finish = (error?: string) => {
          clearTimeout(timer)
          pending.delete(requestId)
          if (error === undefined) resolve()
          else reject(new Error(error))
        }
        const timer = setTimeout(() => finish('No confirmation received. Try again.'), 30_000)
        pending.set(requestId, finish)
        if (!send({ ...action, requestId })) finish('Not connected. Try again when connected.')
      })
    },
    /**
     * Opts a project into its thread, or out again, and resolves on Manor's answer: the
     * thread's chat id on create, an empty string on remove (2026-10-10).
     */
    projectThread(send: (message: ClientMessage) => boolean, requestId: string, projectId: string, action: 'create' | 'remove'): Promise<string> {
      return new Promise((resolve, reject) => {
        const finish = (error?: string, chatId?: string) => {
          clearTimeout(timer)
          pending.delete(requestId)
          if (error === undefined) resolve(chatId ?? '')
          else reject(new Error(error))
        }
        const timer = setTimeout(() => finish('No confirmation received. Try again.'), 30_000)
        pending.set(requestId, finish)
        if (!send({ type: action === 'create' ? 'create_project_thread' : 'remove_project_thread', projectId, requestId })) {
          finish('Not connected. Try again when connected.')
        }
      })
    },
    /**
     * Adds a folder to start Sessions in, or takes one off the picker, and resolves on
     * Manor's answer: the folder's project id on add, an empty string on remove.
     */
    folder(send: (message: ClientMessage) => boolean, requestId: string, change: { add: string } | { remove: string }): Promise<string> {
      return new Promise((resolve, reject) => {
        const finish = (error?: string) => {
          clearTimeout(timer)
          pending.delete(requestId)
          const projectId = created.get(requestId)
          created.delete(requestId)
          if (error !== undefined) reject(new Error(error))
          else if ('add' in change && projectId === undefined) reject(new Error('Manor did not say which folder it added. Try again.'))
          else resolve(projectId ?? '')
        }
        const timer = setTimeout(() => finish('No confirmation received. Try again.'), 30_000)
        pending.set(requestId, finish)
        if (!send('add' in change
          ? { type: 'add_folder', path: change.add, requestId }
          : { type: 'remove_folder', projectId: change.remove, requestId })) {
          finish('Not connected. Try again when connected.')
        }
      })
    },
    receive(message: ServerMessage) {
      // Sent just ahead of the ack, so the folder is known by the time the ack settles it.
      if (message.type === 'project_created' && message.requestId !== undefined && pending.has(message.requestId)) {
        created.set(message.requestId, message.projectId)
      }
      if ((message.type === 'ack' || message.type === 'notice') && message.requestId !== undefined) {
        pending.get(message.requestId)?.(message.type === 'notice' ? message.text : undefined, message.type === 'ack' ? message.workChatId : undefined)
      }
    },
    cancel() {
      for (const finish of pending.values()) finish('Connection closed before confirmation. Try again when connected.')
    },
  }
}

type Send = (message: ClientMessage) => boolean
type Update = (change: (state: WorkspaceState) => WorkspaceState) => void

/**
 * The requests web and native build the same way, each paired with its optimistic
 * state change. A pending mark lands only when the send actually left: marking a
 * wait nobody is serving is the lying spinner in its quietest form. Each client
 * injects its own socket `send` and its store `update`; lifecycle stays with them.
 * Every command returns whether the request left.
 */
export function createWorkspaceCommands(send: Send, update: Update) {
  const ask = (message: ClientMessage, change: (state: WorkspaceState) => WorkspaceState) => {
    const sent = send(message)
    if (sent) update(change)
    return sent
  }
  const askMail = (message: ClientMessage, change: (mail: MailState) => MailState) =>
    ask(message, (state) => {
      const mail = change(state.mail)
      return mail === state.mail ? state : { ...state, mail }
    })
  // The path of the note re-read that is out. The state does not show one, so nothing repaints for it.
  let refreshing: string | null = null
  return {
    readRepoFile: (projectId: string, path: string, chatId?: string) =>
      ask(
        { type: 'read_repo_file', projectId, path, ...(chatId === undefined ? {} : { chatId }) },
        (state) => askRepoFile(state, projectId, path, chatId),
      ),
    /** `refresh` re-reads the note already on screen, one at a time: false while the last one is out. */
    readVaultFile: (path: string, refresh = false) => {
      if (!refresh) return ask({ type: 'read_vault_file', path }, (state) => askVaultFile(state, path))
      if (refreshing === path) return false
      const sent = ask({ type: 'read_vault_file', path }, (state) => askVaultRefresh(state, path))
      if (sent) refreshing = path
      return sent
    },
    /** A note's answer arrived, or with null the socket closed and none is coming. */
    vaultFileRead: (path: string | null) => {
      if (path === null || path === refreshing) refreshing = null
    },
    listDirs: (path?: string) =>
      ask(path === undefined ? { type: 'list_dirs' } : { type: 'list_dirs', path }, askDirs),
    loadMoreMyMindObjects: (requestId: string) =>
      ask({ type: 'load_more_mymind_objects', requestId }, (state) => askMoreMyMindObjects(state, requestId)),
    /** A routine's history, answered as `routine_runs`. */
    getRoutineRuns: (routineId: string) => send({ type: 'get_routine_runs', routineId }),
    /** One DM's file library, answered as `dm_files` into `WorkspaceState.dmFiles`. */
    getDmFiles: (chatId: string) => send({ type: 'get_dm_files', chatId }),
    /** The designs made in a chat, answered as `canvas_designs` into `WorkspaceState.canvasDesigns`. */
    getCanvasDesigns: (chatId: string) => send({ type: 'get_canvas_designs', chatId }),
    /** Every design and folder, answered as `canvas_overview` into `WorkspaceState.canvasOverview`. */
    getCanvasOverview: () => send({ type: 'get_canvas_overview' }),
    /** One design with its frames' bodies, answered as `canvas_design` into `WorkspaceState.canvasBodies`. */
    getCanvasDesign: (designId: string) => send({ type: 'get_canvas_design', designId }),
    /** Undo or Redo of one design; the moved lists come back to every client. */
    stepCanvasDesign: (designId: string, direction: 'undo' | 'redo') => send({ type: 'step_canvas_design', designId, direction }),
    /**
     * A design of one empty frame made by hand, in `folderId` when given and else in the chat's
     * project folder; answered as `canvas_design_created` with this request id, or a notice.
     */
    createCanvasDesign: (chatId: string | null, folderId: string | null | undefined, requestId: string) =>
      send(folderId === undefined ? { type: 'create_canvas_design', chatId, requestId } : { type: 'create_canvas_design', chatId, folderId, requestId }),
    /** Takes a design off the canvas; the lists after it no longer name it. */
    removeCanvasDesign: (designId: string) => send({ type: 'remove_canvas_design', designId }),
    renameCanvasDesign: (designId: string, title: string) => send({ type: 'rename_canvas_design', designId, title }),
    /** Null takes the design out of every folder. */
    moveCanvasDesign: (designId: string, folderId: string | null) => send({ type: 'move_canvas_design', designId, folderId }),
    createCanvasFolder: (name: string) => send({ type: 'create_canvas_folder', name }),
    renameCanvasFolder: (folderId: string, name: string) => send({ type: 'rename_canvas_folder', folderId, name }),
    /** The folder's designs move to no folder; a project's folder refuses. */
    removeCanvasFolder: (folderId: string) => send({ type: 'remove_canvas_folder', folderId }),
    /** A design edited by hand; answered as `canvas_design_saved` with this request id, or a notice when refused. */
    saveCanvasDesign: (edit: Omit<Extract<ClientMessage, { type: 'save_canvas_design' }>, 'type' | 'requestId'>, requestId: string) =>
      send({ type: 'save_canvas_design', ...edit, requestId }),
    /** The icon a project's folders offer, answered as `repo_icon` into `WorkspaceState.repoIcons`. */
    findRepoIcon: (projectId: string) => send({ type: 'find_repo_icon', projectId }),
    /** Read means shown: send once a run's result is on screen. The dot goes at once. */
    markRoutineRunsRead: (routineId: string, runIds: readonly string[]) =>
      ask(
        { type: 'mark_routine_runs_read', routineId, runIds: [...runIds] },
        (state) => withRoutineRunsRead(state, routineId, runIds),
      ),
    markAllRoutineRunsRead: () =>
      ask({ type: 'mark_all_routine_runs_read' }, (state) => withRoutineRunsRead(state, null)),
    /** The row moves before the server answers; the directory broadcast settles the truth. */
    setChatSettled: (chatId: string, settled: boolean) =>
      ask({ type: 'set_chat_settled', chatId, settled }, (state) => withChatSettled(state, chatId, settled)),
    /**
     * The user agrees the lead reached the goal. Nothing moves before the server answers:
     * Confirmed shows once the directory carries the stored stamp, and a refused write
     * leaves Confirm in place beside the server's notice.
     */
    confirmWorkGoal: (handoffId: string, mergeInto?: string, version?: number, requestId?: string) =>
      send({ type: 'confirm_work_goal', handoffId, ...(mergeInto === undefined ? {} : { mergeInto }),
        ...(version === undefined ? {} : { version }), ...(requestId === undefined ? {} : { requestId }) }),
    /** Retry on a blocked card: the same approval tries the commit or merge again. */
    retryWorkCompletion: (handoffId: string, requestId?: string) =>
      send({ type: 'retry_work_completion', handoffId, ...(requestId === undefined ? {} : { requestId }) }),
    /** The user approves the conflict fix the card shows; the tip refuses one the lead changed since. */
    approveMergeFix: (handoffId: string, tip: string, requestId?: string) =>
      send({ type: 'approve_merge_fix', handoffId, tip, ...(requestId === undefined ? {} : { requestId }) }),
    /** Sends the user's feedback on a result back to its Session; the version refuses a stale card. */
    reviseWorkGoal: (handoffId: string, version: number, text: string, requestId?: string, images: ImageAttachment[] = []) =>
      send({ type: 'revise_work_goal', handoffId, version, text, ...(images.length === 0 ? {} : { images }), ...(requestId === undefined ? {} : { requestId }) }),
    stopTurn: (turnId: string) => send({ type: 'stop', turnId }),
    /** Stops the background work a chat waits on after its turns ended, and any pending wake. */
    stopBackground: (chatId: string) => send({ type: 'stop_background', chatId }),
    stopSubagent: (chatId: string, toolCallId: string) => send({ type: 'stop_subagent', chatId, toolCallId }),
    /**
     * Asks for a subagent's child thread. `thread`, `held` and `sync` are the client's
     * own copy and what its connection knows of it (`openChatRequest`).
     */
    openSubagentThread: (childId: string, parentId: string, thread: { events: readonly ThreadEvent[]; older?: true } | undefined, held: boolean, sync?: EventSync) =>
      ask(openChatRequest(childId, thread, held, sync), (state) => askChildThread(state, childId, parentId)),
    answerUserInput: (chatId: string, requestId: string, answers: UserInputAnswers) =>
      send({ type: 'answer_user_input', chatId, requestId, answers }),
    /** No value declines; a sign-in card sends its username and Save in Manor beside the password. */
    answerSecretRequest: (chatId: string, requestId: string, value?: string, login?: SecretLoginAnswer) =>
      send({
        type: 'answer_secret_request', chatId, requestId,
        ...(value === undefined ? {} : { value }),
        ...(value === undefined || login === undefined ? {} : { login }),
      }),
    /** Replaces an answer the project thread gave a Session from a preference. */
    changeSessionAnswer: (threadChatId: string, requestId: string, answers: UserInputAnswers) =>
      send({ type: 'change_session_answer', chatId: threadChatId, requestId, answers }),
    submitOutboundDraft: (chatId: string, draftId: string, body: string, subject?: string, slackRichText?: SlackRichText, cc?: string) =>
      send({ type: 'submit_outbound_draft', chatId, draftId, body, ...(subject === undefined ? {} : { subject }),
        ...(slackRichText === undefined ? {} : { slackRichText }), ...(cc === undefined ? {} : { cc }) }),
    discardOutboundDraft: (chatId: string, draftId: string) => send({ type: 'discard_outbound_draft', chatId, draftId }),
    snoozeOutboundDraft: (chatId: string, draftId: string, until: number) =>
      send({ type: 'snooze_outbound_draft', chatId, draftId, until }),
    ignoreOutboundDraft: (chatId: string, draftId: string) => send({ type: 'ignore_outbound_draft', chatId, draftId }),
    restoreOutboundDraft: (chatId: string, draftId: string) => send({ type: 'restore_outbound_draft', chatId, draftId }),
    /** The caller names the request, because the two clients make ids their own way. */
    readOutboundThread: (chatId: string, draftId: string, requestId: string) =>
      send({ type: 'outbound_thread_read', chatId, draftId, requestId }),
    /**
     * The label moves before the send, and steps back at once when the send did not
     * leave. The caller tracks `requestId` so the ack or notice can settle it.
     */
    setChatOverride: (chatId: string, botId: string, override: ChatOverride, requestId: string) => {
      update((state) => echoChatOverride(state, chatId, { requestId, botId, override }))
      if (send({ type: 'set_chat_override', chatId, botId, override, requestId })) return true
      update((state) => settleChatOverride(state, chatId, requestId))
      return false
    },
    /** Answered at once from the host's cache; `refresh` also makes it poll the mailbox. */
    loadMail: (refresh = false) => send({ type: 'mail_load', ...(refresh ? { refresh } : {}) }),
    openMailThread: (requestId: string, threadId: string) =>
      askMail({ type: 'mail_open', requestId, threadId }, (mail) => openedMailThread(mail, threadId)),
    setMailLabel: (threadId: string, label: MailLabel) =>
      askMail({ type: 'mail_set_label', threadId, label }, (mail) => labelledMailThread(mail, threadId, label)),
    /** Null removes the sender's link. */
    linkMailSender: (address: string, projectId: string | null) =>
      askMail({ type: 'mail_link_sender', address, projectId }, (mail) => linkedMailSender(mail, address, projectId)),
    archiveMailThread: (requestId: string, threadId: string) =>
      askMail({ type: 'mail_archive', requestId, threadId }, (mail) => archivingMailThread(mail, requestId, threadId)),
    unarchiveMailThread: (requestId: string, threadId: string) =>
      askMail({ type: 'mail_unarchive', requestId, threadId }, (mail) => unarchivingMailThread(mail, requestId, threadId)),
    runMailTriage: () => send({ type: 'mail_triage_run' }),
    /** `instruction` with `current` asks for a new version of the text in the draft pane. */
    startMailDraft: (draftId: string, threadId: string, instruction?: string, current?: string) =>
      askMail({ type: 'mail_draft_start', draftId, threadId, ...(instruction === undefined ? {} : { instruction }),
        ...(current === undefined ? {} : { current }) }, (mail) => startingMailDraft(mail, draftId, threadId)),
    stopMailDraft: (draftId: string) =>
      askMail({ type: 'mail_draft_stop', draftId }, (mail) => stoppedMailDraft(mail, draftId)),
    /**
     * The user's own Send, a reply unless `forward` names the message it forwards and which of
     * its attachments go along. `mail_result` under `requestId` says whether delivery was confirmed.
     */
    sendMail: (requestId: string, threadId: string, to: string, body: string, cc?: string, forward?: Extract<ClientMessage, { type: 'mail_send' }>['forward']) =>
      send({ type: 'mail_send', requestId, threadId, to, body, ...(cc === undefined || cc === '' ? {} : { cc }), ...(forward === undefined ? {} : { forward }) }),
  }
}
