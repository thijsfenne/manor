import type { Chat } from '@manor/contracts'
import { DialogBoundary, retryableLazy } from '../RecoveryBoundary'
import type { ProjectDialogState } from '../projects/ProjectDialogHost'
import type { RightPanelId } from '../../useRightPanel'
import type { GroupDialogState } from '../../useChatDialogs'
import type { useChatSwitcher } from '../../useChatSwitcher'
import type { useRevealRequests } from '../../useRevealRequests'
import { chatOf, type ChatListRow, type Inbox, type ProjectThreadRow } from '../../state'
import type { Manor } from '../../useWorkspace'

// Dialogs that exist only while open, kept out of the first chunk.
const ProjectDialogHost = retryableLazy(() => import('../projects/ProjectDialogHost').then((module) => module.ProjectDialogHost))
const GroupDialog = retryableLazy(() => import('../chats/GroupDialog').then((module) => module.GroupDialog))
const SessionBotsDialog = retryableLazy(() => import('../SessionBotsDialog').then((module) => module.SessionBotsDialog))
const SearchDialog = retryableLazy(() => import('../SearchDialog').then((module) => module.SearchDialog))
const ChatSwitcher = retryableLazy(() => import('../ChatSwitcher').then((module) => module.ChatSwitcher))

/**
 * The workspace's modal layer: the project and group dialogs, the Session bots list,
 * the ⌘K palette and the Ctrl+Tab switcher. Each renders only while it is open; which
 * one is open is `Workspace`'s, because the sidebar and the shortcuts open them.
 */
