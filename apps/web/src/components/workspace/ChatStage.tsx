import { useEffect, type ReactNode } from 'react'
import { DmRuntimePicker, namesDmRuntime } from '../DmRuntimePicker'
import { ArrowExpand01Icon, ArrowShrink01Icon, BotIcon, BubbleChatIcon, Cancel01Icon, CellsIcon } from '@hugeicons/core-free-icons'
import { isFolder, isOpenRoom, type Chat, type DesktopBrowserBridge, type MessageQuote, type MessageReply, type NoteQuote, type PageContextAttachment } from '@manor/contracts'
import { SessionsOverviewDoor, SettleButton } from '../inbox/ProjectSessionsOverview'
import { markSidebarOpening, ProjectSidebarToggle } from '../inbox/ProjectSidebar'
import { ProjectSidebarPane } from './ProjectSidebarPane'
import { ChatPane } from '../ChatPane'
import { ChatPanelRegion, type SidebarRoom } from '../ChatPanelRegion'
import { BrowserPreview } from '../BrowserPreview'
import { SimulatorFloat } from '../SimulatorPanel'
import { ExternalLinkProvider, type ShowAgentBrowser } from '../ExternalLink'
import { ConnectCardProvider } from '../ConnectCards'
import { DesignCardProvider } from '../../canvas/DesignChangeCards'
import { chatHelperFlags } from '../../chatHelpers'
import { chatRailItems, offersSideChat, type RailItem } from '../RightRail'
import { WorkspaceHeader } from '../WorkspaceHeader'
import { BARE_ROWS, HEADED_ROWS, TopBarSlotContext, type TopBarSlot } from '../TopBar'
import { IconButton } from '../ui/IconButton'
import { EmptyState } from '../ui/EmptyState'
import { DiffReviewContext } from '../session/diffReview'
import { SESSION_SCOPE } from '../session/diffScope'
import { DraftStage } from './DraftStage'
import { chatRoster } from '../../chatRoster'
import { chatHasRepo } from '../../sessionRepo'
import { splitPaneContentWidth } from '../../splitStage'
import {
  chatOf,
  isHomeRoom,
  roomOf,
  isProjectThread,
  participantIds,
  sitsSettled,
  threadOf,
  waitingOnYou,
  withSessionTitle,
  type TurnRow,
} from '../../state'
import type { useFloatingBrowser } from '../../useBrowserPlace'
import type { useChatDialogs } from '../../useChatDialogs'
import type { useChatReplies } from '../../useChatReplies'
import { insertQuoteIntoDraft } from '../../composerDrafts'
import { AnnotateImageContext, annotateImageFor } from '../annotateImage'
import type { usePageContexts } from '../../useChatSide'
import type { useOutboundDraftActions } from '../../useOutboundDraftActions'
import type { usePanelSelections } from '../../usePanelSelections'
import type { useRevealRequests } from '../../useRevealRequests'
import { layoutHas, offeredLayout, offeredPanels, type PanelLayout, type useRightPanel } from '../../useRightPanel'
import { subagentChrome } from '../../subagentChrome'
import type { useSplitActions, useSplitStage } from '../../useSplitStage'
import type { Theme } from '../../useTheme'
import type { useWorkspaceNav } from '../../useWorkspaceNav'
import type { Manor } from '../../useWorkspace'
import { hasOwnBrowserPanel } from '../../websiteLinkRoute'

/** One empty list for every pane without page contexts, so the composer keeps its props. */
const NO_PAGE_CONTEXTS: PageContextAttachment[] = []

/**
 * What every chat pane on the stage draws from, built by `Workspace` on each render. The
 * Browser place's session column is a pane too, so this travels there as well.
 */
export interface StageKit {
  manor: Manor
  phone: boolean
  /** The chat the stage is about: the one that was clicked, see `open` in `Workspace`. */
  open: Chat | null
  stage: ReturnType<typeof useSplitStage>
  split: ReturnType<typeof useSplitActions>
  nav: ReturnType<typeof useWorkspaceNav>
  dialogs: ReturnType<typeof useChatDialogs>
  rightPanel: ReturnType<typeof useRightPanel>
  panels: ReturnType<typeof usePanelSelections>
  replies: ReturnType<typeof useChatReplies>
  pageContexts: ReturnType<typeof usePageContexts>
  reveals: ReturnType<typeof useRevealRequests>
  floatingBrowser: ReturnType<typeof useFloatingBrowser>
  floatingSimulator: ReturnType<typeof useFloatingBrowser>
  browserBridge: DesktopBrowserBridge | undefined
  /** The open chat's rail and what its region shows; each pane of a split works out its own. */
  railItems: RailItem[]
  activeLayout: PanelLayout
  /** The open chat's running turns. */
  running: TurnRow[]
  stageWidth: number
  /** What the stage's one panel region needs to fold the sidebar for its panels. */
  sidebarRoom: SidebarRoom
  hasVault: boolean
  settingsOpen: boolean
  focusMode: boolean
  /** The screen changed on the way into this render, so the panel region lands without motion. */
  chatSwitched: boolean
  /** The one pane whose region owns the native browser page. */
  browserViewChatId: string | undefined
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  /** The "show sidebar" handle, only where there is a sidebar to show. */
  sidebarHandle: (() => void) | undefined
  subagentPath: (chatId: string) => readonly string[]
  pushSubagentView: (chatId: string, toolCallId: string) => void
  popSubagentView: (chatId: string) => void
  draftActionsFor: ReturnType<typeof useOutboundDraftActions>
  sendToChat: Manor['sendToChat']
  openWebsiteUrl: (url: string, chatId?: string) => boolean
  /** The Browsing line's Show; absent without the desktop Browser. */
  showAgentBrowser: ShowAgentBrowser | undefined
  sendToBrowser: (url: string) => Promise<void>
  openSessionDiff: (chatId: string) => void
  editAgent: (agentId: string) => void
  /** Opens the blank agent form set to a Session agent. */
  newSessionAgent: () => void
  leaveFocusMode: () => void
  onDialogChange: (open: boolean) => void
}

