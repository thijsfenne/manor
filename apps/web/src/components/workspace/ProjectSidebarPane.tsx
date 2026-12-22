import { useMemo } from 'react'
import { DEFAULT_USER_PROFILE, isFolder, type Chat } from '@manor/contracts'
import { lastTurnSelectedMemoryPaths, projectWritesKey } from '../../messageMeta'
import { ARCHIVE_KEEP_MS, changeableAnswers, rowsOf, sessionLiveOf, sessionReadyRow, threadOf, threadUpdates, type SessionOverview } from '../../state'
import { DEFAULT_PROFILE_PHOTO } from '../AccountPopover'
import { AgentFiles } from '../agents/AgentFiles'
import { ProjectSidebar } from '../inbox/ProjectSidebar'
import { NotesActionsContext, type NotesActions } from '../NotesLine'
import { ProjectMemoryPanel } from '../ProjectMemoryPanel'
import { ThreadUpdates } from '../ThreadUpdates'
import type { SessionReadiness } from '../WorkDecisionDock'
import type { WorkResultActions } from '../WorkResultBody'
import type { StageKit } from './ChatStage'

const NO_SESSIONS: SessionOverview = { waiting: [], working: [], background: [], settled: [], archived: [], archiveKeepMs: ARCHIVE_KEEP_MS }

/**
 * The project sidebar on the stage: beside its thread, over it in full screen, or as the
 * list beside a Session opened there. Feeds each tab from the workspace the way the
 * panels it replaced were fed: the overview, the thread's own file library and Context.
 */
export function ProjectSidebarPane({ kit, thread }: { kit: StageKit; thread: Chat }) {
  const { manor, split, nav, reveals } = kit
  const { workspace, status } = manor
  const project = workspace.projects.find((entry) => entry.threadChatId === thread.id)
  const events = threadOf(workspace, thread.id)
  const rows = useMemo(() => rowsOf(events, thread.kind), [events, thread.kind])
  const usedPaths = useMemo(() => new Set(lastTurnSelectedMemoryPaths(rows)), [rows])
  const memoryWrites = useMemo(() => projectWritesKey(events.events), [events.events])
  const { activity, subagents, backgroundWork } = workspace
  const live = sessionLiveOf({ activity, subagents, backgroundWork })
  const resultActions: WorkResultActions = {
    requestEvents: manor.requestEvents,
    connected: status === 'live',
    accept: manor.confirmWorkGoal,
    revise: manor.reviseWorkGoal,
    retry: manor.retryWorkCompletion,
    approveFix: manor.approveMergeFix,
    askCheckout: (chatId) => { manor.askCheckoutStatus(chatId) },
  }
  // A proposal's Accept and a file's message both sit in the thread, which full screen covers.
  const backToThread = () => {
    if (split.sidebarDetail) split.showOverview()
    split.setSidebarFull(false)
  }
  const updates = useMemo(() => threadUpdates(rows), [rows])
  const changeable = useMemo(() => new Set(changeableAnswers(events.events).keys()), [events.events])
  const notesActions: NotesActions = {
    requestEvents: manor.requestEvents,
    connected: status === 'live',
    undoWrite: (writeId, requestId) => manor.undoMemoryWrite(thread.id, writeId, requestId),
    editAgent: kit.editAgent,
  }
  const { sessionRepos, chats } = workspace
  const readiness: SessionReadiness = {
    excluded: (sessionId) => sessionRepos[sessionId]?.excluded,
    ask: manor.askSessionRepo,
    updatedAt: (sessionId) => chats.find((candidate) => candidate.id === sessionId)?.lastMessageAt,
  }

  return (
    <ProjectSidebar
      threadId={thread.id}
      full={split.sidebarFull}
      detail={split.sidebarDetail}
      onFull={split.setSidebarFull}
      onClose={() => split.closeSessionsSide(thread.id)}
      overview={split.sessionOverview ?? NO_SESSIONS}
      overviewProps={{
        agents: workspace.agents,
        onOpen: nav.openChat,
        onRevealProposal: (rowKey) => {
          backToThread()
          reveals.reveal(thread.id, { rowKey })
        },
        onSetSettled: nav.setChatSettled,
        onSetArchived: manor.setChatArchived,
        onDeleteChat: manor.deleteChat,
        project,
        openLabel: (title) => `Open ${title} on the right`,
        ...(split.sidebarDetail && kit.stage.visibleSplit?.rightChatId != null ? { selectedId: kit.stage.visibleSplit.rightChatId } : {}),
      }}
      readyRowOf={(row) => row.chat === null ? undefined
        : sessionReadyRow(row.chat, workspace.workHandoffs, workspace.chats, workspace.projects, workspace.agents, workspace.checkoutStatus, live)}
      resultActions={resultActions}
      readiness={readiness}
      files={({ grid, query }) => (
        <AgentFiles
          // The grid pages by whole rows and the list by five, so each starts its own count.
          key={grid ? 'grid' : 'list'}
          chatId={thread.id}
          name={project?.name ?? thread.title}
          emptyLine="Files you attach and files the thread makes show up here."
          files={workspace.dmFiles[thread.id]}
          revision={events.events.at(-1)?.id ?? ''}
          status={status}
          agents={workspace.agents}
          user={{ name: workspace.profile?.name ?? DEFAULT_USER_PROFILE.name, photo: workspace.profile?.avatar ?? DEFAULT_PROFILE_PHOTO }}
          onLoad={manor.getDmFiles}
          onShowInChat={(eventId) => {
            backToThread()
            reveals.reveal(thread.id, { eventId })
          }}
          grid={grid}
          query={query}
        />
      )}
      context={(refresh) => project === undefined ? null : (
        <ProjectMemoryPanel
          key={project.id}
          bare={{ refresh }}
          projectId={project.id}
          status={status}
          requestEvents={manor.requestEvents}
          onLoad={manor.getProjectMemory}
          onOpenSession={nav.openChat}
          {...(updates[0] === undefined ? {} : {
            updates: {
              at: updates[0].at,
              view: (
                <NotesActionsContext.Provider value={notesActions}>
                  <ThreadUpdates
                    updates={updates}
                    changeable={changeable}
                    onChangeAnswer={(noteId) => {
                      // The choice opens above the thread's composer, which full screen covers.
                      backToThread()
                      reveals.changeAnswer(thread.id, noteId)
                    }}
                  />
                </NotesActionsContext.Provider>
              ),
            },
          })}
          refreshKey={memoryWrites}
          usedPaths={usedPaths}
          {...(workspace.contextFiles === null ? {} : { userFiles: workspace.contextFiles.files })}
          onLoadUserFiles={manor.requestContextFiles}
          memoryScope={project.memoryScope === 'knowledge' || isFolder(project) ? 'knowledge' : 'project'}
          summaryChatId={thread.id}
          onLoadSummary={manor.getChatSummary}
        />
      )}
    />
  )
}