export function WorkspaceDialogs({
  manor,
  chatRows,
  chatInbox,
  searchInbox,
  threadRows,
  runsByRoutine,
  open,
  projectDialog,
  onCloseProjectDialog,
  managingBots,
  onCloseManagingBots,
  onEditBot,
  onNewSessionBot,
  groupDialog,
  onCloseGroup,
  onCreateGroup,
  searchOpen,
  onCloseSearch,
  canStartChat,
  canOpenNoteBeside,
  reveals,
  onStartChat,
  onOpenChat,
  onShowPanel,
  onOpenKnowledge,
  onOpenReminders,
  switcher,
}: {
  manor: Manor
  chatRows: ChatListRow[]
  chatInbox: Inbox
  searchInbox: Inbox
  threadRows: ProjectThreadRow[]
  runsByRoutine: Record<string, Chat[]>
  /** The chat on the stage, beside which a note may open. */
  open: Chat | null
  projectDialog: ProjectDialogState | null
  onCloseProjectDialog: () => void
  managingBots: boolean
  onCloseManagingBots: () => void
  onEditBot: (botId: string) => void
  onNewSessionBot: () => void
  groupDialog: GroupDialogState | null
  onCloseGroup: () => void
  onCreateGroup: (memberIds: string[], name: string, requestId?: string) => boolean
  searchOpen: boolean
  onCloseSearch: () => void
  canStartChat: boolean
  canOpenNoteBeside: boolean
  reveals: ReturnType<typeof useRevealRequests>
  onStartChat: () => void
  onOpenChat: (chatId: string) => void
  onShowPanel: (chatId: string, panel: RightPanelId) => void
  onOpenKnowledge: () => void
  onOpenReminders: () => void
  switcher: ReturnType<typeof useChatSwitcher>
}) {
  const { workspace, status } = manor
  return (
    <>
      {projectDialog === null ? null : (
        <DialogBoundary onClose={onCloseProjectDialog}>
        <ProjectDialogHost
          // Keyed on which project it is about, so every opening starts from a
          // freshly seeded draft rather than the previous one's leftovers.
          key={projectDialog.mode === 'create' ? 'create' : projectDialog.projectId}
          dialog={projectDialog}
          projects={workspace.projects}
          notice={workspace.notice}
          requestEvents={manor.requestEvents}
          dirs={workspace.dirs}
          onNewProject={manor.createProject}
          onUpdateProject={manor.updateProject}
          repoIcons={workspace.repoIcons}
          onFindRepoIcon={manor.findRepoIcon}
          onListDirs={manor.listDirs}
          onCloseDirs={manor.closeDirs}
          onDismissNotice={manor.dismissNotice}
          onClose={onCloseProjectDialog}
          onDeleteProject={manor.deleteProject}
        />
        </DialogBoundary>
      )}

      {!managingBots ? null : (
        <DialogBoundary onClose={onCloseManagingBots}>
        <SessionBotsDialog
          bots={workspace.bots}
          onEdit={(botId) => { onCloseManagingBots(); onEditBot(botId) }}
          onNewSessionBot={onNewSessionBot}
          onClose={onCloseManagingBots}
        />
        </DialogBoundary>
      )}

      {groupDialog === null ? null : (
        <DialogBoundary onClose={onCloseGroup}>
        {groupDialog.mode === 'create' ? (
        <GroupDialog
          mode="create"
          bots={workspace.bots}
          members={[]}
          notice={workspace.notice}
          requestEvents={manor.requestEvents}
          onSubmit={onCreateGroup}
          onClose={onCloseGroup}
        />
      ) : (
        <GroupDialog
          // Keyed on the group, so every opening starts from that group's own members
          // rather than the previous one's.
          key={groupDialog.chatId}
          mode="edit"
          bots={workspace.bots}
          members={chatOf(workspace, groupDialog.chatId)?.memberIds ?? []}
          title={chatOf(workspace, groupDialog.chatId)?.title ?? ''}
          notice={workspace.notice}
          requestEvents={manor.requestEvents}
          onSubmit={(memberIds) => {
            // Not sent keeps the picks on screen; the server's word closes nothing either way.
            const sent = manor.setChatMembers(groupDialog.chatId, memberIds)
            if (sent) onCloseGroup()
            return sent
          }}
          onDelete={() => {
            const sent = manor.deleteChat(groupDialog.chatId)
            if (sent) onCloseGroup()
            return sent
          }}
          onClose={onCloseGroup}
        />
        )}
        </DialogBoundary>
      )}

      {!searchOpen ? null : (
        <DialogBoundary onClose={onCloseSearch}>
        <SearchDialog
          chats={chatRows}
          inbox={chatInbox}
          searchInbox={searchInbox}
          threadRows={threadRows}
          runs={runsByRoutine}
          bots={workspace.bots}
          reminders={workspace.reminders}
          connected={status === 'live'}
          search={manor.search}
          requestEvents={manor.requestEvents}
          onLoadReminders={manor.loadReminders}
          canStartChat={canStartChat}
          canOpenNoteBeside={canOpenNoteBeside}
          onStartChat={() => {
            onCloseSearch()
            onStartChat()
          }}
          onOpenChat={(chatId) => {
            onCloseSearch()
            onOpenChat(chatId)
          }}
          onOpenMessage={(chatId, eventId) => {
            onCloseSearch()
            onOpenChat(chatId)
            reveals.reveal(chatId, { eventId })
          }}
          onOpenNote={(path, beside) => {
            onCloseSearch()
            if (beside && open !== null) {
              reveals.requestNote(path, open.id)
              onShowPanel(open.id, 'knowledge')
              return
            }
            reveals.requestNote(path, null)
            onOpenKnowledge()
          }}
          onOpenReminder={(reminderId) => {
            onCloseSearch()
            reveals.requestReminder(reminderId)
            onOpenReminders()
          }}
          onClose={onCloseSearch}
        />
        </DialogBoundary>
      )}

      {!switcher.open ? null : (
        <DialogBoundary onClose={switcher.cancel}>
        <ChatSwitcher
          items={switcher.items}
          highlightId={switcher.highlightId}
          onHover={switcher.highlight}
          onPick={switcher.pick}
          onCancel={switcher.cancel}
        />
        </DialogBoundary>
      )}
    </>
  )
}