/**
 * The chat stage: one chat with its panel region, a split of two panes, a project thread
 * beside its sessions overview, or the new-chat draft. Every pane portals its header into
 * the top bar group above it.
 */
export function ChatStage({
  kit,
  draftSide,
  railShown,
  browserShown,
  barSlots,
  canStartChat,
  theme,
}: {
  kit: StageKit
  /** The pane a draft holds in a split, null when there is no draft in one. */
  draftSide: 'left' | 'right' | null
  railShown: boolean
  browserShown: boolean
  barSlots: { left: HTMLElement | null; right: HTMLElement | null }
  canStartChat: boolean
  theme: Theme
}) {
  const { manor, phone, open, stage, split, nav, dialogs, rightPanel, floatingBrowser, floatingSimulator, browserBridge, running, focusMode } = kit
  const { workspace, status } = manor
  const { visibleSplit, roomUp } = stage
  const { splitStage, splitRightPane, overviewShown, paneSplit, sidebarFull, sidebarDetail, setSidebarFull, showOverview } = split
  const { ratio: splitRatio, resizing: splitResizing, resizeProps: splitResizeProps } = stage.ratio
  const { newChatDraft } = dialogs
  const { sidebarCollapsed, onToggleSidebar: toggleSidebar, activeLayout, stageWidth } = kit
  const leftSplitChat = visibleSplit === null ? null : chatOf(workspace, visibleSplit.leftChatId)
  const rightSplitChat = visibleSplit === null ? null : chatOf(workspace, visibleSplit.rightChatId)

  const openProject = roomOf(workspace, open?.projectId)
  const draftProject = roomOf(workspace, dialogs.draftProjectId)
  // "No project" is the home room, so a draft sitting there reads as having none.
  const draftNamedProject = draftProject !== undefined && !isHomeRoom(draftProject.id) ? draftProject : undefined
  // The header names a draft's project only while the bar does: the home room stays under the hood.
  const headerProject = draftProject === undefined ? openProject : draftNamedProject
  const draftAgent = workspace.agents.find((agent) => agent.id === dialogs.draftAgentId)
  const singleChat = open?.mode === 'single'
  // A Single Session has an agents door only for its subagents.
  const agentsDoor = kit.railItems.find((item) => item.id === 'agents')
  const phoneAgentsDoor = agentsDoor !== undefined
  const phoneAgentsBusy = agentsDoor?.busy === true
  /** The persona an open DM is addressed to; a DM has no agents panel to set her in. */
  const dmAgent =
    open?.kind === 'dm' ? workspace.agents.find((agent) => agent.id === open.memberIds[0]) : undefined
  const pairAgents = newChatDraft === null && open?.kind === 'pair'
    ? open.memberIds.flatMap((id) => {
        const agent = workspace.agents.find((candidate) => candidate.id === id)
        return agent === undefined ? [] : [agent]
      })
    : []
  const pairTitle = pairAgents.map((agent) => agent.name).join(' and ')
  const headerAgent = draftAgent ?? dmAgent
  // A DM not written to yet has no chat, so no pin to replace.
  const draftRuntime = newChatDraft?.target.kind === 'dm' && namesDmRuntime(draftAgent) ? (
    <DmRuntimePicker key={draftAgent.id} agent={draftAgent} disabled={status !== 'live'} onSaveAgent={manor.saveAgent} />
  ) : undefined

  const paneSlot = (side: 'left' | 'right'): TopBarSlot | null =>
    phone ? null : { element: barSlots[side], focused: visibleSplit === null || roomUp || visibleSplit.focus === side }

  // Escape steps out of the full-screen sidebar one level at a time: the Session open
  // beside the list first, then full screen. A popover or field that took the key prevents
  // the default before it reaches the window, and an open dialog keeps it.
  useEffect(() => {
    if (!sidebarFull) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[aria-modal="true"]') !== null) return
      event.preventDefault()
      if (sidebarDetail) showOverview()
      else setSidebarFull(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sidebarFull, sidebarDetail, showOverview, setSidebarFull])

  const renderEmptyPane = (side?: 'left' | 'right') => {
    const paneFocused = visibleSplit === null || visibleSplit.focus === side
    const focus = () => {
      if (side !== undefined && !paneFocused) split.focusSplitSide(side)
    }
    return (
      <div
        className={`relative grid h-full min-h-0 min-w-0 ${phone ? HEADED_ROWS : BARE_ROWS} bg-bg`}
        onPointerDown={focus}
        onFocusCapture={focus}
        data-focused={paneFocused ? 'true' : 'false'}
      >
        <WorkspaceHeader
          title="No session open"
          status={status}
          sidebarCollapsed={side !== 'right' && sidebarCollapsed}
          onToggleSidebar={toggleSidebar}
          trailing={side === undefined ? undefined : (
            <IconButton icon={Cancel01Icon} label="Close pane" onClick={() => split.closeSplitSide(side)} />
          )}
        />
        {paneFocused ? null : <div aria-hidden="true" className="split-focus-overlay" />}
        <main className="flex min-h-0 flex-col bg-bg">
          <EmptyState
            icon={CellsIcon}
            title="No session open"
            action={{
              label: 'New session',
              disabled: !canStartChat,
              onClick: () => {
                if (side !== undefined) stage.setSplitDraftSide(side)
                nav.startChat()
              },
            }}
          />
        </main>
      </div>
    )
  }

  const renderDraftPane = (side: 'left' | 'right') => {
    const paneFocused = visibleSplit === null || visibleSplit.focus === side
    return (
      <div
        className="relative grid h-full min-h-0 min-w-0 grid-rows-[minmax(0,1fr)_auto] bg-bg"
        onPointerDown={() => {
          if (visibleSplit !== null && visibleSplit.focus !== side) split.focusSplitSide(side)
        }}
        onFocusCapture={() => {
          if (visibleSplit !== null && visibleSplit.focus !== side) split.focusSplitSide(side)
        }}
        data-focused={paneFocused ? 'true' : 'false'}
      >
        <WorkspaceHeader
          title={newChatDraft?.target.kind === 'dm' ? 'New chat' : ''}
          persona={headerAgent}
          project={newChatDraft?.target.kind === 'dm' ? draftNamedProject : undefined}
          {...(draftRuntime === undefined ? {} : { runtime: draftRuntime })}
          status={status}
          overlay
          sidebarCollapsed={side === 'left' ? sidebarCollapsed : false}
          onToggleSidebar={toggleSidebar}
          trailing={
            <span className="pointer-events-auto">
              <IconButton icon={Cancel01Icon} label="Close pane" onClick={() => split.closeSplitSide(side)} />
            </span>
          }
        />
        {paneFocused ? null : <div aria-hidden="true" className="split-focus-overlay" />}
        {newChatDraft === null ? null : (
          <DraftStage draft={newChatDraft} inPane phone={phone} theme={theme} manor={manor} dialogs={dialogs} pageContexts={kit.pageContexts} onNewSessionAgent={kit.newSessionAgent} />
        )}
      </div>
    )
  }

  /**
   * Two panes side by side at the shared ratio. Focus mode shows the focused one alone;
   * the other stays mounted but out of layout, so it comes back with its own state.
   *
   * A project room passes `room`: its sidebar in full screen hides the thread the same
   * way (mounted, out of layout, its header kept out of the bar) and takes the stage,
   * or stands as the narrow list left of a Session opened from it. Its panes keep their
   * keys across those arrangements, so the thread never remounts, and they change instantly.
   */
  const renderSplitFrame = (left: ReactNode, right: ReactNode, focus: 'left' | 'right', room?: { list: ReactNode | null }) => {
    const full = room !== undefined && sidebarFull
    // Full screen shows the right pane (the sidebar, or the Session beside its list), so Focus mode keeps that one.
    const kept = full ? 'right' : focus
    const list = full ? room.list : null
    const instant = splitResizing || focusMode || room !== undefined
    const motionClass = instant ? '' : 'duration-[280ms] ease-[var(--ease-arrive)] motion-safe:transition-[flex-basis]'
    const leftShare = list === null ? splitRatio : split.paneRatio
    return (
      <div className="relative grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)]">
        <div className="flex min-h-0 min-w-0">
          <div
            key="left"
            className={`min-h-0 min-w-0 ${motionClass} ${(focusMode && kept !== 'left') || full ? 'hidden' : ''}`}
            style={{ flex: focusMode ? '1 1 100%' : `0 1 ${splitRatio * 100}%` }}
          >
            <TopBarSlotContext.Provider value={full ? { element: null, focused: false } : paneSlot('left')}>{left}</TopBarSlotContext.Provider>
          </div>
          {list === null ? null : (
            <div key="list" className={`min-h-0 min-w-0 ${focusMode ? 'hidden' : ''}`} style={{ flex: `0 1 ${leftShare * 100}%` }}>
              <TopBarSlotContext.Provider value={paneSlot('left')}>{list}</TopBarSlotContext.Provider>
            </div>
          )}
          <div
            key="resize"
            {...splitResizeProps}
            className={`relative z-10 w-0 flex-none cursor-col-resize touch-none outline-none ${focusMode || full ? 'hidden' : ''}`}
          >
            <div className="absolute inset-y-0 -left-1 w-2" />
          </div>
          <div
            key="right"
            ref={splitRightPane}
            className={`relative min-h-0 min-w-0 ${focusMode || (full && list === null) ? '' : 'border-l border-line'} ${motionClass} ${focusMode && kept !== 'right' ? 'hidden' : ''}`}
            style={{ flex: focusMode || (full && list === null) ? '1 1 100%' : `0 1 ${(1 - leftShare) * 100}%` }}
          >
            <TopBarSlotContext.Provider value={full && list === null ? paneSlot('left') : paneSlot('right')}>{right}</TopBarSlotContext.Provider>
          </div>
        </div>
      </div>
    )
  }

  const chatPane = (chat: Chat, side: 'left' | 'right') => <StageChatPane kit={kit} chat={chat} side={side} />
  // Keyed by thread, so one project's tab, search and slide never carry over to the next.
  const sidebarPane = (thread: Chat) => <ProjectSidebarPane key={thread.id} kit={kit} thread={thread} />

  return (
    // The rail sits outside the positioned box below it, so an expanded files
    // panel covers the chat and never the way back out of it.
    <div className="grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)_auto] bg-bg">
    {/* The stage takes a sidebar drag anywhere, the chat's side panel included;
        the pane it would open is the right half, or the right pane of a split. */}
    <div ref={splitStage} className="relative grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)_auto] bg-bg">
      {/* The composer is a row, not an overlay. It grows with the draft, and a
          transcript that reserved a fixed strip for it lost its last message the
          moment the draft outgrew the guess. */}
      <div className="relative grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)_auto] bg-bg">
      {visibleSplit !== null ? renderSplitFrame(
        draftSide === 'left' ? renderDraftPane('left') : leftSplitChat === null ? renderEmptyPane('left') : chatPane(leftSplitChat, 'left'),
        draftSide === 'right' ? renderDraftPane('right') : rightSplitChat === null ? renderEmptyPane('right') : chatPane(rightSplitChat, 'right'),
        visibleSplit.focus,
        roomUp && leftSplitChat !== null ? { list: sidebarPane(leftSplitChat) } : undefined,
      ) : overviewShown && open !== null ? renderSplitFrame(chatPane(open, 'left'), sidebarPane(open), 'left', { list: null })
      : nav.activeView === 'empty-chat' && newChatDraft === null ? renderEmptyPane() : open !== null && newChatDraft === null ? (
        <div className="relative grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)]">
          {floatingBrowser.floatingChatId === open.id && !focusMode ? (
            <div className="pointer-events-none absolute inset-x-4 top-4 z-[var(--z-browser-controls)] flex justify-end">
              <BrowserPreview key={open.id} chatId={open.id} bridge={browserBridge}
                activity={manor.browserUse[open.id]} sidebarOpen={browserShown}
                manual
                dismissed={floatingBrowser.isDismissed(open.id)}
                onDismiss={() => floatingBrowser.dismiss(open.id)}
                onOpen={() => { floatingBrowser.land(); rightPanel.show('browser') }}
                turns={running} onStop={manor.stopTurn}
              />
            </div>
          ) : null}
          {floatingSimulator.floatingChatId === open.id && !focusMode && !floatingSimulator.isDismissed(open.id) ? (
            <div className="pointer-events-none absolute inset-x-4 top-4 z-[var(--z-browser-controls)] flex justify-end">
              <SimulatorFloat
                state={manor.workspace.simulator}
                selection={manor.workspace.houseSettings?.simulatorDevices ?? null}
                connected={manor.status === 'live'}
                onAction={manor.simulatorAction}
                onDock={() => { floatingSimulator.land(); rightPanel.show('simulator') }}
                onClose={() => floatingSimulator.dismiss(open.id)}
              />
            </div>
          ) : null}
          {chatPane(open, 'left')}
        </div>
      ) : (
      <>
      {/* Names the chat the stage is about, which is the one that was clicked. No
          second "opening…" label beside it any more: the title is already that
          chat's, and a thread that is still on its way says so in its own space. */}
      <WorkspaceHeader
        title={newChatDraft === null ? (open?.kind === 'pair' ? pairTitle : (open === null ? 'No chat open' : withSessionTitle(open).title)) : newChatDraft.target.kind === 'dm' ? 'New chat' : ''}
        persona={headerAgent}
        {...(pairAgents.length === 0 ? {} : { pairPersonas: pairAgents })}
        {...(draftRuntime === undefined ? {} : { runtime: draftRuntime })}
        project={newChatDraft === null ? (singleChat && open?.routineId != null ? undefined : headerProject) : newChatDraft.target.kind === 'dm' ? headerProject : undefined}
        {...(newChatDraft === null && singleChat && open?.routineId != null
          ? { section: 'routines' as const, parent: { label: 'Scheduled tasks', onClick: nav.openRoutines } }
          : {})}
        status={status}
        overlay
        sidebarCollapsed={sidebarCollapsed}
        phoneBack={phone}
        onToggleSidebar={toggleSidebar}
        trailing={
          !phone || open === null || open.kind === 'pair' || (singleChat && !phoneAgentsDoor) || newChatDraft !== null ? undefined : (
            <PhoneAgentsButton className="pointer-events-auto relative block" running={running.length > 0 || phoneAgentsBusy}
              selected={layoutHas(activeLayout, 'agents')} onClick={() => rightPanel.show('agents')} />
          )
        }
        {...(!phone && headerProject !== undefined && !isHomeRoom(headerProject.id) && !isFolder(headerProject)
          ? {
              onEditProject: () =>
                dialogs.openProjectDialog({ mode: 'edit', projectId: headerProject.id }),
            }
          : {})}
        {...(headerAgent === undefined
          ? {}
          : // The face in the header opens Agent settings beside the DM, as the rail door does.
            { onEditPersona: () => kit.editAgent(headerAgent.id) })}
      />

      {newChatDraft !== null ? (
        <DraftStage draft={newChatDraft} inPane={false} phone={phone} theme={theme} manor={manor} dialogs={dialogs} pageContexts={kit.pageContexts} onNewSessionAgent={kit.newSessionAgent} />
      ) : (
        <main className="flex min-h-0 min-w-0 justify-center bg-bg">
          {workspace.hasDirectory && workspace.chats.length === 0 ? (
            <EmptyState
              icon={BubbleChatIcon}
              title="No chats yet"
              description="Start a session here, or pick an agent in the sidebar."
              action={{ label: 'New session', disabled: !canStartChat, onClick: () => nav.startChat() }}
            />
          ) : (
            <p className="late-note mx-5 mt-14 mb-0 self-start text-dim">
              {workspace.hasDirectory ? 'Opening a chat…' : 'Connecting to the workspace…'}
            </p>
          )}
        </main>
      )}
      </>
      )}
      </div>

      {!paneSplit && open !== null && railShown ? <StagePanel kit={kit} chat={open} layout={activeLayout} availableWidth={stageWidth} hidden={subagentChrome(kit.subagentPath(open.id)).panelHidden} sidebarRoom={kit.sidebarRoom} /> : null}
    </div>

    </div>
  )
}

/**
 * One chat on the stage: alone, as either pane of a split, as the thread of a project
 * room, or as the Browser place's session column, which passes `pane` for its own
 * header controls and has no panels of its own.
 */
export function StageChatPane({
  kit,
  chat,
  side,
  pane,
}: {
  kit: StageKit
  chat: Chat
  side: 'left' | 'right'
  pane?: { trailing: ReactNode }
}) {
  const { manor, phone, open, stage, split, nav, dialogs, rightPanel, replies, reveals, focusMode } = kit
  const { workspace, status } = manor
  const { visibleSplit, roomUp, canSplit, roomThreadOf } = stage
  const { overviewShown, stageThreadId, sessionOverview, paneSplit, closeSessionsSide, showOverview, forgetRoom, sidebarDetail, setSidebarFull } = split
  const { pageContextsByChat, removePageContext } = kit.pageContexts
  const { revealEvent, clearRevealEvent, reveal, answerChange, changeAnswer } = reveals
  // Methods by name: the compiler keys a call like `replies.set(…)` on `replies`, and every
  // object in the kit is new with each push, so a callback calling through it would be too.
  const { set: setReply, clear: clearReply, of: replyOf } = replies
  const { show: showPanel, showFor, toggleFor, layoutFor } = rightPanel
  const { openChat, setChatSettled, openRoutines, goBack } = nav
  const { focusSplitSide, closeSplitSide } = split
  const { openFileFor, reviewerFor } = kit.panels
  const { subagentPath, pushSubagentView, popSubagentView, draftActionsFor, leaveFocusMode, editAgent, openSessionDiff, sendToChat, openWebsiteUrl } = kit
  const { openProjectDialog, bornChat, newChatDraft } = dialogs
  // Both halves of a project room stay live: no scrim, no muted title (2026-10-11).
  const paneFocused = visibleSplit === null || roomUp || visibleSplit.focus === side
  // The thread's door to its sidebar while the sidebar is closed. Where no split fits, the
  // Sessions overview opens as a popover instead, as before the sidebar (2026-10-12).
  const sessionsShown = overviewShown || roomUp
  const overviewDoor = pane !== undefined || side !== 'left' || stageThreadId !== chat.id || sessionOverview === null ? null
    : canSplit ? (sessionsShown ? null : <ProjectSidebarToggle open={false} waiting={waitingOnYou(sessionOverview)} onToggle={() => {
      markSidebarOpening(chat.id)
      showOverview()
    }} />)
    : (
      <SessionsOverviewDoor
        threadId={chat.id}
        overview={sessionOverview}
        agents={workspace.agents}
        onOpen={openChat}
        onRevealProposal={(rowKey) => reveal(chat.id, { rowKey })}
        onSetSettled={setChatSettled}
        onSetArchived={manor.setChatArchived}
        onDeleteChat={manor.deleteChat}
        project={workspace.projects.find((entry) => entry.threadChatId === chat.id)}
        {...(phone ? { size: 44 } : {})}
      />
    )
  // A session its thread started is slim: no badge, its settle beside the Session door,
  // and a `Sessions` crumb back to the overview, or to the thread where it stands alone. In full
  // screen the list beside it already shows the way back, so the crumb goes.
  const roomThreadId = pane === undefined ? roomThreadOf(chat.id) : undefined
  const settled = sitsSettled(workspace, chat)
  // A subagent lying over the chat is not the Session: it has no Settle, no panel doors
  // and no environment panel. They come back as they were when it is closed.
  const chrome = subagentChrome(subagentPath(chat.id))
  const settleControl = roomThreadId === undefined || !chrome.settle ? null : (
    <SettleButton settled={settled} {...(phone ? { size: 44 } : {})} onToggle={() => setChatSettled(chat.id, !settled)} />
  )
  const backToSessions = roomThreadId === undefined || (sidebarDetail && side === 'right') ? undefined
    : roomUp && side === 'right' ? showOverview
    : () => {
      forgetRoom(roomThreadId)
      openChat(roomThreadId)
    }
  const closePane = visibleSplit === null || roomUp ? undefined : () => closeSplitSide(side)
  // A Session beside its thread stands where the sidebar was, so the sidebar's door stands at its far right.
  // Full screen stands beside that door too: it lays the sidebar's list over the thread, the Session
  // staying on the right, and the narrow list has no room for its own exit.
  const roomDoor = roomUp && side === 'right' && pane === undefined && visibleSplit?.leftChatId != null ? (
    <span className="flex flex-none items-center gap-0.5">
      <IconButton icon={sidebarDetail ? ArrowShrink01Icon : ArrowExpand01Icon} label={sidebarDetail ? 'Exit full screen' : 'Full screen'} onClick={() => setSidebarFull(!sidebarDetail)} />
      <ProjectSidebarToggle open waiting={0} onToggle={() => closeSessionsSide(visibleSplit.leftChatId!)} />
    </span>
  ) : null
  const items = visibleSplit === null ? kit.railItems : paneRailFor(kit, chat)
  const paneLayout = visibleSplit === null
    ? kit.activeLayout
    : offeredLayout(layoutFor(chat.id), offeredPanels(items, phone))
  // The Browser place's session column has no panels of its own, and the phone opens
  // its one panel from the header's own button.
  const paneRail = pane !== undefined || phone || !chrome.doors ? undefined : {
    items,
    layout: paneLayout,
    // Against what is on screen, not what is stored: those differ for a chat that
    // cannot browse files, and a click on a visible panel must close that panel.
    onSelect: (id: RailItem['id']) => toggleFor(chat.id, id, paneLayout),
  }
  const agentsDoor = kit.railItems.find((item) => item.id === 'agents')
  const phoneAgents = !phone || !chrome.doors || open === null || open.kind === 'pair' || (open.mode === 'single' && agentsDoor === undefined) || newChatDraft !== null ? undefined : (
    <PhoneAgentsButton className="relative block" running={kit.running.length > 0 || agentsDoor?.busy === true}
      selected={layoutHas(kit.activeLayout, 'agents')} onClick={() => showPanel('agents')} />
  )
  const reply = replyOf(chat.id)
  const ownBrowser = hasOwnBrowserPanel(chat, kit.stage.roomThreadOf(chat.id) !== undefined)
  // A subagent view covers the panel, so Show would open nothing in sight.
  const showBrowser = ownBrowser && !chrome.panelHidden ? kit.showAgentBrowser : undefined
  return (
  <ExternalLinkProvider open={openWebsiteUrl} chatId={chat.id} picksPageContext={ownBrowser}
    {...(showBrowser === undefined ? {} : { showBrowser })}>
  <ConnectCardProvider chatId={chat.id} open={manor.openConnectCard} connected={status === 'live'}>
  <DesignCardProvider
    key={chat.id}
    chatId={chat.id}
    designs={workspace.canvasDesigns[chat.id]}
    overview={workspace.canvasOverview}
    projects={workspace.projects}
    bodies={workspace.canvasBodies}
    connected={status === 'live'}
    getDesign={manor.canvas.getDesign}
    getOverview={manor.canvas.getOverview}
    opens={phone ? null : items.some((item) => item.id === 'canvas') ? { kind: 'panel' } : { kind: 'full', onSave: manor.canvas.save, onRename: manor.canvas.rename, requestEvents: manor.requestEvents }}
  >
  <DiffReviewContext.Provider value={phone ? undefined : reviewerFor(chat.id)}>
  <AnnotateImageContext.Provider value={chat.kind === 'pair' ? undefined : annotateImageFor(chat.id)}>
  <ChatPane
    key={`${side}:${chat.id}`}
    chat={chat}
    workspace={workspace}
    status={status}
    phone={phone}
    focused={paneFocused}
    split={paneSplit || pane !== undefined}
    panel={!paneSplit ? null : (
      <StagePanel kit={kit} chat={chat} layout={paneLayout} availableWidth={splitPaneContentWidth(kit.stageWidth, split.paneRatio, side)} hidden={chrome.panelHidden} />
    )}
    focusMode={focusMode}
    side={side}
    sidebarCollapsed={kit.sidebarCollapsed}
    {...(kit.sidebarHandle === undefined ? {} : { onToggleSidebar: kit.sidebarHandle })}
    {...(closePane === undefined ? {} : { onClose: closePane })}
    onFocus={() => {
      if (visibleSplit !== null && visibleSplit.focus !== side) focusSplitSide(side)
    }}
    {...(paneRail === undefined ? {} : { rail: paneRail })}
    {...(chat.projectId === null || !workspace.projects.some((project) => project.id === chat.projectId && !isFolder(project))
      ? {}
      : { onEditProject: () => openProjectDialog({ mode: 'edit', projectId: chat.projectId! }) })}
    onEditPersona={editAgent}
    onUndoMemoryWrite={manor.undoMemoryWrite}
    {...(revealEvent?.chatId === chat.id ? { revealEvent, onEventRevealed: clearRevealEvent } : {})}
    changingAnswer={answerChange?.chatId === chat.id ? answerChange.noteId : null}
    onChangeAnswer={(noteId) => changeAnswer(chat.id, noteId)}
    onAcceptWork={manor.acceptWorkHandoff}
    onOpenProjectThread={openChat}
    onRejectWork={manor.rejectWorkHandoff}
    onConfirmGoal={manor.confirmWorkGoal}
    onReviseGoal={manor.reviseWorkGoal}
    onRetryCompletion={manor.retryWorkCompletion}
    onApproveMergeFix={manor.approveMergeFix}
    onOpenDiff={openSessionDiff}
    askSessionRepo={manor.askSessionRepo}
    requestEvents={manor.requestEvents}
    findInChat={manor.findInChat}
    onOpenAgentRelay={openChat}
    onOpenReport={(sessionId) => {
      // Focus mode hides a turn's work, where a report written before goal_reached sits.
      leaveFocusMode()
      openChat(sessionId)
      reveal(sessionId, { report: true })
    }}
    onOpenFile={(path) => openFileFor(chat, path)}
    subagentStage={{
      path: subagentPath(chat.id),
      open: (toolCallId) => pushSubagentView(chat.id, toolCallId),
      back: () => popSubagentView(chat.id),
      load: (childId) => manor.openSubagentThread(childId, chat.id),
      stop: (chatId, toolCallId) => manor.stopSubagent(chatId, toolCallId),
    }}
    {...(!offersSideChat(items) ? {} : {
      onAddToSideChat: (next: MessageQuote) => {
        insertQuoteIntoDraft(`side:${chat.id}`, { kind: 'message', ...next })
        showFor(chat.id, 'side')
      },
    })}
    onOpenRoutines={openRoutines}
    onGoBack={goBack}
    sendToChat={sendToChat}
    stopTurn={manor.stopTurn}
    stopBackground={manor.stopBackground}
    answerUserInput={manor.answerUserInput}
    answerSecretRequest={manor.answerSecretRequest}
    changeSessionAnswer={manor.changeSessionAnswer}
    setChatOverride={manor.setChatOverride}
    saveAgent={manor.saveAgent}
    setChatCheckout={manor.setChatCheckout}
    askCheckoutStatus={manor.askCheckoutStatus}
    askProjectCheckout={manor.askProjectCheckout}
    listRepoFiles={manor.listRepoFiles}
    setChatSettled={setChatSettled}
    pageContexts={pageContextsByChat[chat.id] ?? NO_PAGE_CONTEXTS}
    onRemovePageContext={(contextId) => removePageContext(chat.id, contextId)}
    {...(reply === undefined ? {} : { reply, onRemoveReply: () => clearReply(chat.id) })}
    {...(chat.kind === 'dm' || chat.kind === 'group'
      ? { onReply: (next: MessageReply) => setReply(chat.id, next) }
      : {})}
    {...(chat.kind === 'dm' ? { onReact: (eventId: string, emoji: string | null) => manor.setReaction(chat.id, eventId, emoji) } : {})}
    {...(chat.kind === 'pair'
      ? {}
      : { onQuote: (next: MessageQuote) => insertQuoteIntoDraft(chat.id, { kind: 'message', ...next }) })}
    outboundActions={draftActionsFor(chat.id)}
    {...(pane !== undefined ? { trailing: pane.trailing }
      : settleControl !== null ? { trailing: phoneAgents !== undefined && agentsDoor !== undefined && visibleSplit === null ? <>{phoneAgents}{settleControl}</> : settleControl }
      : overviewDoor === null && visibleSplit === null && phoneAgents !== undefined ? { trailing: phoneAgents } : {})}
    {...(overviewDoor !== null ? { endControl: overviewDoor } : roomDoor !== null ? { endControl: roomDoor } : {})}
    {...(backToSessions === undefined ? {} : { parent: { label: 'Sessions', onClick: backToSessions, back: true }, inRoom: true })}
    {...(bornChat !== null && bornChat.chatId === chat.id
      ? { birthPending: bornChat.sent }
      : {})}
  />
  </AnnotateImageContext.Provider>
  </DiffReviewContext.Provider>
  </DesignCardProvider>
  </ConnectCardProvider>
  </ExternalLinkProvider>
  )
}

/** A chat's docked panel region: beside the stage's one chat, or inside its pane of a split. */
function StagePanel({ kit, chat, layout, availableWidth, hidden = false, sidebarRoom }: { kit: StageKit; chat: Chat; layout: PanelLayout; availableWidth: number; hidden?: boolean; sidebarRoom?: SidebarRoom }) {
  const { manor, rightPanel, panels, nav } = kit
  const { pageContextsByChat, addPageContext } = kit.pageContexts
  const { noteRequest, clearNoteRequest, reveal } = kit.reveals
  const { showFor, closeFor, moveFor, toggleFor } = rightPanel
  const { openFileFor, setDiffScope } = panels
  const { openWebsiteUrl } = kit
  const { roomThreadOf, visibleSplit } = kit.stage
  const { openGroupDialog } = kit.dialogs
  return (
  <ExternalLinkProvider open={openWebsiteUrl} chatId={chat.id} picksPageContext={hasOwnBrowserPanel(chat, kit.stage.roomThreadOf(chat.id) !== undefined)}>
  <ConnectCardProvider chatId={chat.id} open={manor.openConnectCard} connected={manor.status === 'live'}>
  <ChatPanelRegion
    key={chat.id}
    chat={chat}
    manor={manor}
    layout={layout}
    availableWidth={availableWidth}
    overlayResizable={visibleSplit !== null}
    // Beside its thread a room's Session has no width to give; in full screen it does.
    floating={roomThreadOf(chat.id) !== undefined && !kit.split.sidebarDetail}
    // Holds the docked editors' window keys, which Settings must not leave live under it.
    // Focus mode hides the region (styles.css) without closing it, so its contents
    // stay mounted; it only gives up the keys and the native browser page meanwhile.
    focused={kit.open?.id === chat.id && !kit.settingsOpen && !kit.focusMode && !hidden}
    ownsBrowserView={kit.browserViewChatId === chat.id && !kit.focusMode && !hidden}
    hidden={hidden}
    sidebarRoom={sidebarRoom}
    phone={kit.phone}
    instant={visibleSplit === null && kit.chatSwitched}
    browserBridge={kit.browserBridge}
    selectedFile={panels.selectedFiles[chat.id] ?? null}
    setSelectedFiles={panels.setSelectedFiles}
    selectedNote={panels.selectedNotes[chat.id] ?? null}
    setSelectedNotes={panels.setSelectedNotes}
    pageContextCount={pageContextsByChat[chat.id]?.length ?? 0}
    onAddPageContext={(context) => addPageContext(chat.id, context)}
    onQuoteNote={(quote) => insertQuoteIntoDraft(chat.id, { kind: 'note', ...quote })}
    {...(!offersSideChat(paneRailFor(kit, chat)) ? {} : {
      onAddNoteToSideChat: (quote: NoteQuote) => {
        insertQuoteIntoDraft(`side:${chat.id}`, { kind: 'note', ...quote })
        showFor(chat.id, 'side')
      },
    })}
    onClose={(id, shown) => closeFor(chat.id, id, shown)}
    onMove={(id, target, drop, shown) => moveFor(chat.id, id, target, drop, shown)}
    onFloat={kit.floatingBrowser.float}
    {...(visibleSplit === null ? { onFloatSimulator: kit.floatingSimulator.float } : {})}
    {...(kit.browserBridge === undefined ? {} : { onSendToBrowser: kit.sendToBrowser, onOpenBrowser: nav.openBrowser })}
    onOpenChat={nav.openChat}
    onRevealMessage={(eventId) => reveal(chat.id, { eventId })}
    onOpenRoutine={nav.openRoutineDetail}
    onOpenRoutines={nav.openRoutines}
    onDialogChange={kit.onDialogChange}
    onEditGroup={() => openGroupDialog({ mode: 'edit', chatId: chat.id })}
    diffScope={panels.diffViews[chat.id] ?? SESSION_SCOPE}
    onDiffScope={(scope) => setDiffScope(chat.id, scope)}
    onToggleDiff={(shown) => toggleFor(chat.id, 'diff', shown, 'agents')}
    onOpenFile={(path) => openFileFor(chat, path)}
    subagentPath={kit.subagentPath(chat.id)}
    onOpenSubagent={(toolCallId) => kit.pushSubagentView(chat.id, toolCallId)}
    {...(noteRequest?.beside === chat.id ? { noteRequest, onNoteRequestHandled: clearNoteRequest } : {})}
  />
  </ConnectCardProvider>
  </ExternalLinkProvider>
  )
}

/** The rail a pane of a split offers for its own chat; the stage's one chat uses `StageKit.railItems`. */
function paneRailFor({ manor, phone, hasVault, browserBridge, stage, subagentPath }: StageKit, chat: Chat) {
  const { workspace, status } = manor
  const project = roomOf(workspace, chat.projectId)
  const paneThread = threadOf(workspace, chat.id)
  const ids = isOpenRoom(chat) ? participantIds(paneThread) : chat.memberIds
  return chatRailItems(chat, {
    phone,
    singleChat: chat.mode === 'single',
    hasProject: project !== undefined,
    canBrowseFiles: project !== undefined && project.repoPaths.length > 0 && status === 'live',
    hasVault,
    hasBrowser: browserBridge !== undefined,
    hasRoster: chatRoster(workspace.agents, chat, ids).length > 0,
    hasRepo: chatHasRepo(workspace, chat),
    projectThread: isProjectThread(workspace, chat.id),
    sidebar: stage.canSplit,
    roomSession: stage.roomThreadOf(chat.id) !== undefined,
    hasSimulator: workspace.houseSettings?.simulator === true,
    ...chatHelperFlags(workspace, paneThread, chat, subagentPath(chat.id)),
  })
}

/** The phone's way to the agents panel, which it has no rail for; dotted while someone works. */
function PhoneAgentsButton({ className, running, selected, onClick }: {
  className: string
  running: boolean
  selected: boolean
  onClick: () => void
}) {
  return (
    <span className={className}>
      <IconButton
        icon={BotIcon}
        iconSize={18}
        size={44}
        label={running ? 'Agents, someone is working' : 'Agents in this chat'}
        selected={selected}
        onClick={onClick}
      />
      {!running ? null : (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1 right-1 size-2 rounded-full bg-busy ring-2 ring-bg"
        />
      )}
    </span>
  )
}
