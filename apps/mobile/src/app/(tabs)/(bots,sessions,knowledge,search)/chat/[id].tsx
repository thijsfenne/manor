import { CardStack } from '@/components/CardStack'
import { GoalCard, WorkThreadDoor, WorkThreadStep } from '@/components/WorkThreadRows'
import { WorkHandoffCard } from '@/components/WorkHandoffCard'
import { projectSessionMentions } from '@manor/client-runtime/session-mentions'
import { Badge } from '@/components/Badge'
import { FoldedBody } from '@/components/FoldedBody'
import { KickoffCard } from '@/components/KickoffCard'
import { FOOTER_GAP, KeyboardFooter, useFooterPadding } from '@/components/KeyboardFooter'
import { WakeNotices } from '@/components/SubagentRow'
import { SubagentDirectory, SubagentLaunchesContext, type SubagentLaunches } from '@/lib/subagentContext'
import { PILL_OVERHANG, WaitingDock, WorkDecisionDock } from '@/components/WorkDecisionDock'
import { openWorkChanges, useDockedWorkChanges, workChangesDockable } from '@/components/WorkResultBody'
import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon'
import CellsIcon from '@hugeicons/core-free-icons/CellsIcon'
import GitBranchIcon from '@hugeicons/core-free-icons/GitBranchIcon'
import LockIcon from '@hugeicons/core-free-icons/LockIcon'
import Undo02Icon from '@hugeicons/core-free-icons/Undo02Icon'
import { HugeiconsIcon } from '@hugeicons/react-native'
import { dmReferenceBots, imageRefSpans, isModelOnlyMessage, originalImageIndexes, isSoloRoom, placeQuotesAfterText, withQuoteExcerpts, withSessionTitles, workThreadOf, ROUTINE_LATE_AFTER_MS, SINGLE_CHAT_VOICE, SUBAGENT_VOICE, userInputAnswerText, type BotConfig, type ChatOverride, type MessageReaction, type EventDocument, type EventImage, type FileAttachment, type ImageAttachment, type InlineQuote, type MessageQuote, type MessageReply, type NoteQuote, type SessionMention, type SkillConfig, type ThreadEvent } from '@manor/contracts'
import type { StagedFile } from '@manor/client-runtime/attachments'
import { dmBubbleTints, projectBubbleTint, type BubbleTint } from '@manor/client-runtime/avatar-bubble'
import { latestPromptCache, liveSessionContext, singleWorkContext } from '@manor/client-runtime/context-meter'
import { normalizeComposerLists } from '@manor/client-runtime/composer-formatting'
import { chatCommandContext } from '@manor/client-runtime/chat-commands'
import { quoteNamesAuthor } from '@manor/client-runtime/message-quotes'
import type { FaceState } from '@manor/client-runtime/face-activity'
import { chatSubagents, chatWaitsOnBackground, dmHeaderStatus, dmStatus, dmWorking, runningSubagents, sameDmStatus, type DmStatus } from '@manor/client-runtime/turn-trace'
import { chatFallbackTargets, composerRecipients, composerShowsRecipients, replyFallbackTargets, roomBots } from '@manor/client-runtime/mentions'
import { chatChangedFiles, resolveMarkdownRepoLink } from '@manor/client-runtime/changed-files'
import { defaultSingleRuntime, effectiveDriver, isAutoPending, readSingleRuntime, runtimeLabel, runtimeParts, singleChatOverride, singleRuntimeVoice } from '@manor/client-runtime/runtime-choices'
import type { ChangeableAnswer, OpenAsk, PendingDocument, QuietWorkspace, RelayExchange, Row, SessionLink, StackFront, ThreadShape, TurnConsultation, TurnRow, WorkHandoffRow } from '@manor/client-runtime/state'
import { activityOf, chatOf, dmMemoryMarks, isHomeRoom, isProjectThread, isThreadRoom, runningWorkThread, withWorkThreads, roomOf, sitsSettled, messageBrief, projectSessionOverview, sessionsDot, openAsk, sessionLiveOf, threadQuestionIn, openSubagentQuestion, subagentSummaryOf, changeableAnswers, personaOf, projectWorkHandoffs, repoListingKey, rowHasQuoteSource, rowsOf, createRowMemory, createValueMemory, feedPlaceOf, foldsCard, onlyConsulted, runtimeStartedBotIds, sessionReadyRow, sessionThreadOf, threadBriefBotId, stackedConsultationMarkers, relayExchanges, relayMarkerAction, projectThreadFeed, threadQuestionAdvice, threadUpdates, threadOf, withSessionTitle, threadSpacing, workDecisionOpen, proposedFromSession, type ScreenSpan } from '@manor/client-runtime/state'
import { actionNotice } from '@manor/client-runtime/notices'
import { Redirect, router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { KeyboardAwareLegendList, useKeyboardScrollToEnd } from '@legendapp/list/keyboard'
import { dateDividers, joinsBubbleAbove, revealTimeOf } from '@manor/client-runtime/date-dividers'
import { providerSwitches, type ProviderSwitch } from '@manor/client-runtime/provider-switches'
import { pageStart } from '@manor/client-runtime/history-window'
import { plainDraftText } from '@manor/client-runtime/plain-preview'
import type { LegendListRef } from '@legendapp/list/react-native'
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { Alert, Platform, Pressable, StyleSheet, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView } from 'react-native'
import { useKeyboardState, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller'
import Animated, { useAnimatedReaction, useAnimatedStyle, useReducedMotion, useSharedValue, type SharedValue } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { ARRIVAL_SPENT_MS, ArrivalRow, FIELD_FLIGHT_MS, SendFlightField, armArrival, claimFlight, disarmArrival, requestFlight, useArrivalMotion, useSlideStyle, type ArrivalMotion, type FieldFlight } from '@/components/ArrivalMotion'
import { AskCard } from '@/components/AskCard'
import { SecretCard } from '@/components/SecretCard'
import { DM_DOTS_ROOM, DmTypingDots, ThreadWorkingLabel, dmWorkingAsk } from '@/components/DmWorkingIndicator'
import { useFaceState } from '@/lib/useFaceState'
import { carryPendingKeys } from '@/lib/listKeys'
import { DOTS_RETURN_MS, nextDots, NO_ARRIVALS, replyArrivals, tailArrivals } from '@/lib/arrival'
import type { TextInput } from '@/components/TextInput'
import { cardAboveThreadEnd, cardsShownInThread, holdsWorkCard, workCardOut } from '@/lib/workDock'
import { Attachments, ImageViewer } from '@/components/Attachments'
import { ConnectGate } from '@/components/ConnectGate'
import { Blobatar } from '@/components/Blobatar'
import { BotOverlay } from '@/components/BotOverlay'
import { ChatHeader, CHAT_HEADER_HEIGHT } from '@/components/ChatHeader'
import { DM_HEADER_HEIGHT } from '@/components/DmIdentity'
import { Composer, type ComposerProps } from '@/components/Composer'
import { DiffSheet } from '@/components/DiffSheet'
import { EdgeScrim } from '@/components/EdgeScrim'
import { EditsPill } from '@/components/EditsPill'
import { FilesSheet } from '@/components/FilesSheet'
import { ProjectSettingsSheet } from '@/components/ProjectSettingsSheet'
import { ProjectSessionsPage } from '@/components/ProjectSessionsPage'
import { ThreadPager, ThreadSwipeArea } from '@/components/ThreadPager'
import { TimeRevealArea, TimeRevealLabel, TimeRevealSlide } from '@/components/TimeReveal'
import { GlassIconButton } from '@/components/GlassIconButton'
import { GlassSurface } from '@/components/GlassSurface'
import { SENT_BUBBLE_PAD, useBubbleCorner } from '@/components/bubbleShape'
import { BubbleTintContext } from '@/components/bubbleTint'
import { Markdown, scrollsSideways, type MarkdownLinks, type RepoLinks } from '@/components/Markdown'
import { BotRuntimeSheet, RuntimeSheet, SingleRuntimeSheet } from '@/components/RuntimeSheet'
import { ReactionBadge } from '@/components/Reactions'
import { noticeStore } from '@/lib/notices'
import { ReplyContextChip } from '@/components/ReplyContextChip'
import { NoteQuoteContextChip, QuoteBlock } from '@/components/QuoteContextChip'
import { LANDING_WASH_MS, LandedMessageContext, LandingWash, type LandedMessage } from '@/components/LandingWash'
import { QuoteRefSheet } from '@/components/QuoteRefSheet'
import { QuoteSelectionSheet, type QuoteSelectionSource } from '@/components/QuoteSelectionSheet'
import type { DraftActions } from '@/components/OutboundDraftBubble'
import { ConsultedBots, dmTurnDrawsNothing, ReplyArrivals, TranscriptCovered, Turn } from '@/components/Turn'
import { TaskCard } from '@/components/TaskCard'
import { SubagentsSheet } from '@/components/SubagentsSheet'
import { RelayedBotMessage } from '@/components/RelayedBotMessage'
import { ROW_VIEWABILITY, RowInView } from '@/components/RowInView'
import { ProjectFileWriteCard } from '@/components/ProjectFileWriteCard'
import { ProviderSwitchLine } from '@/components/ProviderSwitchLine'
import { SessionList } from '@/components/SessionList'
import { takeEventReveal } from '@/lib/threadReveal'
import { footerPin } from '@/lib/footerScrollPin'
import { isLongMessage } from '@/lib/longMessage'
import { readsLatest, type TranscriptScroll } from '@/lib/readsLatest'
import { EMPTY_DRAFT, readDraft, watchDrafts, writeDraft } from '@/lib/drafts'
import { unstoredSends } from '@/lib/unstoredSends'
import { glassRise, glassSink } from '@/lib/glassMotion'
import { useScreenCovered } from '@/lib/useScreenCovered'
import { useLiveThread, useWorkspace, useWorkspaceData, useWorkspaceSelector } from '@/providers/WorkspaceProvider'
import { benchMark } from '@/lib/bench'
import { useBenchScroll } from '@/lib/benchScroll'
import { Text } from '@/components/Text'
import { bubbleText, colors, fonts, radius, spacing, squircle, transcriptMark } from '@/theme'
import { useHostAuto } from '@/useHostAuto'

export default function ChatScreen() {
  const params = useLocalSearchParams<{ id: string }>()
  const chatId = Array.isArray(params.id) ? params.id[0] : params.id
  // Keyed on the chat, so everything the screen holds about one conversation — its
  // draft, its sheets, where it was scrolled — belongs to that conversation and never
  // carries over to another one the router happens to hand this route.
  return <ConnectGate><OnlyItsChat chatId={chatId}><ChatContent chatId={chatId} key={chatId} /></OnlyItsChat></ConnectGate>
}

const EMPTY_CARD_KEYS: ReadonlySet<string> = new Set()

/** A phone limited to one bot never shows another chat, not from a link or a kept route either. */
function OnlyItsChat({ chatId, children }: { chatId: string; children: ReactNode }) {
  const scope = useWorkspaceSelector((workspace) => workspace.deviceScope)
  if (scope !== null && scope.chatId !== chatId) return <Redirect href={{ pathname: '/chat/[id]', params: { id: scope.chatId } }} />
  return children
}

/** How far a finger may drift and still be a tap. */
const TAP_SLOP = 10
/** The round "Jump to latest" button. */
const JUMP_SIZE = 36

/** A row's height before it is measured; a turn with one reply is about this tall. */
const ESTIMATED_ROW = 120

/** The least the footer stands on before its first layout, so the list opens at the right floor. */
const ESTIMATED_FOOTER = 120
/** An empty composer, without the gap and the inset under it. */
const ESTIMATED_COMPOSER = 60
/** How long the list takes to hear a new footer inset from the keyboard view, and how long on a slow cold start. */
const FOOTER_FOLLOW_MS = 80
const FOOTER_FOLLOW_AGAIN_MS = 240
/** After the footer's last follow, so the older rows go in above a thread that stands at its end. */
const WHOLE_THREAD_MS = 400
/** A jump further than this lands at once: the rows between are not measured yet, and an animated scroll across them never arrives. */
const FAR_JUMP_SCREENS = 3
/** A far jump, or one into a chat that only now opens, is repeated this often, until the rows around it are measured and the list has settled. */
const REVEAL_AGAIN_MS = 150
const REVEAL_AGAIN_TIMES = 4
/** The feed's own padding under its last row, `styles.feed`. */
const FEED_END_GAP = spacing.xl
/** The same while a card waits further up, or can still come there: the pill hangs over the feed there, and the last row stays as clear of it. */
const FEED_END_GAP_UNDER_PILL = PILL_OVERHANG + FEED_END_GAP
/** How much of the feed's width a sent bubble may take. */
const SENT_BUBBLE_SHARE = 0.86
/** One identity, so a chat that offers no skills does not re-render the composer. */
const NO_SKILLS: SkillConfig[] = []

/** A message only the model reads, with nothing Manor says under it: its row would draw nothing. */
const isUnseenUserRow = (row: Extract<Row, { kind: 'event' }>): boolean =>
  row.event.type === 'user_message' && row.event.source === undefined && row.confirmTasks === undefined &&
  isModelOnlyMessage(row.event) && (row.hints?.length ?? 0) === 0
  && (row.forwards?.length ?? 0) === 0 && row.event.forwardedFrom === undefined

/** Consultation markers annotate the conversation, so they sit close to what they annotate. */
const isRelayRow = (row: Row | undefined): boolean => row?.kind === 'event' && row.event.type === 'bot_relay'

/** The top margin that pulls a relay marker toward its neighbours; every other pair keeps the feed gap. */
function relayOffset(row: Row, previous: Row | undefined): number | undefined {
  if (isRelayRow(row)) return isRelayRow(previous) ? -spacing.xl : spacing.sm - spacing.xl
  return isRelayRow(previous) ? spacing.md - spacing.xl : undefined
}

/**
 * The top margin of a project thread row against the 24pt feed gap, on the same scale as
 * the Mac: the user's own message, like any row under a reply, sits 16pt lower.
 */
const threadOffset = (row: Row, previous: Row | undefined): number | undefined =>
  threadSpacing(row, previous) === 'beat' ? spacing.lg : undefined

const NO_OPEN_LISTS: ReadonlySet<string> = new Set()
const NO_FRONTS: ReadonlyMap<string, StackFront> = new Map()
const NO_CHANGEABLE: ReadonlyMap<string, ChangeableAnswer> = new Map()
const NO_EXCHANGES: ReadonlyMap<string, RelayExchange | null> = new Map()

type SessionLive = ReturnType<typeof sessionLiveOf>
/** What a DM's transcript tells its header about her work: whether the face works, what it shows, and her status in words. */
interface DmWork {
  on: boolean
  dots: boolean
  asked: FaceState | undefined
  status: DmStatus | undefined
}

/**
 * The rows a chat shows, from its thread. The screen runs this over the quiet thread, for
 * its docks, its question card and where a row sits in the list. The list runs it over the
 * live thread, which carries the streamed text. Both give the same rows under the same keys.
 */
function useTranscriptRows(thread: ThreadShape, workspace: QuietWorkspace, chatId: string | undefined, threadRoom: boolean, sessionLive: SessionLive) {
  const chatKind = chatOf(workspace, chatId ?? null)?.kind
  const baseRows = useMemo(() => rowsOf(thread, chatKind), [thread, chatKind])
  const rows = useMemo(
    () => {
      const handed = projectWorkHandoffs(baseRows, workspace.workHandoffs, workspace.chats, workspace.projects, workspace.bots, workspace.checkoutStatus, sessionLive, chatId)
      return chatId === undefined ? handed : withWorkThreads(handed, {
        workThreads: workspace.workThreads, projects: workspace.projects, chats: workspace.chats, workHandoffs: workspace.workHandoffs, activity: workspace.activity,
        subagents: workspace.subagents, backgroundWork: workspace.backgroundWork, houseSettings: workspace.houseSettings,
      }, chatId)
    },
    [baseRows, workspace.workHandoffs, workspace.workThreads, workspace.chats, workspace.projects, workspace.bots, workspace.checkoutStatus, workspace.activity, workspace.subagents, workspace.backgroundWork, workspace.houseSettings, sessionLive, chatId],
  )
  const exchanges = useMemo(
    () => chatKind === 'dm' ? relayExchanges(rows) : NO_EXCHANGES,
    [chatKind, rows],
  )
  const consultationMarkers = useMemo(
    () => chatKind === 'dm' ? stackedConsultationMarkers(rows, exchanges) : new Map(),
    [chatKind, exchanges, rows],
  )
  // A project thread lists its Sessions and leaves out what needs nothing from the user; the docks and the question card read the full rows.
  const feedRows = useMemo(() => threadRoom ? projectThreadFeed(rows) : rows, [threadRoom, rows])
  // The cards and lists above are built anew on every pass. A row that says what it said
  // keeps the object it was, so the list redraws only the rows an event changed.
  const [rowMemory] = useState(() => createRowMemory<Row>())
  // A DM turn that draws nothing gets no row: an empty one still takes a slot and its gap,
  // and inserting it as a turn starts pushes the typing dots down, then back. Words
  // to the model alone, such as a reaction's notice, draw nothing either, nor does the wake
  // before an answer after background work.
  const visibleRows = useMemo(
    () => rowMemory.reuse(feedRows.filter((row) => row.kind === 'event'
      ? consultationMarkers.get(row.event.id)?.length !== 0 && exchanges.get(row.event.id) !== null && !isUnseenUserRow(row)
        && !(chatKind === 'dm' && row.event.type === 'user_message' && row.event.source === 'background_wake')
      : !(chatKind === 'dm' && row.kind === 'turn' && (onlyConsulted(row) || dmTurnDrawsNothing(row))))),
    [chatKind, consultationMarkers, exchanges, feedRows, rowMemory],
  )
  return { baseRows, rows, consultationMarkers, exchanges, visibleRows }
}

/** The cards of a row that still wait for a decision. */
const openCardsOf = (row: Row) =>
  (row.kind === 'card_stack' ? row.cards : row.kind === 'work_handoff' ? [row] : []).filter(workDecisionOpen)

function ChatContent({ chatId }: { chatId: string | undefined }) {
  const hostAuto = useHostAuto()
  const { workspace, status, askProjectCheckout, askCheckoutStatus, openChat, leaveChat, prepareSubagentRetain, sendMessage, setReaction, stopTurn, stopBackground, stopSubagent, answerUserInput, answerSecretRequest, changeSessionAnswer, submitOutboundDraft, discardOutboundDraft, snoozeOutboundDraft, ignoreOutboundDraft, restoreOutboundDraft, readOutboundThread, setChatOverride, setChatSettled, rejectWorkHandoff, actOnWorkThread, listRepoFiles, readRepoFile } = useWorkspace()
  const replyTo = useSyncExternalStore(watchDrafts, () => readDraft(chatId).replyTo)
  const quote = useSyncExternalStore(watchDrafts, () => readDraft(chatId).quote)
  const [quoteSelection, setQuoteSelection] = useState<QuoteSelectionSource | null>(null)
  const [sheet, setSheet] = useState<'bots' | 'subagents' | 'files' | 'settings' | 'model' | null>(null)
  // Files opens from the settings sheet; iOS presents it only once settings is gone.
  const filesAfterSettings = useRef(false)
  const insets = useSafeAreaInsets()
  const estimatedFooter = Math.max(ESTIMATED_FOOTER, Math.round(insets.bottom + FOOTER_GAP + ESTIMATED_COMPOSER))
  const [footerHeight, setFooterHeight] = useState(estimatedFooter)
  const footerMeasuredRef = useRef(false)
  // What of the footer the thread ends above: all of it but the pill of waiting cards.
  const threadFloorRef = useRef(estimatedFooter)
  // Whether the reader moved the thread off its end, by hand or with a jump. The Jump button cannot say:
  // a footer that grows moves the end away before the list has followed it.
  const draggedAwayRef = useRef(false)
  const followTimersRef = useRef<ReturnType<typeof setTimeout>[]>([])
  useEffect(() => () => followTimersRef.current.forEach(clearTimeout), [])
  const [jumpForChat, setJumpForChat] = useState<string | null>(null)
  const [allEditsOpen, setAllEditsOpen] = useState(false)
  const [firstKey, setFirstKey] = useState<string>()
  const [whole, setWhole] = useState(false)
  const [fileTarget, setFileTarget] = useState<string | null>(null)
  const showJump = jumpForChat === chatId
  const listRef = useRef<LegendListRef>(null)
  const footerRef = useRef<View>(null)
  // A DM's arrival motion: the chat rises as a message lands, and a sent one leaves the field.
  const arrivalMotion = useArrivalMotion()
  const still = useReducedMotion()
  const screenRef = useRef<View>(null)
  const fieldRef = useRef<TextInput>(null)
  const [fieldFlight, setFieldFlight] = useState<FieldFlight | null>(null)
  const covered = useScreenCovered()
  // The overview as the page right of the thread: a swipe to the left or the Sessions button.
  // While it shows, the thread is out of sight as under a pushed screen.
  const [overviewOpen, setOverviewOpen] = useState(false)
  // A DM's bot overview, slid up over the chat from the header's face (`BotOverlay`);
  // the header's face and name follow the same progress.
  const [botOpen, setBotOpen] = useState(false)
  const botProgress = useSharedValue(0)
  const transcriptCovered = covered || overviewOpen || botOpen
  // The footer is an overlay that sticks to the keyboard, and its measured height is
  // the list's bottom inset, so the newest message always rests just above the
  // composer: with the keyboard down, up, or mid-flight. The keyboard controller
  // drives both natively along the keyboard's own curve, nothing scrolls from JS.
  const keyboardUp = useKeyboardState((state) => state.isVisible)
  // Read when the keys start to rise, so a card in the composer's place knows its room before they land.
  const keyboardHeight = useKeyboardState((state) => state.height)
  const windowHeight = useWindowDimensions().height
  // The keyboard view adds this to the keyboard's height and reports the sum to the list
  // as its bottom inset. It must be the only one reporting: the footer's height alone, as
  // the list's own composer hook reports it, is a keyboard short while the keys are up,
  // and the list then pins its end that far too high on every footer change.
  const contentInsetEndAdjustment = useSharedValue(estimatedFooter)
  const { freeze, scrollMessageToEnd } = useKeyboardScrollToEnd({ listRef })
  // The tab bar under the composer, which the keyboard covers; the footer sinks by
  // that much when the keys are up, and the list is told the same distance.
  const keyboardSink = insets.bottom

  // On focus, not only on mount: back from a chat pushed over this one makes this the
  // open chat again, so a run finishing in the chat he left is not settled as read.
  // Losing focus gives the selection up, unless the screen above already took it: from
  // the inbox no chat is open, so this one can show unread and a reconnect leaves it be.
  // The project's overview over the thread, and a DM's bot overview over the chat, give
  // the selection up the same way.
  useFocusEffect(useCallback(() => {
    if (chatId === undefined || overviewOpen || botOpen) return
    benchMark('open', { chatId })
    openChat(chatId)
    return () => leaveChat(chatId)
  }, [chatId, overviewOpen, botOpen, leaveChat, openChat]))

  // The reply and the quote are set from the transcript, so they live here. What is
  // typed and staged lives in `ChatComposer`, and all of it shares one stored draft.
  const chooseReply = useCallback((reply: MessageReply) => {
    writeDraft(chatId, { ...readDraft(chatId), replyTo: reply })
  }, [chatId])
  const react = useCallback((eventId: string, emoji: string | null) => {
    if (chatId === undefined) return
    setReaction(chatId, eventId, emoji).catch((error: unknown) =>
      noticeStore.push(actionNotice('error', error instanceof Error ? error.message : 'Could not react')))
  }, [chatId, setReaction])
  const removeReply = useCallback(() => {
    const current = readDraft(chatId)
    writeDraft(chatId, { text: current.text, images: current.images, files: current.files, ...(current.quote === undefined ? {} : { quote: current.quote }) })
  }, [chatId])
  const chooseQuote = useCallback((next: MessageQuote) => {
    writeDraft(chatId, { ...readDraft(chatId), quote: next })
  }, [chatId])
  const removeQuote = useCallback(() => {
    const current = readDraft(chatId)
    writeDraft(chatId, { text: current.text, images: current.images, files: current.files, ...(current.replyTo === undefined ? {} : { replyTo: current.replyTo }) })
  }, [chatId])
  // Bound to this chat once, so a transcript row that only re-renders on its own turn
  // is not re-rendered by a new closure on every keystroke in the composer. The
  // object changes only when a thread reply lands, which is rare and on request.
  const outboundThreads = workspace.outboundThreads
  const draftActions = useMemo<DraftActions>(
    () => ({
      onSubmit: (draftId, body, subject, slackRichText, cc) => chatId !== undefined && submitOutboundDraft(chatId, draftId, body, subject, slackRichText, cc),
      onDiscard: (draftId) => chatId !== undefined && discardOutboundDraft(chatId, draftId),
      onSnooze: (draftId, until) => chatId !== undefined && snoozeOutboundDraft(chatId, draftId, until),
      onIgnore: (draftId) => chatId !== undefined && ignoreOutboundDraft(chatId, draftId),
      onRestore: (draftId) => chatId !== undefined && restoreOutboundDraft(chatId, draftId),
      onReadThread: (draftId) => chatId !== undefined && readOutboundThread(chatId, draftId),
      threads: outboundThreads,
    }),
    [chatId, discardOutboundDraft, ignoreOutboundDraft, outboundThreads, readOutboundThread, restoreOutboundDraft, snoozeOutboundDraft, submitOutboundDraft],
  )
  const rejectWork = rejectWorkHandoff

  const chat = chatOf(workspace, chatId ?? null)
  // The quiet thread: it holds still while a reply streams, and so does this screen. Only
  // `LiveTranscript` below reads the streamed text.
  const thread = threadOf(workspace, chatId ?? '')
  // What runs in each Session, so its card says what its overview row says.
  // The selectors below get the slices they read, not `workspace`: a memo that hands the
  // whole object over reads more than its dependencies name, and the React Compiler then
  // skips this component altogether (`apps/web/test/phoneCompiledComponents.test.ts`).
  const sessionLive = useMemo(
    () => sessionLiveOf({ activity: workspace.activity, subagents: workspace.subagents, backgroundWork: workspace.backgroundWork }),
    [workspace.activity, workspace.subagents, workspace.backgroundWork],
  )
  // A project thread (2026-10-10) lists its open sessions and holds their
  // questions; a session it started asks and confirms there.
  const projectThread = chatId !== undefined && isProjectThread(workspace, chatId)
  // A work thread in the project is the same kind of room for the Sessions it started.
  const threadRoom = chatId !== undefined && isThreadRoom(workspace, chatId)
  const workThread = projectThread || chatId === undefined ? undefined : workThreadOf(workspace.workThreads, chatId)
  // Without streamed text: the docks, the question card and Stop read structure only.
  const { baseRows, rows, visibleRows } = useTranscriptRows(thread, workspace, chatId, threadRoom, sessionLive)
  // Recheck pending Work when its folders change or this client reconnects.
  const pendingWorkCheckouts = useMemo(() => {
    let pending: { projectId: string; repoPaths: string[] }[] | null = null
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]
      if (row === undefined || row.kind !== 'work_handoff' || row.acceptedAt !== null || row.status !== 'Working') continue
      const project = workspace.projects.find((candidate) => candidate.id === row.projectId)
      if (pending === null) pending = []
      pending.push({ projectId: row.projectId, repoPaths: project?.repoPaths ?? [] })
    }
    return pending === null ? '' : JSON.stringify(pending)
  }, [rows, workspace.projects])
  useEffect(() => {
    if (status !== 'live' || pendingWorkCheckouts === '') return
    const targets: { projectId: string }[] = JSON.parse(pendingWorkCheckouts)
    for (const projectId of new Set(targets.map((target) => target.projectId))) askProjectCheckout(projectId)
  }, [pendingWorkCheckouts, status, askProjectCheckout])

  const isPair = chat?.kind === 'pair'
  const footerPadding = useFooterPadding(keyboardUp && !isPair, keyboardSink)
  // A Session persona's old DM stays readable; it no longer takes messages.
  const sessionDmBot = chat?.kind === 'dm'
    ? workspace.bots.find((bot) => bot.id === chat.memberIds[0] && bot.placement === 'session')
    : undefined
  const singleChat = chat?.mode === 'single'
  const project = roomOf(workspace, chat?.projectId)
  // Changes only with a new server reading, never with the text streaming beside it.
  const liveContext = liveSessionContext(thread.liveTurns)
  // Single Work's meter only: the project thread rolls over like a DM and, like a DM, has no ring.
  const contextMeter = useMemo(
    () =>
      singleChat && !threadRoom
        ? singleWorkContext(thread.events, thread.overrides[SINGLE_CHAT_VOICE.id] ?? {}, workspace.bots, liveContext)
        : undefined,
    [singleChat, threadRoom, thread.events, thread.overrides, workspace.bots, liveContext],
  )
  // The ring card's cache line, for the runtime the picker holds.
  const promptCache = useMemo(() => {
    if (!singleChat || threadRoom) return undefined
    const fallback = defaultSingleRuntime(workspace.bots)
    const override = singleChatOverride(chat?.kind ?? 'project', thread.overrides[SINGLE_CHAT_VOICE.id] ?? {}, fallback)
    return latestPromptCache(thread.events, readSingleRuntime(override, fallback))
  }, [singleChat, threadRoom, chat?.kind, thread.events, thread.overrides, workspace.bots])
  // A Session has no card of its own result, so its Ready row comes from the handoff.
  const sessionReady = useMemo(
    () => chat == null ? undefined : sessionReadyRow(chat, workspace.workHandoffs, workspace.chats, workspace.projects, workspace.bots, workspace.checkoutStatus, sessionLive),
    [chat, workspace.workHandoffs, workspace.chats, workspace.projects, workspace.bots, workspace.checkoutStatus, sessionLive],
  )
  // The thread opens on the newest rows that fill the screen. The rest goes in above them in
  // one step once the list has settled at its end: rows added under a moving finger stalled
  // the scroll, and the list only draws what is near the screen anyway.
  const historyOffset = whole ? 0 : pageStart(visibleRows, firstKey)
  const pageRows = useMemo(() => visibleRows.slice(historyOffset), [visibleRows, historyOffset])
  // The Session lists that show their finished rows too and the card stacks that show every card, by row key.
  const [openLists, setOpenLists] = useState(NO_OPEN_LISTS)
  const openList = useCallback((key: string, open = true) => setOpenLists((current) => new Set(open ? [...current, key] : [...current].filter((held) => held !== key))), [])
  // The card in front of each closed stack he browsed, by the stack's row key.
  const [fronts, setFronts] = useState(NO_FRONTS)
  const bringToFront = useCallback((key: string, front: StackFront) => setFronts((current) => new Map(current).set(key, front)), [])
  // Pin the page to the row it starts on, so rows that arrive at the end do not move it.
  const pageFirstKey = visibleRows[historyOffset]?.key
  if (pageFirstKey !== firstKey) setFirstKey(pageFirstKey)
  const showWhole = useCallback(() => setWhole(true), [])
  // Not while the thread itself still fills in, nor over a reader who already left the end:
  // they get the rest a screen before the first row (`trackScroll`).
  const holdsBack = historyOffset > 0 && thread.older !== true
  useEffect(() => {
    if (!holdsBack) return undefined
    const timer = setTimeout(() => {
      if (!draggedAwayRef.current) showWhole()
    }, WHOLE_THREAD_MS)
    return () => clearTimeout(timer)
  }, [holdsBack, showWhole])
  const ask = useMemo(() => openAsk(rows), [rows])
  const startedBy = useMemo(
    () => chatId === undefined ? undefined : sessionThreadOf({ projects: workspace.projects, workHandoffs: workspace.workHandoffs, workThreads: workspace.workThreads, chats: workspace.chats }, chatId),
    [workspace.projects, workspace.workHandoffs, workspace.workThreads, workspace.chats, chatId],
  )
  // The way from a work thread to the project it belongs to.
  const openProjectThread = () => {
    if (project?.threadChatId === undefined) return
    openChat(project.threadChatId)
    router.push({ pathname: '/chat/[id]', params: { id: project.threadChatId } })
  }
  // A session its thread started stands in its room, so its header names no project (2026-10-11).
  const openStartedBy = useMemo(() => {
    if (startedBy === undefined) return undefined
    const threadChatId = startedBy.threadChatId
    return () => {
      openChat(threadChatId)
      router.push({ pathname: '/chat/[id]', params: { id: threadChatId } })
    }
  }, [startedBy, openChat])
  const sessionOverview = useMemo(
    () => threadRoom && chatId !== undefined
      ? projectSessionOverview({
          projects: workspace.projects, chats: workspace.chats, workHandoffs: workspace.workHandoffs, workThreads: workspace.workThreads, activity: workspace.activity,
          subagents: workspace.subagents, backgroundWork: workspace.backgroundWork, houseSettings: workspace.houseSettings,
        }, chatId)
      : null,
    [threadRoom, workspace.projects, workspace.chats, workspace.workHandoffs, workspace.workThreads, workspace.activity, workspace.subagents, workspace.backgroundWork, workspace.houseSettings, chatId],
  )
  // The thread's `@` also names its own Sessions, open ones first.
  const sessionMentions = useMemo(
    () => threadRoom && chatId !== undefined
      ? projectSessionMentions({
          projects: workspace.projects, chats: workspace.chats, workHandoffs: workspace.workHandoffs, workThreads: workspace.workThreads, activity: workspace.activity,
          subagents: workspace.subagents, backgroundWork: workspace.backgroundWork, houseSettings: workspace.houseSettings,
        }, chatId)
      : undefined,
    [threadRoom, workspace.projects, workspace.chats, workspace.workHandoffs, workspace.workThreads, workspace.activity, workspace.subagents, workspace.backgroundWork, workspace.houseSettings, chatId],
  )
  // The Sessions button's one dot: the user is needed, a Session finished unseen, or one runs.
  const sessionsMark = useMemo(() => sessionOverview === null ? null : sessionsDot(sessionOverview), [sessionOverview])
  // A thread that stops being a project thread (its project deleted elsewhere) has no overview to show.
  if (overviewOpen && sessionOverview === null) setOverviewOpen(false)
  const threadQuestion = useMemo(
    () => threadRoom ? threadQuestionIn(thread.events, { activity: workspace.activity }) : null,
    [threadRoom, thread.events, workspace.activity],
  )
  // The card the thread draws for its session's question: the session's title heads every
  // question, so the card says who is asking.
  const threadAsk = useMemo<OpenAsk | null>(
    () => threadQuestion === null ? null : {
      requestId: threadQuestion.requestId,
      botId: threadQuestion.botId,
      more: threadQuestion.more,
      questions: threadQuestion.questions.map((question) => ({ ...question, header: `${threadQuestion.title} asks` })),
    },
    [threadQuestion],
  )
  // A subagent's question waits here, at the top of its line: its own screen takes no answers.
  const subagentQuestion = useMemo(
    () => chatId === undefined ? null : openSubagentQuestion({ subagents: workspace.subagents }, chatId),
    [workspace.subagents, chatId],
  )
  const subagentAsk = useMemo<OpenAsk | null>(
    () => subagentQuestion === null ? null : {
      requestId: subagentQuestion.requestId,
      botId: SUBAGENT_VOICE.id,
      more: subagentQuestion.more,
      questions: subagentQuestion.questions.map((question) => ({ ...question, header: `${subagentQuestion.title} asks` })),
    },
    [subagentQuestion],
  )
  const subagents = useMemo(() => chatSubagents(baseRows), [baseRows])
  const subagentSummary = useCallback(
    (childId: string) => subagentSummaryOf({ subagents: workspace.subagents, threads: workspace.threads }, childId),
    [workspace.subagents, workspace.threads],
  )
  const subagentsRunning = useMemo(() => runningSubagents(subagents, subagentSummary).length, [subagents, subagentSummary])
  const subagentHandoffCancelRef = useRef<(() => void) | null>(null)
  useEffect(() => () => {
    subagentHandoffCancelRef.current?.()
    subagentHandoffCancelRef.current = null
  }, [])
  const openSubagent = useCallback((callId: string) => {
    if (chatId === undefined) return
    // Keep the parent transcript pinned across the blur -> focus transition so a finished
    // chat over the 4 MB mobile cap is not evicted before the subagent screen retains it.
    subagentHandoffCancelRef.current = prepareSubagentRetain([chatId])
    router.push({ pathname: '/subagent/[callId]', params: { callId, chatId, rootId: chatId } })
  }, [chatId, prepareSubagentRetain])
  // The rows deep in the list read these from context, so a settled turn learns its
  // helper ended and a wake's notice finds its helper without every row re-rendering.
  const listedSubagents = workspace.subagents
  const directory = useMemo(() => (childId: string) => listedSubagents.find((child) => child.id === childId), [listedSubagents])
  const launches = useMemo<SubagentLaunches>(() => ({
    byCallId: new Map(subagents.flatMap((subagent) => subagent.step.toolCallId === undefined ? [] : [[subagent.step.toolCallId, subagent] as const])),
    open: openSubagent,
  }), [subagents, openSubagent])
  const threadAdvice = useMemo(() => {
    const text = threadQuestion === null ? undefined : threadQuestionAdvice(rows).get(threadQuestion.requestId)
    return text === undefined ? undefined : { by: project?.name ?? 'The project', text }
  }, [threadQuestion, rows, project?.name])
  // An answer the thread gave from a preference, which the user may replace from Updates beside the thread.
  const changeable = useMemo(
    () => threadRoom ? changeableAnswers(thread.events) : NO_CHANGEABLE,
    [threadRoom, thread.events],
  )
  const [changing, setChanging] = useState<string | null>(null)
  const changingAnswer = changing === null ? undefined : changeable.get(changing)
  const updates = useMemo(() => threadRoom ? threadUpdates(rows) : [], [threadRoom, rows])
  const changeAsk = useMemo<OpenAsk | null>(
    () => changing === null || changingAnswer === undefined ? null : {
      requestId: `change:${changing}`,
      botId: changingAnswer.botId,
      more: 0,
      questions: changingAnswer.questions.map((question) => {
        const given = changingAnswer.answers[question.id]
        return { ...question, header: `${changingAnswer.title}, Manor chose ${given === undefined ? 'nothing' : userInputAnswerText(given)}` }
      }),
    },
    [changing, changingAnswer],
  )
  const activeTurn = thread.liveTurns.find((turn) => turn.state === 'running') ?? null
  // Children outlive the turn that started them, so the chat can wait with no turn running.
  // A turn that waits for a usage limit to reset lists itself as the chat's work.
  const pausedWork = chatId !== undefined && (workspace.backgroundWork[chatId]?.length ?? 0) > 0
  const waiting = useMemo(() => activeTurn === null && (chatWaitsOnBackground(rows) || pausedWork), [activeTurn, rows, pausedWork])
  // Its Sessions run on while the work thread itself is quiet, so its Stop stays within reach.
  const runningThread = useMemo(
    () => chatId === undefined ? undefined : runningWorkThread({
      workThreads: workspace.workThreads, workHandoffs: workspace.workHandoffs, chats: workspace.chats, activity: workspace.activity, subagents: workspace.subagents, backgroundWork: workspace.backgroundWork,
    }, chatId),
    [workspace.workThreads, workspace.workHandoffs, workspace.chats, workspace.activity, workspace.subagents, workspace.backgroundWork, chatId],
  )
  const startedBotIds = useMemo(() => runtimeStartedBotIds({ events: thread.events, liveTurns: thread.liveTurns }), [thread.events, thread.liveTurns])
  const askTurn = ask === null
    ? null
    : rows.find(
        (row): row is TurnRow =>
          row.kind === 'turn' &&
          row.live?.state === 'running' &&
          row.asks.some((candidate) => candidate.requestId === ask.requestId),
      ) ?? null
  const projectId = chat?.projectId ?? undefined
  const listing = projectId === undefined ? undefined : workspace.repoFiles[repoListingKey(projectId, chatId)]
  const preview = projectId === undefined ? undefined : workspace.repoFilePreviews[repoListingKey(projectId, chatId)]
  const repoFiles = listing?.files
  const replyLinks = useMemo<MarkdownLinks | undefined>(() => {
    if (repoFiles === undefined) return undefined
    return {
      repo: {
        resolve: (href) => resolveMarkdownRepoLink(href, repoFiles) ?? null,
        open: (path) => {
          setFileTarget(path)
          setSheet('files')
        },
      },
    }
  }, [repoFiles])
  // A project chat is open to the household; a dm or group is its members and nobody
  // else, because nobody else can answer there.
  // Placement decides the seats: a Session seats Session personas, a group chat ones.
  const roster = singleChat ? [] : chat?.kind === 'dm' || chat?.kind === 'pair'
    ? workspace.bots.filter((bot) => chat.memberIds.includes(bot.id))
    : roomBots(workspace.bots, chat)
        .filter((bot) => chat?.kind !== 'group' || chat.memberIds.includes(bot.id))
  // A DM fills his bubbles with her face's colour and a project thread with the
  // project's icon colour; every other room, its Sessions included, keeps the plain cloud.
  // The React Compiler keeps this stable for the memoised transcript rows.
  const tintPersona = chat?.kind === 'dm' ? roster[0] : undefined
  const tintProject = threadRoom ? project : undefined
  // A phone limited to this DM is itself the second person, whatever its chat list says.
  const dmTints = tintPersona === undefined ? undefined : dmBubbleTints(tintPersona, chat?.shared === true || workspace.deviceScope !== null)
  const otherBubbleTint = dmTints?.other
  const userBubbleTint = tintPersona !== undefined
    ? dmTints?.own
    : tintProject === undefined ? undefined : projectBubbleTint(tintProject)
  const sessionLeadId = workspace.workHandoffs.find((handoff) => handoff.workChatId === chatId)?.leadBotId
  // Nothing in a DM's message routes: the server does not parse mentions there at
  // all, so `@Smith` inside Sage's DM is a reference Sage reads, not a summons. The
  // picker offers the other chat personas, and the composer parses against nobody
  // (`roster` below), so the `$` menu keeps reading skills off the DM's own bot.
  const mentionable = chat?.kind === 'dm' && sessionDmBot === undefined && roster[0] !== undefined
    ? dmReferenceBots(workspace.bots, roster[0].id)
    : chat !== null && isSoloRoom(chat) ? [] : roster
  /**
   * Who an un-mentioned draft falls back to, which is both what the recipient label
   * restates and who the `$` menu reads skills off. A DM has one addressee and no
   * mentions at all, so it is named here rather than derived from the thread.
   */
  const fallbackTargets = chat === null
    ? undefined
    : isSoloRoom(chat)
      ? roster.slice(0, 1)
      : chatFallbackTargets(chat, thread.events, workspace.bots, sessionLeadId)
  const effectiveFallbackTargets = replyFallbackTargets(
    replyTo,
    workspace.bots,
    fallbackTargets,
    chat?.kind === 'group' ? chat.memberIds : undefined,
  )
  // Who an unmarked draft reaches, as the Mac says next to its plus. Only a thread
  // that has begun earns the label; a running or queued turn makes it unknowable.
  // Read per draft by the composer, which holds the text.
  const recipientsOf = ((): ((draft: string) => BotConfig[] | 'unknown') | undefined => {
    if (chat === null || singleChat || !composerShowsRecipients(chat.kind, thread.events, thread.pending.length)) return undefined
    const members = chat.kind === 'group' ? chat.memberIds : undefined
    const busy = activeTurn !== null || thread.pending.length > 0
    // Parsed against the whole roster, then filtered to the room, as the server does:
    // an outsider's name in a group, or a chat persona's in a Session, is a mention
    // that reaches nobody, not no mention.
    return (draft) => composerRecipients(draft, workspace.bots, { fallback: effectiveFallbackTargets, memberIds: members, seats: roomBots(workspace.bots, chat), busy, replying: replyTo !== undefined })
  })()

  /**
   * Everything this chat has written, across every turn in it. A turn's own card
   * scrolls away with the turn; this is the running total the pill above the
   * composer states, and what its sheet opens to.
   */
  const chatChanges = useMemo(
    () =>
      chatChangedFiles(rows.filter((row): row is TurnRow => row.kind === 'turn'), listing?.files),
    [listing?.files, rows],
  )
  // A project thread does no code work of its own, so it states no changed files.
  const showAggregateChanges = chat?.kind !== 'dm' && !threadRoom && chatChanges.length > 0

  const jumpToLatest = () => {
    draggedAwayRef.current = false
    followTimersRef.current.forEach(clearTimeout)
    setJumpForChat(null)
    void listRef.current?.scrollToEnd({ animated: true })
  }
  // A send from near the end is followed by the list's own pin to the end. Any scroll of
  // ours would race it: until that scroll settles, the list drops its pin for the new row,
  // the reply and the typing dots. From further up the send jumps once its row is in.
  const followSend = useRef(false)
  useEffect(() => {
    if (!followSend.current) return undefined
    const frame = requestAnimationFrame(() => {
      followSend.current = false
      void listRef.current?.scrollToEnd({ animated: false })
    })
    return () => cancelAnimationFrame(frame)
  }, [pageRows])

  /** The row that draws what a jump is after; in a project thread also for a row its feed leaves out. */
  const holderOf = useCallback(
    (holds: (row: Row) => boolean) => threadRoom ? visibleRows[feedPlaceOf(visibleRows, rows, holds)] : visibleRows.find(holds),
    [threadRoom, rows, visibleRows],
  )
  // Scrolls to the row that draws a target. A Session its list folds away opens the list
  // first; the scroll then waits for it to draw. A card comes to the front of its closed
  // stack, because an open one can be taller than the screen.
  const scrollToHolder = useCallback((holder: Row, cardKey: string | undefined, animated = true) => {
    const place = holder.kind === 'card_stack' ? holder.cards.findIndex(({ key }) => key === cardKey) : -1
    const unfold = holder.kind === 'session_list' && cardKey !== undefined && foldsCard(holder, cardKey)
    const redraws = unfold || place !== -1
    if (redraws) openList(holder.key, unfold)
    if (place !== -1) bringToFront(holder.key, { key: cardKey!, place })
    // Off the end like a drag, or the footer of a chat that just opened takes it back there.
    draggedAwayRef.current = true
    followTimersRef.current.forEach(clearTimeout)
    // By key on every try: the older rows can go in between two of them and move every index.
    const scroll = (again: number) => {
      const list = listRef.current
      if (list === null) return
      const { data, positionAtIndex, scroll: from, scrollLength } = list.getState()
      const index = (data as readonly Row[]).findIndex((row) => row.key === holder.key)
      const near = index >= 0 && Math.abs(positionAtIndex(index) - from) < FAR_JUMP_SCREENS * scrollLength
      if (index >= 0) void list.scrollToIndex({ animated: animated && near && again === REVEAL_AGAIN_TIMES, index, viewPosition: 0.5 })
      // A near row is animated to once, and a caller that asked for no animation repeats the jump itself.
      const done = index >= 0 && (!animated || (near && again === REVEAL_AGAIN_TIMES))
      if (done || again === 0) return
      followTimersRef.current = [setTimeout(() => scroll(again - 1), REVEAL_AGAIN_MS)]
    }
    const start = () => scroll(REVEAL_AGAIN_TIMES)
    const held = pageRows.some((row) => row.key === holder.key)
    if (held && !redraws) {
      start()
      return
    }
    if (!held) showWhole()
    requestAnimationFrame(() => redraws ? requestAnimationFrame(start) : start())
  }, [bringToFront, openList, pageRows, showWhole])

  // The message a jump landed on, washed for a moment so the eye finds it.
  const [landed, setLanded] = useState<{ eventId: string; id: number } | null>(null)
  const landings = useRef(0)
  useEffect(() => {
    if (landed === null) return undefined
    const timer = setTimeout(() => setLanded(null), LANDING_WASH_MS)
    return () => clearTimeout(timer)
  }, [landed])

  const openQuoteSource = useCallback((eventId: string, animated = true) => {
    const holder = holderOf((row) => rowHasQuoteSource(row, eventId))
    if (holder === undefined) return
    scrollToHolder(holder, undefined, animated)
    landings.current += 1
    setLanded({ eventId, id: landings.current })
  }, [holderOf, scrollToHolder])

  // The same call for the memoized rows: `visibleRows` is new on every event in the thread.
  const openQuoteSourceRef = useRef(openQuoteSource)
  useEffect(() => {
    openQuoteSourceRef.current = openQuoteSource
  }, [openQuoteSource])
  const openQuoteSourceStable = useCallback((eventId: string) => openQuoteSourceRef.current(eventId), [])

  const revealRow = useCallback((rowKey: string) => {
    const holder = holderOf((row) => row.key === rowKey)
    if (holder !== undefined) scrollToHolder(holder, rowKey)
  }, [holderOf, scrollToHolder])
  // The same call for the memoized rows, which must not re-render on every new message.
  const revealRowRef = useRef(revealRow)
  useEffect(() => {
    revealRowRef.current = revealRow
  }, [revealRow])
  const revealRowStable = useCallback((rowKey: string) => revealRowRef.current(rowKey), [])

  // Show in chat from a DM's Files, or a message picked in Search, lands on the row
  // holding that event at once, like following a link. A chat that just opened waits
  // until its thread holds the event; leaving the chat first drops the jump.
  const eventReveal = useRef<string | null>(null)
  const revealHeldEvent = useCallback(() => {
    const eventId = eventReveal.current
    if (eventId === null) return
    const holder = holderOf((row) => rowHasQuoteSource(row, eventId))
    if (holder === undefined) return
    eventReveal.current = null
    // A list that only now opens still takes itself back to its end once its footer is in.
    // A reply puts itself right as it measures (`onLanded`); any other row is held that long.
    const land = (again: number) => {
      openQuoteSourceRef.current(eventId, false)
      if (again > 0) followTimersRef.current = [setTimeout(() => land(again - 1), REVEAL_AGAIN_MS)]
    }
    requestAnimationFrame(() => land(holder.kind === 'turn' && rowHasQuoteSource(holder, eventId) ? 0 : REVEAL_AGAIN_TIMES))
  }, [holderOf])
  const revealHeldEventRef = useRef(revealHeldEvent)
  useEffect(() => {
    revealHeldEventRef.current = revealHeldEvent
    revealHeldEvent()
  }, [revealHeldEvent])
  useFocusEffect(useCallback(() => {
    if (chatId === undefined) return
    const eventId = takeEventReveal(chatId)
    if (eventId !== null) {
      eventReveal.current = eventId
      revealHeldEventRef.current()
    }
    return () => {
      eventReveal.current = null
    }
  }, [chatId]))

  // The list of waiting Session cards above the composer, by the chat it was opened in: any
  // other chat starts with the pill closed. A tap in the thread closes it, a scroll does not:
  // a scroll takes the touch over, and then no touch end arrives.
  const [decisionsOpenIn, setDecisionsOpenIn] = useState<string>()
  const decisionsOpen = chatId !== undefined && decisionsOpenIn === chatId
  const expandDecisions = useCallback((open: boolean) => setDecisionsOpenIn(open ? chatId : undefined), [chatId])
  const threadTouch = useRef<{ x: number; y: number } | null>(null)

  // The open Session cards measured out of view, which bring the pill up. Null until this
  // chat has measured, so the pill never shows only to go again. Measured against the
  // part of the screen between the header and the bar or composer, both of which float
  // over the list; rows the list has not rendered count as out of view.
  const [cardsOut, setCardsOut] = useState<{ chatId: string | undefined; keys: ReadonlySet<string> } | null>(null)
  const workDockRef = useRef<View>(null)
  const measureRound = useRef(0)
  const workDockHeight = useRef(-1)
  // By the row that draws it: the cards of one stack are in view or out of it together.
  const openCardRows = useMemo(
    () => new Map(pageRows.flatMap((row) => openCardsOf(row).map((card) => [card.key, row.key] as const))),
    [pageRows],
  )
  // Every row counts here, not the page alone, or the end would move once the older rows are in.
  const cardAboveEnd = useMemo(() => cardAboveThreadEnd(visibleRows), [visibleRows])
  // The room stays after the last card is decided, until a new row moves the end anyway: given
  // back at once, the text at the end would drop the moment the pill goes.
  const lastRowKey = visibleRows.at(-1)?.key
  const [pillRoomAt, setPillRoomAt] = useState<string>()
  if (cardAboveEnd && pillRoomAt !== lastRowKey) setPillRoomAt(lastRowKey)
  const pillAtEnd = cardAboveEnd || (lastRowKey !== undefined && pillRoomAt === lastRowKey)
  const openCardKeys = useMemo(() => [...openCardRows.keys()], [openCardRows])
  const workCardsInView = useMemo(
    () => cardsOut !== null && cardsOut.chatId === chatId ? cardsShownInThread(openCardKeys, cardsOut.keys) : null,
    [cardsOut, chatId, openCardKeys],
  )
  // A DM's header is her face with her name under it, taller than the others' row.
  // Use `chat?.kind === 'dm'` directly so a cold open never jumps waiting for `roster[0]`.
  const headerHeight = chat?.kind === 'dm' ? DM_HEADER_HEIGHT : CHAT_HEADER_HEIGHT
  // A bot deleted while her overview shows takes the overview with her.
  if (botOpen && (headerHeight !== DM_HEADER_HEIGHT || roster[0] === undefined)) setBotOpen(false)
  const headerFloor = insets.top + headerHeight
  // The card whose Request changes field is being written stands in the composer's place.
  // Only on the screen in front, which is where the field's keyboard is.
  const dockedId = useDockedWorkChanges()
  const dockedRow = dockedId === null || covered ? undefined
    : rows.find((row): row is WorkHandoffRow => row.kind === 'work_handoff' && row.handoffId === dockedId && workChangesDockable(row))
  // From just under the header down to the footer's floor, a footer gap above the keys.
  const dockedMaxHeight = windowHeight - keyboardHeight - FOOTER_GAP - headerFloor - spacing.sm
  // Settling is the measurement in the frame after the rows changed, before the list has
  // pinned its end; every other measurement takes the cards where they are.
  const standing = sessionReady !== undefined
  const measureWorkCards = useCallback((settling = false) => {
    const round = (measureRound.current += 1)
    const report = (keys: ReadonlySet<string>) => {
      if (round !== measureRound.current) return
      setCardsOut((current) => current !== null && current.chatId === chatId && sameKeys(current.keys, keys) ? current : { chatId, keys })
    }
    if (openCardKeys.length === 0) {
      report(EMPTY_CARD_KEYS)
      return
    }
    const state = listRef.current?.getState()
    if (state === undefined) {
      report(EMPTY_CARD_KEYS)
      return
    }
    void Promise.all([
      measureInWindow(workDockRef.current),
      ...openCardKeys.map((key) => {
        const index = state.indexByKey(openCardRows.get(key)!)
        return measureInWindow(index === undefined ? undefined : state.elementAtIndex(index))
      }),
    ]).then(([dock, ...cards]) => {
      if (dock === undefined) return
      // The pill hangs over the thread, so a card under it is in view and sends it away.
      const view = { top: headerFloor, bottom: standing ? dock.top : dock.bottom }
      // Read when the measurement lands, which is when the cards were placed.
      const settlingAtEnd = settling && listRef.current?.getState().isWithinMaintainScrollAtEndThreshold === true
      report(new Set(openCardKeys.filter((_, index) => workCardOut(cards[index], view, settlingAtEnd))))
    })
  }, [chatId, headerFloor, openCardKeys, openCardRows, standing])
  useEffect(() => {
    // After the list has laid the new rows out.
    const frame = requestAnimationFrame(() => measureWorkCards(true))
    return () => cancelAnimationFrame(frame)
  }, [measureWorkCards])
  // The jump centres the row that holds a landed message; in a turn taller than the
  // screen the message itself can still sit out of view, so its top comes under the header.
  const onLanded = useCallback((view: View) => {
    void Promise.all([measureInWindow(view), measureInWindow(footerRef.current)]).then(([message, footer]) => {
      const state = listRef.current?.getState()
      if (message === undefined || state === undefined) return
      const floor = headerFloor + spacing.lg
      if (message.top >= floor && message.bottom <= (footer?.top ?? Number.POSITIVE_INFINITY)) return
      void listRef.current?.scrollToOffset({ animated: true, offset: Math.max(0, state.scroll + message.top - floor) })
    })
  }, [headerFloor])
  const landedMessage = useMemo<LandedMessage | null>(() => landed === null ? null : { ...landed, onLanded }, [landed, onLanded])

  // Where a DM message leaves from and where its row will rest, read before the field
  // clears. Both sit in the keyboard's footer, so a keyboard shift the layout has not
  // caught up with yet cancels out of the difference.
  const measureFlight = () => {
    const field = measureNow(fieldRef.current)
    const footer = measureNow(footerRef.current)
    const screen = measureNow(screenRef.current)
    if (field === undefined || footer === undefined || screen === undefined) return undefined
    // The typing dots stand under the sent row, so it rests above their room. A turn
    // that holds for his answer shows none, and a message sent into it brings none.
    const dotsRoom = activeTurn === null || dmWork.dots ? DM_DOTS_ROOM : 0
    // Every row of now stands above the sent one, so any of them can ask for the pill's room.
    const endGap = visibleRows.some(holdsWorkCard) ? FEED_END_GAP_UNDER_PILL : FEED_END_GAP
    const slotBottom = footer.y + footer.height - threadFloorRef.current - endGap - dotsRoom
    return {
      dx: field.x + field.width - (screen.x + screen.width - spacing.lg),
      dy: field.y + field.height - slotBottom,
      field: { x: field.x - screen.x, y: field.y - screen.y, width: field.width, height: field.height },
      // The bubble's widest, from the feed's padding and the bubble's own, as the chat styles them.
      textWidth: (screen.width - spacing.lg * 2) * SENT_BUBBLE_SHARE - SENT_BUBBLE_PAD.x * 2,
    }
  }

  const submit = (text: string, images: ImageAttachment[], textFiles: StagedFile[], sessions?: SessionMention[]) => {
    const placed = placeQuotesAfterText({ text, ...(quote === undefined ? {} : { quote }) })
    // Only from the end of the chat: scrolled up, the send keeps its jump.
    const plain = images.length === 0 && textFiles.length === 0 && replyTo === undefined && quote === undefined
    const flight = chat?.kind === 'dm' && !still && !showJump && plain && text.trim() !== '' ? measureFlight() : undefined
    if (chatId === undefined || !sendMessage(chatId, placed.text, images, textFiles, replyTo, placed.quotes, sessions)) return false
    followTimersRef.current.forEach(clearTimeout)
    if (flight !== undefined) {
      const id = requestFlight(arrivalMotion, flight.dx, flight.dy)
      setFieldFlight({ id, text, field: flight.field, textWidth: flight.textWidth })
      setTimeout(() => setFieldFlight((current) => current?.id === id ? null : current), FIELD_FLIGHT_MS)
    }
    unstoredSends.sent({ chatId, text: placed.text.trim(), draft: readDraft(chatId), after: thread?.events.at(-1)?.id })
    writeDraft(chatId, EMPTY_DRAFT)
    if (showJump) followSend.current = true
    setJumpForChat(null)
    return true
  }

  const showJumpFor = (scroll: TranscriptScroll) => {
    const nearEnd = readsLatest(scroll)
    setJumpForChat((current) => {
      const away = current === chatId
      if (nearEnd === !away) return current
      return nearEnd ? null : (chatId ?? null)
    })
  }
  // The last scroll, so a change in content height alone (a turn folding its steps) is judged too.
  const lastScroll = useRef<TranscriptScroll | null>(null)
  const trackScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement, contentInset } = event.nativeEvent
    // A drag away starts inside the slack at the end, so a scroll still moving up is no return to it.
    const movingUp = lastScroll.current !== null && contentOffset.y < lastScroll.current.offset
    lastScroll.current = { offset: contentOffset.y, viewport: layoutMeasurement.height, content: contentSize.height, insetEnd: contentInset?.bottom ?? 0 }
    if (!movingUp && readsLatest(lastScroll.current)) draggedAwayRef.current = false
    // The list's own `onStartReached` also fires while a thread still opens, and rows that go in then shift its end.
    if (historyOffset > 0 && draggedAwayRef.current && contentOffset.y < layoutMeasurement.height) showWhole()
    showJumpFor(lastScroll.current)
    if (openCardKeys.length > 0) measureWorkCards()
  }
  const onUserScrollDrag = useCallback(() => {
    draggedAwayRef.current = true
    followTimersRef.current.forEach(clearTimeout)
  }, [])
  /**
   * Takes the thread to its end after the footer grew over it. The list hears its new
   * inset from the keyboard view a moment after the footer's layout, so the move waits
   * for that. On a slow cold start the inset comes later still: a second try moves a
   * thread the first one left short of its end.
   */
  const followFooter = useCallback(() => {
    const toEnd = (onlyIfShort: boolean) => {
      if (draggedAwayRef.current || listRef.current === null) return
      if (onlyIfShort && (lastScroll.current === null || readsLatest(lastScroll.current))) return
      setJumpForChat(null)
      void listRef.current.scrollToEnd({ animated: false })
    }
    followTimersRef.current.forEach(clearTimeout)
    followTimersRef.current = [setTimeout(() => toEnd(false), FOOTER_FOLLOW_MS), setTimeout(() => toEnd(true), FOOTER_FOLLOW_AGAIN_MS)]
  }, [])
  // Now and then the list opens some 20 pt past its end, and no footer change is sure to follow that puts it right.
  const hasRows = pageRows.length > 0
  useEffect(() => {
    if (hasRows) followFooter()
  }, [followFooter, hasRows])
  // Only ever hides: content that grows at the end is followed by the list, whose scroll
  // event judges it, and showing here first would flash the button on every streamed line.
  const trackContentHeight = (_width: number, height: number) => {
    if (lastScroll.current === null) return
    lastScroll.current = { ...lastScroll.current, content: height }
    if (readsLatest(lastScroll.current)) setJumpForChat(null)
  }

  const list = () => {
    if (projectId !== undefined) listRepoFiles(projectId, chatId)
  }

  // Re-listed on open rather than cached for the session: the listing is one
  // `git ls-files`, and a `@` menu offering files that were renamed an hour ago is
  // worse than the round trip. The folder list is in the key, so unlinking a folder
  // stops offering its files, and so is the checkout, so isolating this chat from
  // the Mac re-lists the worktree instead of leaving the old branch on offer.
  const repoKey = `${project?.repoPaths.join('\0') ?? ''}\0${chat?.checkout.mode ?? ''}\0${chat?.checkout.branch ?? ''}`
  useEffect(() => {
    if (status !== 'live' || projectId === undefined) return
    listRepoFiles(projectId, chatId)
  }, [chatId, listRepoFiles, projectId, repoKey, status])
  // A worktree Session's goal note names the branch its Confirm merges into, which only
  // the checkout status carries. The composer here has no checkout row asking for it.
  const worktreeChatId = chat?.kind === 'project' && chat.checkout.mode === 'worktree' ? chat.id : undefined
  useEffect(() => {
    if (status !== 'live' || worktreeChatId === undefined) return
    askCheckoutStatus(worktreeChatId)
  }, [askCheckoutStatus, repoKey, status, worktreeChatId])
  const read = (path: string) => {
    if (projectId !== undefined) readRepoFile(projectId, path, chatId)
  }

  // Named once, so a row the list redraws for its context alone keeps its props and `memo` holds.
  const limited = workspace.deviceScope !== null
  const openRelay = useCallback((pairChatId: string) => {
    // A limited phone reaches no chat between bots; its server refuses one.
    if (limited) return
    openChat(pairChatId)
    router.push({ pathname: '/chat/[id]', params: { id: pairChatId } })
  }, [limited, openChat])
  const quoteSource = useCallback(
    (source: QuoteSelectionSource) => setQuoteSelection({ ...source, text: plainDraftText(source.text) }),
    [setQuoteSelection],
  )

  // Her face in the header works while her turn does and shows what it is doing, and her
  // status takes her name's place there. The transcript knows, from the live thread.
  const [dmWork, setDmWork] = useState<DmWork>({ on: false, dots: false, asked: undefined, status: undefined })
  const onDmWork = useCallback((next: DmWork) => setDmWork((current) => (
    current.on === next.on && current.dots === next.dots && current.asked === next.asked && sameDmStatus(current.status, next.status) ? current : next
  )), [])
  const dmFace = useFaceState(dmWork.asked, undefined, dmWork.on)

  const topInset = headerFloor + spacing.lg
  // An opened stack starts at its first card. The list lets go of its end until that
  // scroll is over, or it would keep the end in place and push the cards above the screen.
  const [openingStack, setOpeningStack] = useState<string | null>(null)
  const openStack = useCallback((key: string, open: boolean) => {
    openList(key, open)
    setOpeningStack(open ? key : null)
    if (!open) return
    draggedAwayRef.current = true
    followTimersRef.current.forEach(clearTimeout)
  }, [openList])
  useEffect(() => {
    if (openingStack === null) return undefined
    const scroll = async () => {
      const index = listRef.current?.getState().indexByKey(openingStack)
      if (index !== undefined) await listRef.current?.scrollToIndex({ animated: !still, index, viewOffset: topInset, viewPosition: 0 })
      setOpeningStack((current) => current === openingStack ? null : current)
    }
    // After the opened cards are laid out.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => void scroll()) })
    return () => cancelAnimationFrame(frame)
  }, [openingStack, still, topInset])

  if (chatId === undefined) return null

  /**
   * Who the header names. A DM is one persona, so it says her: her face, name and
   * role, which open her overview. A group is its own name with everyone in it under
   * that. Every other chat keeps saying where it lives, because there the project is
   * the identity.
   */
  const dmBot = chat?.kind === 'dm' ? roster[0] : undefined
  // Auto never claims a DM (the server skips it), so its pin reads as Auto off: the
  // labels and the sheet then name the model the bot runs on.
  const dmOverride = { ...(dmBot === undefined ? undefined : thread.overrides[dmBot.id]), auto: false }
  // A Single Session names its runtime instead of its project (2026-11-12), so a model
  // change shows where the eye already is. A Multiple Session has no one runtime.
  const singleDefault = defaultSingleRuntime(workspace.bots)
  const browserChat = chat?.kind === 'browser'
  const singleOverride = singleChatOverride(chat?.kind ?? 'project', thread.overrides[SINGLE_CHAT_VOICE.id] ?? {}, singleDefault)
  const singleVoice = singleRuntimeVoice(readSingleRuntime(singleOverride, singleDefault))
  const sessionRuntime = chat?.kind === 'project' && singleChat && !threadRoom ? singleVoice : undefined
  const memberNames = chat?.kind === 'group'
    ? chat.memberIds.map((id) => personaOf(workspace.bots, id).name).join(', ')
    : undefined
  const pairTitle = chat?.kind === 'pair'
    ? chat.memberIds.map((id) => personaOf(workspace.bots, id).name).join(' and ')
    : undefined
  // A DM's header names her instead (see ChatHeader), so no line under it.
  const lead =
    sessionRuntime !== undefined
      ? runtimeLabel(singleVoice, singleOverride, hostAuto)
      : memberNames ?? (project !== undefined && isHomeRoom(project.id) ? 'No project' : project?.name) ?? (chat?.kind === 'side' ? 'Side chat' : 'Chat')
  // The Mac's name lives in the side menu only; a connection that is not live
  // still earns the line.
  const connection = status === 'live' ? null : status === 'connecting' ? 'Connecting…' : 'Offline'
  // The composer's model chip: the one runtime that answers here. A Single Session and a
  // project thread run the anonymous voice, a DM its persona; a room with several has none.
  const composerModelOf = (bot: BotConfig, override: ChatOverride) => {
    const parts = runtimeParts(bot, override, hostAuto)
    return {
      label: parts.model,
      effort: parts.effort,
      ...(isAutoPending(bot, override, hostAuto) ? {} : { driver: effectiveDriver(bot, override) }),
      onPress: () => setSheet('model'),
    }
  }
  // A limited phone cannot change the bot's model, so it gets no chip that opens a sheet.
  const composerModel = limited
    ? undefined
    : singleChat
      ? composerModelOf(singleVoice, singleOverride)
      : dmBot !== undefined && sessionDmBot === undefined
        ? composerModelOf(dmBot, dmOverride)
        : undefined
  const subtitle = pairTitle === undefined ? (connection === null ? lead : `${lead}, ${connection}`) : (connection ?? 'Between bots')

  const connected = status === 'live'

  return (
    <SubagentDirectory.Provider value={directory}>
    <SubagentLaunchesContext.Provider value={launches}>
    <TranscriptCovered.Provider value={transcriptCovered}>
    <ThreadPager
      enabled={sessionOverview !== null}
      onOpenChange={setOverviewOpen}
      open={overviewOpen}
      page={sessionOverview === null || chatId === undefined ? null : (
        <ProjectSessionsPage
          bots={workspace.bots}
          onBack={() => setOverviewOpen(false)}
          onOpen={(id) => {
            openChat(id)
            router.push({ pathname: '/chat/[id]', params: { id } })
          }}
          onRevealProposal={(rowKey) => {
            // A proposal has no chat of its own: its card, with Accept, sits in the thread.
            setOverviewOpen(false)
            revealRow(rowKey)
          }}
          overview={sessionOverview}
          {...(project === undefined ? {} : { projectName: project.name })}
          threadId={chatId}
          updates={updates}
          changeable={changeable}
          onChangeAnswer={(noteId) => {
            // The other answer is chosen above the thread's composer.
            setOverviewOpen(false)
            setChanging(noteId)
          }}
        />
      )}
    >
    <View ref={screenRef} style={styles.screen}>
      <LandedMessageContext.Provider value={landedMessage}>
      {/* Out of reach for a screen reader while her overview covers it; the header stays. */}
      <View accessibilityElementsHidden={botOpen} importantForAccessibility={botOpen ? 'no-hide-descendants' : 'auto'} style={styles.fill}
        {...(decisionsOpen ? {
          onTouchStart: ({ nativeEvent }) => {
            threadTouch.current = { x: nativeEvent.pageX, y: nativeEvent.pageY }
          },
          onTouchEnd: ({ nativeEvent }) => {
            const from = threadTouch.current
            threadTouch.current = null
            if (from !== null && Math.hypot(nativeEvent.pageX - from.x, nativeEvent.pageY - from.y) < TAP_SLOP) expandDecisions(false)
          },
        } : {})}
      >
      <ThreadSwipeArea>
      <LiveTranscript
        onDmWork={onDmWork}
        chatId={chatId}
        listRef={listRef}
        sessionLive={sessionLive}
        threadRoom={threadRoom}
        firstKey={firstKey}
        whole={whole}
        onShowWhole={showWhole}
        pillAtEnd={pillAtEnd}
        openLists={openLists}
        onOpenList={openList}
        onOpenStack={openStack}
        holdsEnd={openingStack === null}
        fronts={fronts}
        onFront={bringToFront}
        connected={connected}
        covered={transcriptCovered}
        links={replyLinks}
        draftActions={draftActions}
        repoFiles={repoFiles}
        userBubbleTint={userBubbleTint}
        otherBubbleTint={otherBubbleTint}
        topInset={topInset}
        scrollOffset={arrivalMotion.scrollOffset}
        keyboardSink={keyboardSink}
        contentInsetEndAdjustment={contentInsetEndAdjustment}
        freeze={freeze}
        onScroll={trackScroll}
        onScrollBeginDrag={onUserScrollDrag}
        onContentSizeChange={trackContentHeight}
        onOpenRelay={openRelay}
        onRejectWork={rejectWork}
        onReveal={revealRowStable}
        onOpenSubagent={openSubagent}
        onOpenQuoteSource={openQuoteSourceStable}
        onReply={chooseReply}
        onReact={react}
        onQuoteSource={quoteSource}
        {...(chat?.kind === 'dm' ? { arrival: { motion: arrivalMotion, still, followEnd: !showJump, flightId: fieldFlight?.id ?? 0 } } : {})}
      />
      </ThreadSwipeArea>
      </View>
      </LandedMessageContext.Provider>

      <ChatHeader
        botIds={chat?.kind === 'pair' ? chat.memberIds : chat?.botIds ?? []}
        bots={workspace.bots}
        {...(chat?.kind === 'pair' ? { pair: chat.memberIds.flatMap((id) => workspace.bots.filter((bot) => bot.id === id)) } : {})}
        {...(sessionRuntime !== undefined && !isAutoPending(sessionRuntime, singleOverride, hostAuto) ? { driver: effectiveDriver(sessionRuntime, singleOverride) } : {})}
        {...(isPair || singleChat || chat?.kind === 'side' || chat?.kind === 'dm' ? {} : { onBots: () => setSheet('bots') })}
        {...(dmBot === undefined ? {} : { dm: {
          bot: dmBot,
          open: botOpen,
          progress: botProgress,
          ...(limited ? {} : { onOverview: () => setBotOpen(true) }),
          onCloseOverview: () => setBotOpen(false),
          onFiles: () => router.push({ pathname: '/files/[chatId]', params: { chatId } }),
          working: dmWork.on,
          face: dmFace,
          status: dmWork.status,
          onEdit: () => router.push({ pathname: '/bot/[chatId]/face', params: { chatId } }),
        } })}
        {...(chat?.kind === 'dm' || threadRoom || subagents.length === 0 ? {} : { onSubagents: () => setSheet('subagents'), subagentsRunning })}
        {...(limited ? {} : { onBack: () => (router.canGoBack() ? router.back() : router.replace('/')) })}
        subtitle={subtitle}
        {...(chat?.kind === 'project' && project !== undefined && startedBy === undefined ? { project } : {})}
        projectThread={projectThread}
        {...(workThread === undefined || project === undefined ? {} : { workThread: { icon: workThread.icon, projectName: project.name, onProject: openProjectThread } })}
        scrollY={arrivalMotion.scrollOffset}
        {...(sessionOverview === null || chatId === undefined ? {} : { onSessions: () => setOverviewOpen(true), sessionsDot: sessionsMark })}
        {...(projectThread && project !== undefined ? { onProject: () => setSheet('settings') } : {})}
        {...(chat?.kind === 'project' && !threadRoom && chat.archivedAt === null && !sitsSettled(workspace, chat) ? { onSettle: () => setChatSettled(chat.id, true) } : {})}
        title={dmBot?.name ?? pairTitle ?? (chat == null ? 'Chat' : withSessionTitle(chat).title)}
      />

      {/* A settled chat reads as history, so it says so where the transcript starts
          and offers the way back to the inbox's active list. Keyed on the chat's own
          state: settling from the Mac while this screen is open lands here too. */}
      {chat !== null && sitsSettled(workspace, chat) ? (
        <Animated.View
          entering={glassRise}
          exiting={glassSink}
          style={[styles.settledBanner, { top: headerFloor + spacing.xs }]}
        >
          <GlassSurface fallbackStyle={styles.floatingFallback} radius={22} style={styles.settledPill}>
            <Text style={styles.settledText}>Settled</Text>
            <View style={styles.settledDivider} />
            <Pressable
              accessibilityLabel="Unsettle"
              accessibilityRole="button"
              hitSlop={6}
              onPress={() => setChatSettled(chatId, false)}
              style={({ pressed }) => [styles.settledAction, pressed && styles.pressed]}
            >
              <HugeiconsIcon color={colors.text} icon={Undo02Icon} size={16} strokeWidth={1.8} />
              <Text style={styles.settledActionText}>Unsettle</Text>
            </Pressable>
          </GlassSurface>
        </Animated.View>
      ) : null}

      <KeyboardFooter enabled={keyboardUp && !isPair} padded={false} sink={keyboardSink} style={styles.footer}>
      <View
        accessibilityElementsHidden={botOpen}
        importantForAccessibility={botOpen ? 'no-hide-descendants' : 'auto'}
        onLayout={(event) => {
          // A card in the composer's place overlays its own slot in the thread, so the list
          // keeps the composer's floor and nothing in it moves, there or on the way back.
          if (dockedRow !== undefined) return
          const height = Math.round(event.nativeEvent.layout.height)
          // The pill comes and goes with the scroll, so it hangs over the thread: counted
          // here, the thread jumped by its height under the reader's finger.
          const pill = standing ? 0 : Math.round(measureNow(workDockRef.current)?.height ?? 0)
          const floor = height - pill
          const pin = footerPin({
            previous: threadFloorRef.current,
            next: floor,
            measured: footerMeasuredRef.current,
            atEnd: !draggedAwayRef.current,
            hasRows,
          })
          footerMeasuredRef.current = true
          threadFloorRef.current = floor
          // The keyboard view takes a shrink off the offset without stopping at the top,
          // which sinks a short chat below the composer when a question card closes.
          if (pin === 'freeze') freeze.set(true)
          setFooterHeight(height)
          contentInsetEndAdjustment.set(floor)
          if (pin === 'freeze') void scrollMessageToEnd({ animated: false, closeKeyboard: false })
          else if (pin === 'follow') followFooter()
        }}
        pointerEvents="box-none"
        ref={footerRef}
      >
        <EdgeScrim edge="bottom" height={footerHeight} />
        {/* The padding sits inside the measured view, so the list's bottom inset counts the
            gap above the tab bar, and outside the scrim, which keeps the screen's width. */}
        <Animated.View pointerEvents="box-none" style={footerPadding}>
        {/* One row above the Session bar for the changes pill. The pill stands for as long as
            the chat has written anything, so it belongs in the footer's own height, where the
            list's bottom inset accounts for it. The jump floats centred over that row, because
            it comes and goes with the scroll and nothing should shift under a thumb when it
            does. An open list of waiting cards takes its place. */}
        <View pointerEvents="box-none">
          {showAggregateChanges && dockedRow === undefined ? (
            <Animated.View entering={glassRise} exiting={glassSink} style={styles.pill}>
              <EditsPill files={chatChanges} onPress={() => setAllEditsOpen(true)} />
            </Animated.View>
          ) : null}
          {showJump && dockedRow === undefined && !decisionsOpen ? (
            <Animated.View entering={glassRise} exiting={glassSink} pointerEvents="box-none" style={styles.jump}>
              <GlassIconButton
                accessibilityLabel="Jump to latest"
                icon={ArrowDown01Icon}
                onPress={jumpToLatest}
                size={JUMP_SIZE}
              />
            </Animated.View>
          ) : null}
        </View>
        {/* The pill of waiting Session cards and the list it opens into hang over the thread
            and count for nothing in its bottom inset. A Session's own Ready row always stands
            and does count. */}
        <View
          ref={workDockRef}
          onLayout={(event) => {
            // Only a new height can change which cards it covers; the side inset animates
            // the width on every keyboard frame and is not worth a measurement each time.
            const height = event.nativeEvent.layout.height
            if (height === workDockHeight.current) return
            workDockHeight.current = height
            measureWorkCards()
          }}
          pointerEvents="box-none"
        >
          {isPair || sessionDmBot !== undefined || dockedRow !== undefined ? null : (
            <WorkDecisionDock
              rows={sessionReady === undefined ? rows : [sessionReady]}
              key={chatId}
              inView={workCardsInView}
              direct={sessionReady !== undefined}
              expanded={decisionsOpen}
              room={windowHeight - keyboardHeight - footerHeight - headerFloor - spacing.sm}
              onExpand={expandDecisions}
              bots={workspace.bots}
              onReject={rejectWork}
              onReveal={(rowKey) => {
                // The phone has no diff: a Session's own Ready row leads to its card in the
                // briefing chat, where Request changes writes and the result reads in full.
                const source = sessionReady?.key === rowKey ? workspace.workHandoffs.find((handoff) => handoff.id === sessionReady.handoffId)?.sourceChatId : undefined
                if (source === undefined) revealRow(rowKey)
                else router.push({ pathname: '/chat/[id]', params: { id: source } })
              }}
              onRequestChanges={(row) => {
                // The card comes into the composer's place to take what should change; a
                // Session's own Ready row writes it on the card in the briefing chat.
                openWorkChanges(row.handoffId)
                const source = sessionReady?.key === row.key ? workspace.workHandoffs.find((handoff) => handoff.id === row.handoffId)?.sourceChatId : undefined
                if (source !== undefined) router.push({ pathname: '/chat/[id]', params: { id: source } })
              }}
            />
          )}
        </View>
        <View style={styles.footerInner}>
          {dockedRow !== undefined ? (
            // In the composer's place while its field is written, and before any question:
            // the field was just picked, and its slot in the thread stays empty meanwhile.
            <WorkHandoffCard
              row={dockedRow}
              bots={workspace.bots}
              onReject={rejectWork}
              onReveal={revealRow}
              inThread={threadRoom && project !== undefined}
              docked={{ maxHeight: dockedMaxHeight }}
            />
          ) : isPair || sessionDmBot !== undefined ? (
            <View style={styles.pairFooter}>
              <View style={styles.pairNotice}>
                <HugeiconsIcon color={colors.muted} icon={LockIcon} size={15} strokeWidth={1.8} />
                <Text style={styles.pairNoticeText}>{sessionDmBot === undefined ? 'This chat is view-only' : `${sessionDmBot.name} works in Sessions now`}</Text>
              </View>
              {activeTurn === null ? null : (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => stopTurn(activeTurn.turnId)}
                  style={({ pressed }) => [styles.closeChat, pressed && styles.pressed]}
                >
                  <Text style={styles.stopChatText}>Stop</Text>
                </Pressable>
              )}
              <Pressable accessibilityRole="button" onPress={() => router.back()} style={({ pressed }) => [styles.closeChat, pressed && styles.pressed]}>
                <Text style={styles.closeChatText}>Close Chat</Text>
              </Pressable>
            </View>
          ) : ask !== null && openStartedBy !== undefined ? (
            // The question waits in the project thread, so this says where.
            <WaitingDock onOpen={openStartedBy} />
          ) : changeAsk !== null && changingAnswer !== undefined ? (
            // Before any waiting question, because he just asked for it. It leaves once the
            // thread records the change; a refusal comes back as a notice and Cancel closes it.
            <AskCard
              ask={changeAsk}
              onAnswer={(answers) => {
                // Manor's own answer picked again changes nothing, so nothing goes to the Session.
                const changed = Object.fromEntries(Object.entries(answers).filter(([id, value]) => {
                  const given = changingAnswer.answers[id]
                  return given === undefined || userInputAnswerText(value) !== userInputAnswerText(given)
                }))
                if (Object.keys(changed).length > 0) return changeSessionAnswer(chatId, changingAnswer.requestId, changed)
                setChanging(null)
                return false
              }}
              onCancel={() => setChanging(null)}
            />
          ) : ask !== null && askTurn !== null && ask.questions[0]?.secret !== undefined ? (
            <SecretCard
              key={ask.requestId}
              ask={ask}
              question={ask.questions[0]}
              who={workspace.bots.find((bot) => bot.id === ask.botId)?.name ?? 'A bot'}
              onAnswer={(value) => answerSecretRequest(chatId, ask.requestId, value)}
              onStop={() => stopTurn(askTurn.turnId)}
            />
          ) : ask !== null && askTurn !== null ? (
            <AskCard
              ask={ask}
              onAnswer={(answers) => answerUserInput(chatId, ask.requestId, answers)}
              onStop={() => stopTurn(askTurn.turnId)}
            />
          ) : ask === null && threadQuestion !== null && threadQuestion.questions[0]?.secret !== undefined ? (
            <SecretCard
              key={threadQuestion.requestId}
              ask={threadQuestion}
              question={threadQuestion.questions[0]}
              who={threadQuestion.title}
              onAnswer={(value) => answerSecretRequest(threadQuestion.sessionChatId, threadQuestion.requestId, value)}
              onStop={() => {
                const turnId = activityOf(workspace, threadQuestion.sessionChatId).runningTurns[0]
                if (turnId !== undefined) stopTurn(turnId)
              }}
            />
          ) : ask === null && threadQuestion !== null && threadAsk !== null ? (
            <AskCard
              ask={threadAsk}
              {...(threadAdvice === undefined ? {} : { advice: threadAdvice })}
              // Answered on the session's own chat, where its turn is held.
              onAnswer={(answers) => answerUserInput(threadQuestion.sessionChatId, threadQuestion.requestId, answers)}
              onStop={() => {
                const turnId = activityOf(workspace, threadQuestion.sessionChatId).runningTurns[0]
                if (turnId !== undefined) stopTurn(turnId)
              }}
            />
          ) : ask === null && subagentQuestion !== null && subagentAsk !== null ? (
            <AskCard
              ask={subagentAsk}
              // Answered on the child's own chat, where its turn is held.
              onAnswer={(answers) => answerUserInput(subagentQuestion.childChatId, subagentQuestion.requestId, answers)}
            />
          ) : (
            <ChatComposer
              chatId={chatId}
              fieldRef={fieldRef}
              {...(chat === null || replyTo !== undefined || quote !== undefined ? {} : { commandContext: () => chatCommandContext(chat, project, thread?.events ?? [], workspace.workHandoffs,
                activeTurn !== null || sessionLive(chat.id).running || waiting || (thread?.pending.length ?? 0) > 0) })}
              busy={activeTurn !== null || runningThread !== undefined || waiting}
              disabled={status !== 'live'}
              {...(effectiveFallbackTargets === undefined ? {} : { fallbackTargets: [...effectiveFallbackTargets] })}
              files={listing?.files ?? []}
              filesTruncated={listing?.truncated ?? false}
              {...(chat?.kind === 'group' ? { memberIds: chat.memberIds } : { })}
              mentionable={mentionable}
              allowWorkDestination={!singleChat && chat?.kind === 'dm'}
              allSkillsAvailable={singleChat}
              {...(contextMeter === undefined ? {} : { contextMeter })}
              {...(promptCache === undefined || activeTurn !== null || waiting ? {} : { promptCache })}
              {...(composerModel === undefined ? {} : { model: composerModel })}
              roster={chat !== null && isSoloRoom(chat) ? [] : workspace.bots}
              {...(recipientsOf === undefined ? {} : { recipientsOf })}
              onSend={submit}
              onStop={() => {
                if (runningThread !== undefined) void actOnWorkThread({ type: 'set_work_thread_stopped', workThreadId: runningThread.id, stopped: true })
                  .catch((cause: unknown) => Alert.alert('The work thread did not stop', cause instanceof Error ? cause.message : 'Try again when Manor is back.'))
                // A turn's Stop also ends the chat's background work on the server.
                if (activeTurn !== null) stopTurn(activeTurn.turnId)
                else if (waiting) stopBackground(chatId)
              }}
              placeholder={status !== 'live' ? 'Manor is offline' : threadRoom ? 'Reply…' : 'Ask anything…'}
              {...(replyTo === undefined
                ? {}
                : {
                    replyTo,
                    replyName: personaOf(workspace.bots, replyTo.botId).name,
                    onRemoveReply: removeReply,
                  })}
              {...(quote === undefined ? {} : { quote, onRemoveQuote: removeQuote })}
              // A side chat runs no skill: the server does not read `$` there at all,
              // because half of what is pasted into one is somebody else's text. No
              // skills means the trigger stays the character it is.
              skills={chat?.kind === 'side' ? NO_SKILLS : workspace.skills}
              {...(sessionMentions === undefined ? {} : { sessionMentions })}
            />
          )}
        </View>
        </Animated.View>
      </View>
      </KeyboardFooter>
      {fieldFlight === null || userBubbleTint === undefined ? null : (
        <SendFlightField flight={fieldFlight} key={fieldFlight.id} motion={arrivalMotion} tint={userBubbleTint} />
      )}
      {dmBot === undefined ? null : (
        <BotOverlay bot={dmBot} chatId={chatId} onOpenChange={setBotOpen} open={botOpen} progress={botProgress} />
      )}

      {isPair || singleChat || chat?.kind === 'side' || chat?.kind === 'dm' ? null : <RuntimeSheet
        {...(chat !== null && chat.botIds.length > 0 ? { activeBotIds: chat.botIds } : {})}
        bots={roster}
        startedBotIds={startedBotIds}
        disabled={status !== 'live'}
        onChange={(botId, override) => setChatOverride(chatId, botId, override)}
        onClose={() => setSheet(null)}
        open={sheet === 'bots'}
        overrides={thread.overrides}
      />}
      <SubagentsSheet
        onClose={() => setSheet(null)}
        onOpen={openSubagent}
        onStop={(toolCallId) => stopSubagent(chatId, toolCallId)}
        open={sheet === 'subagents'}
        subagents={subagents}
        summary={subagentSummary}
      />
      {singleChat ? (
        <SingleRuntimeSheet
          open={sheet === 'model'}
          override={singleOverride}
          fallback={singleDefault}
          {...(browserChat ? { standard: singleDefault } : {})}
          allowAuto={!browserChat && !startedBotIds.includes(SINGLE_CHAT_VOICE.id) && singleOverride.autoResolved !== true}
          disabled={status !== 'live'}
          onChange={(override) => setChatOverride(chatId, SINGLE_CHAT_VOICE.id, override)}
          onClose={() => setSheet(null)}
        />
      ) : dmBot === undefined ? null : (
        <BotRuntimeSheet
          open={sheet === 'model'}
          bot={dmBot}
          override={dmOverride}
          allowAuto={false}
          disabled={status !== 'live'}
          onChange={(override) => setChatOverride(chatId, dmBot.id, override)}
          onClose={() => setSheet(null)}
        />
      )}
      {chat?.kind === 'dm' ? null : (
        <DiffSheet files={chatChanges} onClose={() => setAllEditsOpen(false)} open={allEditsOpen} />
      )}
      <FilesSheet
        bots={workspace.bots}
        files={listing}
        key={fileTarget ?? 'files'}
        live={status === 'live'}
        onClose={() => {
          setFileTarget(null)
          setSheet(null)
        }}
        onList={list}
        onRead={read}
        open={sheet === 'files'}
        preview={preview}
        projectName={project === undefined ? 'Project' : isHomeRoom(project.id) ? 'Memory' : project.name}
        targetPath={fileTarget}
      />
      {!projectThread || project === undefined ? null : (
        <ProjectSettingsSheet
          onClose={() => setSheet(null)}
          onDeleted={() => (router.canDismiss() ? router.dismissAll() : router.replace('/'))}
          onDismiss={() => {
            if (!filesAfterSettings.current) return
            filesAfterSettings.current = false
            setSheet('files')
          }}
          {...(project.repoPaths.length === 0 ? {} : { onFiles: () => {
            setFileTarget(null)
            if (Platform.OS === 'ios') {
              filesAfterSettings.current = true
              setSheet(null)
            } else setSheet('files')
          } })}
          open={sheet === 'settings'}
          project={project}
        />
      )}
      <QuoteSelectionSheet
        key={quoteSelection?.eventId ?? 'closed'}
        source={quoteSelection}
        onClose={() => setQuoteSelection(null)}
        onQuote={chooseQuote}
      />
    </View>
    </ThreadPager>
    </TranscriptCovered.Provider>
    </SubagentLaunchesContext.Provider>
    </SubagentDirectory.Provider>
  )
}

type ChatComposerProps = Omit<ComposerProps, 'draft' | 'onChangeDraft' | 'images' | 'onChangeImages' | 'textFiles' | 'onChangeTextFiles' | 'onSend' | 'recipients'> & {
  chatId: string
  /** Who a draft reaches if sent now. `'unknown'` and absent mean what they mean on `Composer`. */
  recipientsOf?: (draft: string) => BotConfig[] | 'unknown'
  /** Says whether the message left: a refused send keeps what was typed and staged. */
  onSend: (text: string, images: ImageAttachment[], files: StagedFile[], sessions?: SessionMention[]) => boolean
}

/**
 * The composer of an open chat. It alone reads what is typed and staged, so a keystroke
 * redraws the composer and not the screen around it.
 *
 * A draft belongs to its conversation, not to this screen: walking back to the list
 * unmounts the transcript, and what was typed has to be there on the way in again.
 * Written through on every change rather than parked on the way out, because the way
 * out is a route disappearing and not an event this screen gets to see. An ask card
 * that takes the composer's place is the same case.
 */
function ChatComposer({ chatId, recipientsOf, onSend, ...composer }: ChatComposerProps) {
  const { text: draft, images, files: textFiles } = useSyncExternalStore(watchDrafts, () => readDraft(chatId))
  const changeDraft = (text: string) => writeDraft(chatId, { ...readDraft(chatId), text })
  const changeImages: ComposerProps['onChangeImages'] = (next) => {
    const current = readDraft(chatId)
    writeDraft(chatId, { ...current, images: typeof next === 'function' ? next(current.images) : next })
  }
  const changeTextFiles: NonNullable<ComposerProps['onChangeTextFiles']> = (next) => {
    const current = readDraft(chatId)
    writeDraft(chatId, { ...current, files: typeof next === 'function' ? next(current.files) : next })
  }
  const recipients = recipientsOf?.(draft)
  return (
    <Composer
      {...composer}
      draft={draft}
      images={images}
      textFiles={textFiles}
      onChangeDraft={changeDraft}
      onChangeImages={changeImages}
      onChangeTextFiles={changeTextFiles}
      onSend={(text, sessions) => { onSend(text, images, textFiles, sessions) }}
      {...(recipients === undefined ? {} : { recipients })}
    />
  )
}

interface LiveTranscriptProps {
  chatId: string
  /** Tells the header whether she works, what her face shows and what her status says. */
  onDmWork: (work: DmWork) => void
  listRef: RefObject<LegendListRef | null>
  sessionLive: SessionLive
  threadRoom: boolean
  /** The oldest row on the page. The screen holds it, because a reveal moves it. */
  firstKey: string | undefined
  /** The rows before `firstKey` are in too. */
  whole: boolean
  onShowWhole: () => void
  /** A card before the last row waits, so the pill can hang over the thread's end. */
  pillAtEnd: boolean
  /** The project thread's Session lists that show every row. The screen holds them, because a reveal opens one. */
  openLists: ReadonlySet<string>
  onOpenList: (key: string) => void
  onOpenStack: (key: string, open: boolean) => void
  /** The card in front of each closed stack, which a reveal moves too. */
  fronts: ReadonlyMap<string, StackFront>
  onFront: (key: string, front: StackFront) => void
  connected: boolean
  /** Under a subagent's screen the list stays where it was left. */
  covered: boolean
  /** Whether the list keeps to its end. Not while a card stack opens. */
  holdsEnd: boolean
  links: MarkdownLinks | undefined
  draftActions: DraftActions
  repoFiles: string[] | undefined
  userBubbleTint: BubbleTint | undefined
  /** The other person's bubbles in a DM two people write in. */
  otherBubbleTint: BubbleTint | undefined
  topInset: number
  /** Written with how far the list is scrolled, on the UI thread. */
  scrollOffset: SharedValue<number>
  keyboardSink: number
  contentInsetEndAdjustment: SharedValue<number>
  freeze: ReturnType<typeof useKeyboardScrollToEnd>['freeze']
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onScrollBeginDrag?: () => void
  onContentSizeChange: (width: number, height: number) => void
  onOpenRelay: (chatId: string) => void
  onRejectWork: (chatId: string) => void
  onReveal: (rowKey: string) => void
  onOpenSubagent: (toolCallId: string) => void
  onOpenQuoteSource: (eventId: string) => void
  onReply: (reply: MessageReply) => void
  onReact: (eventId: string, emoji: string | null) => void
  onQuoteSource: (source: QuoteSelectionSource) => void
  /** A DM's arrival motion, see `ArrivalMotion`. Other rooms keep rows that just appear. */
  arrival?: TranscriptArrival
}

interface TranscriptArrival {
  motion: ArrivalMotion
  still: boolean
  /** At the end of the chat; scrolled up, nothing moves when a row lands. */
  followEnd: boolean
  /** Counts the sends the composer asked to fly. */
  flightId: number
}

/**
 * The transcript over the live thread. The screen reads the quiet workspace, so a streamed
 * text frame renders this list and the turn that grew, not the header, the composer or the
 * sheets. Everything a row draws from the thread is worked out here, from rows that carry
 * the text.
 */
function LiveTranscript({
  chatId, listRef, sessionLive, threadRoom, firstKey, whole, onShowWhole, pillAtEnd, openLists, onOpenList, onOpenStack, fronts, onFront, connected, covered, holdsEnd, links, draftActions,
  repoFiles, userBubbleTint, otherBubbleTint, topInset, scrollOffset, keyboardSink, contentInsetEndAdjustment, freeze, onScroll, onScrollBeginDrag, onContentSizeChange, onOpenRelay, onRejectWork, onReveal,
  onOpenSubagent, onOpenQuoteSource, onReply, onReact, onQuoteSource, arrival, onDmWork,
}: LiveTranscriptProps) {
  const { workspace } = useWorkspaceData()
  const thread = useLiveThread(chatId)
  const chat = chatOf(workspace, chatId)
  const chatKind = chat?.kind
  const isPair = chatKind === 'pair'
  const singleChat = chat?.mode === 'single'
  const project = roomOf(workspace, chat?.projectId)
  const bots = workspace.bots
  // On a phone limited to this DM, a message still on its way is the guest's.
  const guestDevice = workspace.deviceScope !== null
  const { rows, consultationMarkers, exchanges, visibleRows } = useTranscriptRows(thread, workspace, chatId, threadRoom, sessionLive)
  const lastEventId = thread.events.at(-1)?.id
  useEffect(() => {
    if (lastEventId !== undefined) benchMark('thread', { chatId, last: lastEventId })
  }, [chatId, lastEventId])
  // In a DM, memory writes are reached through a reply's long-press actions only.
  const memoryMarks = useMemo(() => chatKind === 'dm' ? dmMemoryMarks(rows) : undefined, [chatKind, rows])
  const historyOffset = whole ? 0 : pageStart(visibleRows, firstKey)
  const pageRows = useMemo(() => visibleRows.slice(historyOffset), [visibleRows, historyOffset])
  // A sent message keeps its pending row's list key once stored. Updated while rendering,
  // so the list never sees the stored row under a key of its own.
  const [listKeys, setListKeys] = useState<{ rows: readonly Row[]; carried: ReadonlyMap<string, string> }>(() => ({ rows: pageRows, carried: new Map() }))
  if (listKeys.rows !== pageRows) setListKeys({ rows: pageRows, carried: carryPendingKeys(listKeys.rows, pageRows, listKeys.carried) })
  const listKeyOf = useCallback((row: Row) => listKeys.carried.get(row.key) ?? row.key, [listKeys.carried])
  const dateLabels = useMemo(() => dateDividers(pageRows, chatKind === 'dm' ? 'gaps' : isPair ? 'days' : 'off'), [chatKind, isPair, pageRows])
  const switches = useMemo(() => providerSwitches(visibleRows, chatKind), [chatKind, visibleRows])
  const waitingOnByTurn = useMemo(() => {
    const waiting = new Map<string, string>()
    for (const row of rows) {
      if (row.kind !== 'event' || row.event.type !== 'bot_relay') continue
      if (row.event.phase === 'sent' && row.event.handoff !== true) waiting.set(row.event.turnId, row.event.peerBotId)
      else waiting.delete(row.event.turnId)
    }
    return waiting
  }, [rows])
  // The one face that moves: whoever spoke last.
  const latestTurnKey = useMemo(() => {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index]
      if (row?.kind === 'turn') return row.key
    }
    return undefined
  }, [rows])
  // A DM's indicator waits on a consulted colleague only while her pair chat still runs.
  const runningChatIds = useMemo(
    () => new Set(Object.entries(workspace.activity).filter(([, activity]) => activity.runningTurns.length > 0).map(([id]) => id)),
    [workspace.activity],
  )
  // A project thread's line leaves with its own turn; it never waits on a consult.
  const working = useMemo(() => {
    if (chatKind !== 'dm' && !threadRoom) return undefined
    const state = dmWorking(rows, runningChatIds)
    return threadRoom && state?.kind === 'consult' ? undefined : state
  }, [chatKind, threadRoom, rows, runningChatIds])
  const nameOf = useCallback((botId: string) => personaOf(bots, botId).name, [bots])
  // A DM says what she does in its header; a project thread says it at its foot.
  const dmWorkStatus = useMemo(() => (chatKind === 'dm' ? dmHeaderStatus(rows, working, nameOf) : undefined), [chatKind, nameOf, rows, working])
  const dmWorkOn = working !== undefined && !threadRoom
  const dmWorkAsk = working === undefined || threadRoom ? undefined : dmWorkingAsk(working)
  // Decide before the list mounts a new row. The face follows the work throughout,
  // but a bubble takes the footer's place until a full beat passes without another.
  const [arrivals, setArrivals] = useState(() => ({
    rows: pageRows, keys: NO_ARRIVALS, flightId: arrival?.flightId ?? 0, armed: 0,
    dots: nextDots('off', dmWorkOn), replies: [] as string[],
  }))
  const [elapsed, setElapsed] = useState<string>()
  const dots = arrivals.dots
  useEffect(() => {
    if (typeof dots !== 'object') return
    const timer = setTimeout(() => setElapsed(dots.after), DOTS_RETURN_MS)
    return () => clearTimeout(timer)
  }, [dots])
  const showingDots = dots === 'shown'
  useEffect(() => onDmWork({ on: dmWorkOn, dots: showingDots, asked: dmWorkAsk, status: dmWorkStatus }), [dmWorkOn, showingDots, dmWorkAsk, dmWorkStatus, onDmWork])
  if (arrival !== undefined && listKeys.rows === pageRows) {
    const replies = replyArrivals(arrivals.rows, pageRows, listKeyOf)
    const next = nextDots(dots, dmWorkOn, replies.at(-1), elapsed)
    if (arrivals.rows !== pageRows || dots !== next) {
      const moving = arrival.followEnd && !covered
      const flying = moving && !arrival.still && arrival.flightId > arrivals.flightId
      const keys = !moving || arrivals.rows === pageRows ? NO_ARRIVALS : tailArrivals(arrivals.rows, pageRows, listKeyOf, flying)
      const dotsCame = next === 'shown' && !showingDots
      setArrivals({
        rows: pageRows,
        keys,
        replies: moving && replies.length > 0 ? [...arrivals.replies, ...replies] : arrivals.replies,
        flightId: [...keys.values()].includes('send') ? arrival.flightId : arrivals.flightId,
        dots: next,
        armed: arrivals.armed + (moving && !arrival.still && (keys.size > 0 || replies.length > 0 || dotsCame) ? 1 : 0),
      })
    }
  }
  useEffect(() => {
    const spent = arrivals.replies
    if (spent.length === 0) return
    const timer = setTimeout(() => setArrivals((current) => current.replies === spent ? { ...current, replies: [] } : current), ARRIVAL_SPENT_MS)
    return () => clearTimeout(timer)
  }, [arrivals.replies])
  const last = pageRows.at(-1)
  const continuing = last?.kind === 'turn' && last.tail.at(-1)?.kind === 'reply'
  const arrivalMotion = arrival?.motion
  const slideStyle = useSlideStyle(arrivalMotion)
  // A short DM moves by the space above it instead of a scroll. Keep that
  // space on the same UI frame as the slide that absorbs its change.
  const viewport = useSharedValue(0)
  const content = useSharedValue(0)
  const keyboard = useReanimatedKeyboardAnimation()
  const topSpace = arrivalMotion?.topSpace
  useAnimatedReaction(() => {
    if (!topSpace || !content.get()) return 0
    const lift = Math.max(0, -keyboard.height.get() - keyboard.progress.get() * keyboardSink)
    return Math.max(0, viewport.get() - content.get() - contentInsetEndAdjustment.get() - lift)
  }, (space) => topSpace?.set(space))
  const alignment = useAnimatedStyle(() => ({ transform: [{ translateY: topSpace?.get() ?? 0 }] }))
  useLayoutEffect(() => {
    if (arrivalMotion === undefined || arrivals.armed === 0) return
    armArrival(arrivalMotion)
  }, [arrivalMotion, arrivals.armed])
  // The replies that were arriving when he dragged, which the list then stops following to its end.
  const draggedReplies = useRef<readonly string[] | undefined>(undefined)
  useLayoutEffect(() => {
    if (arrivalMotion === undefined) return
    for (const [key, kind] of arrivals.keys) if (kind === 'send') claimFlight(arrivalMotion, key)
  }, [arrivalMotion, arrivals.keys])
  // Spent once its motion is over, so a row the list unmounts and draws again later just appears.
  useEffect(() => {
    if (arrivals.keys.size === 0) return undefined
    const spent = arrivals.keys
    const timer = setTimeout(() => setArrivals((current) => current.keys === spent ? { ...current, keys: NO_ARRIVALS } : current), ARRIVAL_SPENT_MS)
    return () => clearTimeout(timer)
  }, [arrivals.keys])
  useBenchScroll(listRef, topInset, scrollOffset)
  // A DM's slide and every other chat's header fade follow the offset.
  const sharedValues = useMemo(() => ({ scrollOffset }), [scrollOffset])
  /**
   * What a row draws from the rows around it and from the thread as a whole. Rows keep
   * their objects across an event that did not change them, so the list would not redraw
   * a row whose neighbour, date label, marker or consulted colleague changed. This is
   * worked out per pass and kept while it says the same, and it rides in `rowContext`.
   */
  const [aroundMemory] = useState(() => createValueMemory<{
    /** By row key, so an equal map means every row keeps its own values, wherever it moved. */
    places: Map<string, { dateLabel: string | undefined; switched: ProviderSwitch | undefined; joinsAbove: boolean; joinsBelow: boolean; relayOffset: number | undefined; threadOffset: number | undefined }>
    waitingOnByTurn: Map<string, string>
    consultationMarkers: ReturnType<typeof stackedConsultationMarkers>
    exchanges: ReturnType<typeof relayExchanges>
    memoryMarks: ReturnType<typeof dmMemoryMarks> | undefined
  }>())
  const around = useMemo(() => aroundMemory.keep({
    places: new Map(pageRows.map((item, index) => {
      const dateLabel = dateLabels[index]
      const previous = pageRows[index - 1]
      const next = pageRows[index + 1]
      const switched = switches.get(item.key)
      return [item.key, {
        dateLabel,
        switched,
        joinsAbove: joinsBubbleAbove(item, previous, dateLabel, chatKind === 'dm', guestDevice),
        joinsBelow: next !== undefined && joinsBubbleAbove(next, item, dateLabels[index + 1], chatKind === 'dm', guestDevice),
        relayOffset: dateLabel === undefined && switched === undefined ? relayOffset(item, previous) : undefined,
        threadOffset: threadRoom && dateLabel === undefined && switched === undefined ? threadOffset(item, previous) : undefined,
      }]
    })),
    waitingOnByTurn,
    consultationMarkers,
    exchanges,
    memoryMarks,
  }), [aroundMemory, chatKind, consultationMarkers, dateLabels, exchanges, guestDevice, memoryMarks, pageRows, threadRoom, switches, waitingOnByTurn])
  // An isolated Session names its branch above its opening brief, which a later `/goal` brief is not.
  const isolatedBranch = chat?.kind === 'project' && chat.checkout.mode === 'worktree' ? chat.checkout.branch ?? undefined : undefined
  const opening = isolatedBranch === undefined ? undefined : rows.find((row) => row.kind === 'event' && row.event.type === 'user_message')
  const kickoffKey = opening?.kind === 'event' && opening.event.type === 'user_message' && opening.event.source === 'work_handoff' ? opening.key : undefined
  // A brief a DM bot handed the thread reads as her bubble, with her face. Through a
  // string, so a streamed frame keeps the map and the rows do not all redraw.
  const briefPairs = useMemo(() => threadRoom && project !== undefined ? rows.flatMap((row) => {
    if (row.kind !== 'event' || row.event.type !== 'user_message' || row.event.source !== 'project_thread' || row.event.threadReason !== 'brief') return []
    const botId = threadBriefBotId(workspace, project.id, messageBrief(row.event), row.event.ts)
    return botId === undefined ? [] : [`${row.key}\n${botId}`]
  }).join('\n\n') : '', [threadRoom, project, rows, workspace])
  const briefBots = useMemo(() => new Map(briefPairs === '' ? [] : briefPairs.split('\n\n').flatMap((pair) => {
    const [key = '', botId] = pair.split('\n')
    const bot = bots.find((entry) => entry.id === botId)
    return bot === undefined ? [] : [[key, bot] as const]
  })), [briefPairs, bots])
  // A side chat runs no skill, so its bubbles draw `$word` as text, as its composer does.
  const skills = chatKind === 'side' ? NO_SKILLS : workspace.skills
  /**
   * What a row draws besides its own data. The list redraws a mounted row only when its
   * item or this object changes, never because `renderItem` did, so a value a row reads
   * from the screen has to be named here to reach it: a thread reply that lands in an
   * idle chat, the connection dropping, the file listing arriving, the newest turn moving
   * on. Everything in it holds still through a streamed frame.
   */
  const rowContext = useMemo(
    () => ({ openLists, fronts, connected, links, draftActions, repoFiles, latestTurnKey, bots, around, project, userBubbleTint, otherBubbleTint, guestDevice, isolatedBranch, kickoffKey, briefBots, skills }),
    [openLists, fronts, connected, links, draftActions, repoFiles, latestTurnKey, bots, around, project, userBubbleTint, otherBubbleTint, guestDevice, isolatedBranch, kickoffKey, briefBots, skills],
  )

  const renderRow = (item: Row) => (
    <TranscriptRow
      bots={bots}
      connected={connected}
      bubbleReplies={chatKind === 'dm'}
      {...(userBubbleTint === undefined ? {} : { userBubbleTint })}
      {...(otherBubbleTint === undefined ? {} : { otherBubbleTint })}
      guestDevice={guestDevice}
      showSpeaker={!singleChat}
      quoteAuthors={chat !== null && quoteNamesAuthor(chat, threadRoom)}
      skills={skills}
      {...(threadRoom && project !== undefined ? { threadProject: project } : {})}
      pinPlan={chatKind === 'project' && !threadRoom}
      {...(isolatedBranch === undefined || item.key !== kickoffKey ? {} : { isolatedBranch })}
      {...(briefBots.has(item.key) ? { briefBot: briefBots.get(item.key) } : {})}
      joinsAbove={around.places.get(item.key)?.joinsAbove === true}
      joinsBelow={around.places.get(item.key)?.joinsBelow === true}
      latest={item.key === latestTurnKey}
      links={links}
      draftActions={draftActions}
      repoFiles={repoFiles}
      row={item}
      {...(item.kind === 'session_list' ? { listOpen: openLists.has(item.key), onOpenList } : {})}
      {...(item.kind === 'card_stack' ? { listOpen: openLists.has(item.key), onOpenStack, front: fronts.get(item.key), onFront } : {})}
      dateLabel={around.places.get(item.key)?.dateLabel}
      switched={around.places.get(item.key)?.switched}
      waitingOnBotId={item.kind === 'turn' ? around.waitingOnByTurn.get(item.turnId) : undefined}
      consultationMarker={item.kind === 'event' ? around.consultationMarkers.get(item.event.id) : undefined}
      exchange={item.kind === 'event' ? around.exchanges.get(item.event.id) ?? undefined : undefined}
      relayOffset={around.places.get(item.key)?.relayOffset}
      {...(around.places.get(item.key)?.threadOffset === undefined ? {} : { threadOffset: around.places.get(item.key)?.threadOffset })}
      onOpenRelay={onOpenRelay}
      {...(project === undefined || project.name === '' ? {} : { forwardSource: project.name })}
      onRejectWork={onRejectWork}
      onReveal={onReveal}
      {...(around.memoryMarks === undefined || item.kind !== 'turn' ? {} : { memoryChanges: around.memoryMarks.get(item.key) })}
      onOpenSubagent={onOpenSubagent}
      onOpenQuoteSource={onOpenQuoteSource}
      {...(chatKind === 'dm' || chatKind === 'group' ? { onReply } : {})}
      {...(chatKind === 'dm' ? { onReact } : {})}
      {...(isPair ? {} : { onQuoteSource })}
    />
  )

  return (
    <TimeRevealArea enabled={chatKind === 'dm'}>
    <ReplyArrivals.Provider value={arrivals.replies}>
    <Animated.View style={[{ flex: 1 }, arrivalMotion && alignment]}>
    <KeyboardAwareLegendList
      // Short chats sit at the bottom, except a Session, which reads from its brief down
      // and starts under the header. Long ones open at the end, and the end stays pinned
      // while a reply streams or a message lands, as long as the user is near it: a short
      // Session counts as at its end, so it starts following the moment it overflows.
      // Rows keep their own fold state, so they are not recycled.
      alignItemsAtEnd={chatKind !== 'dm' && (chatKind !== 'project' || threadRoom)}
      contentContainerStyle={[styles.feed, pillAtEnd && styles.feedUnderPill, { paddingTop: topInset }]}
      contentInsetEndAdjustment={contentInsetEndAdjustment}
      data={pageRows}
      // A Session list's open state lives in the screen, not in its row, so the list redraws when it changes.
      extraData={rowContext}
      estimatedItemSize={ESTIMATED_ROW}
      freeze={freeze}
      initialScrollAtEnd
      keyboardDismissMode="interactive"
      // A sheet opened from a card sits under this list in the responder tree: without
      // this the first tap on its Close only hides the keyboard and never reaches the button.
      keyboardShouldPersistTaps="handled"
      keyboardLiftBehavior="always"
      keyboardOffset={keyboardSink}
      keyExtractor={listKeyOf}
      maintainScrollAtEnd={covered || !holdsEnd ? false : { animated: false, on: { dataChange: true, footerLayout: true, itemLayout: true, layout: true } }}
      maintainScrollAtEndThreshold={0.15}
      maintainVisibleContentPosition
      ListHeaderComponent={historyOffset > 0 ? (
        <Pressable accessibilityRole="button" onPress={onShowWhole} style={{ alignSelf: 'center', padding: spacing.md }}>
          <Text style={{ color: colors.dim }}>Load earlier messages</Text>
        </Pressable>
      ) : thread.older === true ? (
        // A long thread fills in behind its newest stretch; the rest is on its way.
        <View style={{ alignSelf: 'center', padding: spacing.md }}>
          <Text style={{ color: colors.dim }}>Loading earlier messages…</Text>
        </View>
      ) : null}
      ListFooterComponent={working === undefined ? null : threadRoom
        ? <ThreadWorkingLabel status={dmStatus(working, nameOf)} />
        : !showingDots ? null : (
          <Animated.View style={continuing ? slideStyle : undefined}>
            <DmTypingDots continuing={continuing} name={nameOf(working.kind === 'turn' ? working.turn.botId : working.kind === 'consult' ? working.botId : chat?.memberIds[0] ?? 'unknown')} />
          </Animated.View>
        )}
      recycleItems={false}
      viewabilityConfig={ROW_VIEWABILITY}
      ListEmptyComponent={
        thread.hasSnapshot
          ? <View style={styles.empty}><Text style={styles.emptyTitle}>An empty conversation</Text></View>
          : <View style={styles.empty}><Text style={styles.emptyCopy}>Loading conversation…</Text></View>
      }
      onScroll={onScroll}
      onLayout={(event) => viewport.set(event.nativeEvent.layout.height)}
      onContentSizeChange={(width, height) => {
        onContentSizeChange(width, height)
        if (!arrivalMotion) return
        content.set(height)
        // A bubble that takes the dots' place removes the footer and measures the reply in
        // two passes, and the list's own scroll to the end can come after the slide's window.
        // Arm here and follow the measured end now, so the slide absorbs every pass.
        const replies = arrivals.replies
        if (replies.length > 0 && !showingDots && draggedReplies.current !== replies) {
          if (arrival?.still !== true) armArrival(arrivalMotion)
          const scrollView = listRef.current?.getNativeScrollRef() as ScrollView | undefined
          scrollView?.scrollToEnd({ animated: false })
          requestAnimationFrame(() => {
            if (draggedReplies.current !== replies) scrollView?.scrollToEnd({ animated: false })
          })
        }
      }}
      sharedValues={sharedValues}
      onScrollBeginDrag={() => {
        onScrollBeginDrag?.()
        draggedReplies.current = arrivals.replies
        if (arrivalMotion !== undefined) disarmArrival(arrivalMotion)
      }}
      ref={listRef}
      renderItem={({ item }) => (
        <RowInView>
          {arrivalMotion === undefined ? renderRow(item) : (
            <ArrivalRow arrival={arrivals.keys.get(listKeyOf(item))} motion={arrivalMotion} slideStyle={slideStyle} rowKey={listKeyOf(item)} still={arrival?.still ?? false}>
              {renderRow(item)}
            </ArrivalRow>
          )}
        </RowInView>
      )}
      scrollEventThrottle={80}
      scrollIndicatorInsets={{ top: topInset - spacing.lg }}
    />
    </Animated.View>
    </ReplyArrivals.Provider>
    </TimeRevealArea>
  )
}

function sameKeys(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((key) => b.has(key))
}

/** Where a rendered view sits on screen; undefined for a view that is not there. */
function measureInWindow(view: unknown): Promise<ScreenSpan | undefined> {
  if (!isMeasurable(view)) return Promise.resolve(undefined)
  return new Promise((resolve) => view.measureInWindow((_x, y, _width, height) => resolve({ top: y, bottom: y + height })))
}

/**
 * Where a view sits in the window, read at once. The layout is read synchronously from the
 * shadow tree; where the callback would come later, this reads nothing and the caller
 * goes without.
 */
function measureNow(view: unknown): { x: number; y: number; width: number; height: number } | undefined {
  if (!isMeasurable(view)) return undefined
  let rect: { x: number; y: number; width: number; height: number } | undefined
  view.measureInWindow((x, y, width, height) => {
    rect = { x, y, width, height }
  })
  return rect
}

function isMeasurable(view: unknown): view is Pick<View, 'measureInWindow'> {
  return typeof view === 'object' && view !== null && 'measureInWindow' in view && typeof view.measureInWindow === 'function'
}

interface TranscriptRowProps {
  row: Row
  bots: ReturnType<typeof useWorkspace>['workspace']['bots']
  latest: boolean
  links?: MarkdownLinks
  repoFiles?: string[]
  connected: boolean
  bubbleReplies: boolean
  userBubbleTint?: BubbleTint
  otherBubbleTint?: BubbleTint
  /** This phone is limited to one DM, so the guest's messages are its own and the rest are the other person's. */
  guestDevice: boolean
  showSpeaker: boolean
  quoteAuthors: boolean
  /** The skills a `$slug` he wrote may name, drawn as skill pills in his bubble. */
  skills: readonly SkillConfig[]
  threadProject?: NonNullable<ReturnType<typeof useWorkspace>['workspace']['projects'][number]>
  joinsAbove: boolean
  /** The next bubble is the same person's, so it carries the name for both. */
  joinsBelow: boolean
  onReply?: (reply: MessageReply) => void
  onReact?: (eventId: string, emoji: string | null) => void
  onQuoteSource?: (source: QuoteSelectionSource) => void
  onOpenQuoteSource: (eventId: string) => void
  draftActions: DraftActions
  dateLabel?: string
  /** This turn ran on another provider than the one before it: the line above it. */
  switched?: ProviderSwitch | undefined
  waitingOnBotId?: string
  consultationMarker?: readonly TurnConsultation[]
  /** Set when this relay marker stands for the bot's whole exchange: "N messages with". */
  exchange?: RelayExchange | undefined
  relayOffset?: number | undefined
  /** In a project thread: where this row sits against the one above, set by `threadSpacing`. */
  threadOffset?: number | undefined
  onOpenRelay: (chatId: string) => void
  /** In a Session: the project whose thread sent the user's messages on here. */
  forwardSource?: string
  onRejectWork: (chatId: string) => void
  onReveal: (rowKey: string) => void
  onOpenSubagent: (toolCallId: string) => void
  /** In a DM: the memory writes this turn's reply shows. */
  memoryChanges?: Extract<Row, { kind: 'turn' }>['memoryChanges']
  /** In a Session: a turn's plan stands at its end. */
  pinPlan: boolean
  /** In an isolated Session: the branch it works on, named above its brief. */
  isolatedBranch?: string
  /** In a project thread: the DM bot who wrote this brief, so it reads as her bubble. */
  briefBot?: BotConfig | undefined
  /** A project thread's Session list or card stack: whether it shows everything it folds away, and how it opens. */
  listOpen?: boolean
  onOpenList?: (key: string) => void
  onOpenStack?: (key: string, open: boolean) => void
  /** A card stack: the card in front, and how browsing moves it. */
  front?: StackFront | undefined
  onFront?: (key: string, front: StackFront) => void
}

const TranscriptRow = memo(function TranscriptRow(props: TranscriptRowProps) {
  const {
    row,
    bots,
    latest,
    links,
    repoFiles,
    connected,
    bubbleReplies,
    userBubbleTint,
    otherBubbleTint,
    guestDevice,
    showSpeaker,
    quoteAuthors,
    skills,
    threadProject,
    joinsAbove,
    joinsBelow,
    onReply,
    onReact,
    onQuoteSource,
    onOpenQuoteSource,
    draftActions,
    dateLabel,
    switched,
    waitingOnBotId,
    consultationMarker,
    exchange,
    relayOffset,
    threadOffset,
    onOpenRelay,
    forwardSource,
    onRejectWork,
    onReveal,
    onOpenSubagent,
    memoryChanges,
    pinPlan,
    isolatedBranch,
    briefBot,
    listOpen = false,
    onOpenList,
    onOpenStack,
    front,
    onFront,
  } = props
  // A user message draws the same wherever it sits: a row of its own, or inline in the turn it steered.
  const renderUserEvent = (eventRow: Extract<Row, { kind: 'event' }>) => {
    if (eventRow.event.type !== 'user_message') return null
    // What Manor says about this message stands under it, in his corner.
    const hints = eventRow.hints ?? []
    // Which of the two people in a shared DM wrote this, as this phone's own person sees it.
    const tint = (eventRow.event.sender?.guest === true) === guestDevice ? userBubbleTint : otherBubbleTint
    const brief = eventRow.event.source === 'project_thread' && eventRow.event.threadReason === 'brief' ? messageBrief(eventRow.event) : ''
    const message = eventRow.event.source === 'routine'
      ? <Text style={styles.note}>{eventRow.event.routineName ?? 'Routine'} started{routineLateNote(eventRow.event)}</Text>
      : eventRow.event.source === 'background_wake'
        ? <WakeNotices items={eventRow.event.wakeItems ?? []} ts={eventRow.event.ts} />
      : brief !== ''
        ? <KickoffCard bots={bots} text={brief} images={eventRow.event.images ?? []} files={eventRow.event.files ?? []} {...(briefBot === undefined ? {} : { from: briefBot })} />
      : eventRow.event.source === 'project_thread'
        // Manor's wake of the thread: `projectThreadFeed` drops it, and it never reads as his bubble.
        ? null
      : eventRow.event.source === 'work_handoff'
        ? (
          <View style={styles.kickoff}>
            {isolatedBranch === undefined ? null : (
              <View style={styles.kickoffBadge}>
                <Badge mark={<HugeiconsIcon color={colors.worktree} icon={GitBranchIcon} size={12} strokeWidth={1.7} />}>{isolatedBranch}</Badge>
              </View>
            )}
            <KickoffCard bots={bots} text={messageBrief(eventRow.event)} images={eventRow.event.images ?? []} files={eventRow.event.files ?? []} />
          </View>
        )
      : eventRow.event.source === 'bot_relay'
        ? <RelayedBotMessage bots={bots} event={eventRow.event} />
      : eventRow.confirmTasks !== undefined
        // Confirm's commit request is addressed to the lead; the user reads it as its steps.
        ? <TaskCard foldKey={`confirm:${eventRow.key}`} label="Confirm" tasks={eventRow.confirmTasks} {...(eventRow.confirmTitle === undefined ? {} : { title: eventRow.confirmTitle })} />
      : isModelOnlyMessage(eventRow.event)
        // Manor's words to the model alone, such as its report of a stopped merge: nothing for the user to read.
        ? null
      : <Bubble
          bots={bots}
          quoteAuthors={quoteAuthors}
          skills={skills}
          {...(tint === undefined ? {} : { tint })}
          {...(eventRow.event.sender === undefined || joinsBelow || hints.length > 0 ? {} : { sender: eventRow.event.sender.name })}
          dm={bubbleReplies}
          files={eventRow.event.files ?? []}
          documents={eventRow.event.documents ?? []}
          images={eventRow.event.images ?? []}
          text={eventRow.event.text}
          sourceEventId={eventRow.event.id}
          {...(onQuoteSource === undefined ? {} : { onQuoteSource })}
          {...(eventRow.event.replyTo === undefined ? {} : { replyTo: eventRow.event.replyTo })}
          {...(eventRow.event.quote === undefined ? {} : { quote: eventRow.event.quote })}
          {...(eventRow.event.quotes === undefined ? {} : { quotes: eventRow.event.quotes })}
          onOpenQuoteSource={onOpenQuoteSource}
          {...(eventRow.event.sessions === undefined ? {} : { sessions: eventRow.event.sessions, onOpenSession: onOpenRelay })}
          {...(links?.repo === undefined ? {} : { repo: links.repo })}
          {...(eventRow.event.noteQuote === undefined ? {} : { noteQuote: eventRow.event.noteQuote })}
          {...(bubbleReplies && eventRow.event.reaction?.botId !== undefined ? {
            reaction: eventRow.event.reaction,
            reactionColor: personaOf(bots, eventRow.event.reaction.botId).color,
          } : {})}
        />
    // In a project thread: the Session this message went on to. In that Session: who sent it.
    const forwards = eventRow.forwards ?? []
    const forwarded = eventRow.event.forwardedFrom === undefined ? null : (
      <Text style={styles.hint}>{forwardSource === undefined ? 'Sent from the project thread' : `Sent from ${forwardSource}`}</Text>
    )
    return hints.length === 0 && forwards.length === 0 && forwarded === null ? message : (
      <View style={styles.hinted}>
        {forwarded}
        {message}
        {hints.map((hint, index) => <Text key={index} style={styles.hint}>{hint}</Text>)}
        {forwards.map((link) => (
          <View key={link.sessionChatId} style={styles.forward}>
            <Text style={styles.forwardText}>Sent to</Text>
            <SessionChip link={link} onOpen={onOpenRelay} />
          </View>
        ))}
      </View>
    )
  }
  const renderCard = (card: WorkHandoffRow) => {
    const drawn = (
      <WorkHandoffCard
        row={card}
        bots={bots}
        onReject={onRejectWork}
        onReveal={onReveal}
        inThread={threadProject !== undefined}
      />
    )
    // A card a running Session proposed names that Session above it, like a forward's "Sent to".
    const from = proposedFromSession(card)
    return from === undefined ? drawn : (
      <View style={styles.hinted}>
        <View style={styles.fromSession}>
          <Text style={styles.forwardText}>From</Text>
          <SessionChip link={from} onOpen={onOpenRelay} />
        </View>
        {drawn}
      </View>
    )
  }
  const content = (() => {
  if (row.kind === 'pending') {
    return <Bubble bots={bots} dim dm={bubbleReplies} quoteAuthors={quoteAuthors} skills={skills} files={row.files} {...(row.documents === undefined ? {} : { documents: row.documents })} images={row.images} text={row.text} {...(row.replyTo === undefined ? {} : { replyTo: row.replyTo })} {...(row.quotes === undefined ? {} : { quotes: row.quotes })} {...(row.sessions === undefined ? {} : { sessions: row.sessions, onOpenSession: onOpenRelay })} onOpenQuoteSource={onOpenQuoteSource} />
  }
  if (row.kind === 'session_list') {
    return <SessionList row={row} open={listOpen} onShowAll={() => onOpenList?.(row.key)} onOpenChat={onOpenRelay} />
  }
  if (row.kind === 'goal_card') return <GoalCard row={row} bots={bots} connected={connected} />
  if (row.kind === 'work_thread_door') return <WorkThreadDoor row={row} onOpen={onOpenRelay} />
  if (row.kind === 'work_thread_step') return <WorkThreadStep row={row} connected={connected} />
  if (row.kind === 'work_handoff') return renderCard(row)
  if (row.kind === 'card_stack') {
    return <CardStack row={row} open={listOpen} front={front} onOpen={(open) => onOpenStack?.(row.key, open)} onFront={(next) => onFront?.(row.key, next)} renderCard={renderCard} />
  }
  if (row.kind === 'event') {
    if (row.event.type === 'user_message') return renderUserEvent(row)
    if (row.event.type === 'bot_relay') {
      // A phone limited to one bot gets this breadcrumb without who it was or a way in.
      if (row.event.pairChatId === '') {
        return (
          <View style={styles.relayColumn}>
            <Text style={styles.relayMarkerText}>{`${relayMarkerAction(row.event.phase, exchange)} another bot`}</Text>
          </View>
        )
      }
      if (consultationMarker !== undefined && exchange === undefined) {
        return (
          <ConsultedBots
            action={row.event.phase === 'received' ? 'Message from' : 'Messaged'}
            consultations={consultationMarker}
            bots={bots}
            onOpen={onOpenRelay}
          />
        )
      }
      return <RelayMarker bots={bots} event={row.event} onOpen={onOpenRelay} {...(exchange === undefined ? {} : { exchange })} />
    }
    if (row.event.projectFileWrite !== undefined) return <ProjectFileWriteCard write={row.event.projectFileWrite} projectName={threadProject?.name} />
    return <NoteLine event={row.event} />
  }
  const turn = (
    <Turn
      bots={bots}
      bubbleReplies={bubbleReplies}
      connected={connected}
      latest={latest}
      showSpeaker={showSpeaker}
      {...(threadProject === undefined ? {} : { threadProject })}
      pinPlan={pinPlan}
      draftActions={draftActions}
      links={links}
      repoFiles={repoFiles}
      turn={row}
      renderUser={renderUserEvent}
      onOpenSubagent={onOpenSubagent}
      waitingOnBotId={waitingOnBotId}
      {...(memoryChanges === undefined ? {} : { memoryChanges })}
      {...(onReply === undefined ? {} : { onReply })}
      {...(onReact === undefined ? {} : { onReact })}
      {...(onQuoteSource === undefined ? {} : { onQuoteSource })}
    />
  )
  // A project thread turn links each Session it sent the user's message on to, under its reply.
  return row.sessionLinks === undefined ? turn : (
    <View style={styles.hinted}>
      {turn}
      <View style={styles.sessionLinks}>
        {row.sessionLinks.map((link) => <SessionChip key={link.sessionChatId} link={link} onOpen={onOpenRelay} />)}
      </View>
    </View>
  )
  })()
  return (
    <View style={[styles.transcriptItem, joinsAbove ? styles.joinedItem : relayOffset !== undefined ? { marginTop: relayOffset } : threadOffset === undefined ? null : { marginTop: threadOffset }]}>
      {dateLabel === undefined ? null : <Text style={styles.dateSeparator}>{dateLabel}</Text>}
      {switched === undefined ? null : <ProviderSwitchLine {...switched} />}
      {/* In a DM a swipe to the left slides the row and shows when it was written; the time line above stays. */}
      {bubbleReplies && content !== null ? (
        <TimeRevealSlide>
          {content}
          <TimeRevealLabel time={revealTimeOf(row)} />
        </TimeRevealSlide>
      ) : content}
    </View>
  )
})

/** A centred note. */
function NoteLine({ event }: { event: Extract<ThreadEvent, { type: 'system_note' }> }) {
  return <Text style={[styles.note, event.kind === 'error' && styles.error]}>{event.text}</Text>
}

/** A Session by its title, opening it on press: under a forwarded message and under the reply that sent it. */
function SessionChip({ link, onOpen }: { link: SessionLink; onOpen: (chatId: string) => void }) {
  return (
    <Pressable
      accessibilityLabel={`Open Session ${link.title}`}
      accessibilityRole="button"
      hitSlop={6}
      onPress={() => onOpen(link.sessionChatId)}
      style={({ pressed }) => [styles.sessionChip, pressed && styles.pressed]}
    >
      <HugeiconsIcon color={colors.muted} icon={CellsIcon} size={14} strokeWidth={1.8} />
      <Text numberOfLines={1} style={styles.sessionChipText}>{link.title}</Text>
    </Pressable>
  )
}

function RelayMarker({
  event,
  exchange,
  bots,
  onOpen,
}: {
  event: Extract<Extract<Row, { kind: 'event' }>['event'], { type: 'bot_relay' }>
  exchange?: RelayExchange
  bots: BotConfig[]
  onOpen: (chatId: string) => void
}) {
  const peer = personaOf(bots, event.peerBotId)
  const action = relayMarkerAction(event.phase, exchange)
  return (
    <View style={styles.relayColumn}>
      <Pressable
        accessibilityLabel={`${action} ${peer.name}`}
        accessibilityRole="button"
        onPress={() => onOpen(event.pairChatId)}
        style={({ pressed }) => [styles.relayMarker, pressed && styles.pressed]}
      >
        <Text style={styles.relayMarkerText}>{action}</Text>
        <Blobatar color={peer.color} name={peer.name} shape={peer.avatarShape} finish={peer.avatarFinish} tone={peer.avatarTone} size={transcriptMark.face} src={peer.avatar} />
        <Text numberOfLines={1} style={[styles.relayMarkerText, styles.relayMarkerName]}>{peer.name}</Text>
      </Pressable>
    </View>
  )
}

const NO_INLINE_QUOTES: readonly InlineQuote[] = []

/** The same ten-line cut as the Mac's bubble. */
const BUBBLE_FOLD_LINES = 10
/** The transcript's reading line, which his bubble keeps outside a DM. */
const READING_LINE = 25

/** A long sent message folded behind Show more; a short one passes through untouched. */
function FoldedMessage({ clamp, lineHeight, children }: { clamp: boolean; lineHeight: number; children: ReactNode }) {
  return clamp ? <FoldedBody lineHeight={lineHeight} lines={BUBBLE_FOLD_LINES}>{children}</FoldedBody> : <>{children}</>
}

/** `tint` fills a DM bubble with the colour `dmBubbleTints` gives its writer; its chips read the same tint. A dimmed (pending) bubble stays grey so its fade cannot pull the tinted ink below AA. `dm` sets the words at the DM bubble size and lets a taller bubble soften its corner. */
function Bubble({ text, images: sent, bots, files = [], documents = [], replyTo, quote, noteQuote, quotes = NO_INLINE_QUOTES, sessions, onOpenSession, sourceEventId, onQuoteSource, onOpenQuoteSource, dim = false, tint, dm = false, quoteAuthors = false, skills, repo, reaction, reactionColor, sender }: { text: string; images: readonly EventImage[]; bots: readonly BotConfig[]; files?: readonly FileAttachment[]; documents?: readonly (EventDocument | PendingDocument)[]; replyTo?: MessageReply; quote?: MessageQuote; noteQuote?: NoteQuote; quotes?: readonly InlineQuote[]; sessions?: readonly SessionMention[]; onOpenSession?: (chatId: string) => void; sourceEventId?: string; onQuoteSource?: (source: QuoteSelectionSource) => void; onOpenQuoteSource?: (eventId: string) => void; dim?: boolean; tint?: BubbleTint; dm?: boolean; quoteAuthors?: boolean; skills: readonly SkillConfig[]
  /** The chat's repo listing, so a file path he wrote opens in Files. */
  repo?: RepoLinks
  /** The bot's reaction, a badge in its accent on the bubble's bottom right edge. */
  reaction?: MessageReaction
  reactionColor?: string
  /** In a DM two people write in: who wrote this, small under the last bubble of their run. */
  sender?: string }) {
  // A marked picture's unmarked original rides at the end for the persona; the bubble shows only the marked one.
  const originals = originalImageIndexes(sent)
  const images = originals.size === 0 ? sent : sent.filter((_, index) => !originals.has(index))
  // A message that refers to its pictures by number shows those numbers; older ones stay as they were.
  const numbered = imageRefSpans(text, images.length).length > 0
  const [openImage, setOpenImage] = useState<number | null>(null)
  const [openQuote, setOpenQuote] = useState<number | null>(null)
  const [corner, measureCorner] = useBubbleCorner()
  const hasBubble = text !== '' || files.length > 0 || documents.length > 0 || replyTo !== undefined || quote !== undefined || noteQuote !== undefined
  const wide = scrollsSideways(text)
  return (
    <BubbleTintContext.Provider value={tint}>
    <View style={[styles.userMessage, wide && styles.userMessageWide, dim && styles.pending]}>
      {/* Sent pictures sit above the bubble, as on desktop; a press opens the gallery. */}
      {hasBubble || reaction === undefined ? <Attachments alignEnd images={images} numbered={numbered} /> : (
        // A message of pictures only wears the bot's reaction on them.
        <View style={styles.userBubbleReacted}>
          <Attachments alignEnd images={images} numbered={numbered} />
          <ReactionBadge reaction={reaction} {...(reactionColor === undefined ? {} : { color: reactionColor })} />
        </View>
      )}
      {hasBubble ? (
        <View onLayout={dm ? measureCorner : undefined} style={[styles.userBubble, { borderRadius: corner }, wide && styles.userBubbleWide, tint && { backgroundColor: tint.fill }, reaction !== undefined && styles.userBubbleReacted]}>
          {sourceEventId === undefined ? null : <LandingWash eventId={sourceEventId} style={[styles.userBubbleWash, { borderRadius: corner }]} />}
          {quote === undefined ? null : <QuoteBlock bots={bots} quote={quote} showAuthor={quoteAuthors} {...(onOpenQuoteSource === undefined ? {} : { onOpen: () => onOpenQuoteSource(quote.eventId) })} />}
          {noteQuote === undefined ? null : <NoteQuoteContextChip quote={noteQuote} />}
          {replyTo === undefined ? null : <ReplyContextChip name={bots.find((bot) => bot.id === replyTo.botId)?.name ?? replyTo.botId} reply={replyTo} />}
          <Attachments documents={documents} files={files} images={[]} />
          {text === '' ? null : (
            <FoldedMessage clamp={isLongMessage(text)} lineHeight={dm ? bubbleText.lineHeight : READING_LINE}>
              <Markdown
                bots={bots}
                {...(dm ? { size: 'bubble' as const } : {})}
                {...(repo === undefined ? {} : { links: { repo } })}
                text={normalizeComposerLists(text)}
                sent={{
                  skills,
                  ...(numbered ? { imageCount: images.length, onOpenImage: setOpenImage } : {}),
                  ...(quotes.length === 0 ? {} : { quotes, onOpenQuote: setOpenQuote }),
                  ...(sessions === undefined ? {} : { sessions, ...(onOpenSession === undefined ? {} : { onOpenSession }) }),
                  ...(sourceEventId === undefined ? {} : {
                    accessibilityHint: 'Press and hold to quote text',
                    ...(onQuoteSource === undefined ? {} : { onLongPress: () => onQuoteSource({ eventId: sourceEventId, text: withSessionTitles(withQuoteExcerpts(text, quotes), sessions) }) }),
                  }),
                }}
              />
            </FoldedMessage>
          )}
          {reaction === undefined ? null : <ReactionBadge reaction={reaction} {...(reactionColor === undefined ? {} : { color: reactionColor })} />}
        </View>
      ) : null}
      {openImage === null ? null : <ImageViewer images={images} initialIndex={openImage} onClose={() => setOpenImage(null)} />}
      {quotes.length === 0 ? null : (
        <QuoteRefSheet
          bots={bots}
          quote={openQuote === null ? null : quotes[openQuote] ?? null}
          showAuthor={quoteAuthors}
          onClose={() => setOpenQuote(null)}
          {...(onOpenQuoteSource === undefined ? {} : { onOpenSource: onOpenQuoteSource })}
        />
      )}
      {/* Hung in the gap below, so a name never moves a row. */}
      {sender === undefined ? null : <Text numberOfLines={1} style={styles.sender}>{sender}</Text>}
    </View>
    </BubbleTintContext.Provider>
  )
}

const LATE_DUE = new Intl.DateTimeFormat('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })

/** A one-time routine that fired after a sleeping Mac says it is late, and for when. */
function routineLateNote(event: { ts: number; routineDueAt?: number }): string {
  return event.routineDueAt !== undefined && event.ts - event.routineDueAt > ROUTINE_LATE_AFTER_MS
    ? `, late, due ${LATE_DUE.format(new Date(event.routineDueAt))}`
    : ''
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  // 24pt between messages, tried at 32 and turned down. Only the space under the last
  // one grew, so it rests clear of the composer rather than on it.
  feed: { gap: spacing.xl, paddingHorizontal: spacing.lg, paddingBottom: FEED_END_GAP },
  // Keeps the last line clear of the pill. It holds from the start of a Session to its decision, whether the pill shows or not, so the end never moves for the pill.
  feedUnderPill: { paddingBottom: FEED_END_GAP_UNDER_PILL },
  empty: { flex: 1, minHeight: 360, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  emptyTitle: { color: colors.text, fontFamily: fonts.sans, fontSize: 20, fontWeight: '500' },
  emptyCopy: { color: colors.muted, fontFamily: fonts.sans, fontSize: 15 },
  userMessage: { maxWidth: `${SENT_BUBBLE_SHARE * 100}%`, alignSelf: 'flex-end', alignItems: 'flex-end', gap: spacing.xs + 2 },
  // A table or fenced block in a bubble that sizes to its words breaks the layout (`scrollsSideways`).
  userMessageWide: { width: `${SENT_BUBBLE_SHARE * 100}%` },
  userBubbleWide: { alignSelf: 'stretch' },
  userBubble: { maxWidth: '100%', gap: spacing.sm, ...squircle, backgroundColor: colors.userBubble, paddingHorizontal: SENT_BUBBLE_PAD.x, paddingVertical: SENT_BUBBLE_PAD.y },
  userBubbleWash: squircle,
  userBubbleReacted: { marginBottom: spacing.md },
  sender: { position: 'absolute', top: '100%', right: SENT_BUBBLE_PAD.x, marginTop: 2, color: colors.dim, fontFamily: fonts.sans, fontSize: 12, lineHeight: 16 },
  pending: { opacity: 0.55 },
  note: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13, lineHeight: 19, textAlign: 'center' },
  // The branch chip sits 10 above its brief, the room a helper's chips leave.
  kickoff: { gap: 10 },
  kickoffBadge: { flexDirection: 'row' },
  hinted: { gap: spacing.xs },
  fromSession: { alignSelf: 'flex-start', maxWidth: '86%', flexDirection: 'row', alignItems: 'center', gap: 6 },
  hint: { alignSelf: 'flex-end', maxWidth: '86%', color: colors.dim, fontFamily: fonts.sans, fontSize: 13, lineHeight: 18, textAlign: 'right' },
  forward: { alignSelf: 'flex-end', maxWidth: '86%', flexDirection: 'row', alignItems: 'center', gap: 6 },
  forwardText: { color: colors.dim, fontFamily: fonts.sans, fontSize: 13, lineHeight: 18 },
  sessionLinks: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  sessionChip: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: radius.sm, backgroundColor: colors.chip, paddingHorizontal: 6, paddingVertical: 2 },
  sessionChipText: { flexShrink: 1, color: colors.muted, fontFamily: fonts.sans, fontSize: 13, lineHeight: 18 },
  transcriptItem: { gap: spacing.xl },
  joinedItem: { marginTop: 6 - spacing.xl },
  dateSeparator: { color: colors.dim, fontFamily: fonts.sans, fontSize: transcriptMark.fontSize, lineHeight: transcriptMark.lineHeight, textAlign: 'center' },
  relayMarker: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: radius.sm, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  relayMarkerText: { color: colors.dim, fontFamily: fonts.sans, fontSize: transcriptMark.fontSize, lineHeight: transcriptMark.lineHeight },
  relayMarkerName: { flexShrink: 1 },
  relayColumn: { alignItems: 'center' },
  error: { color: colors.danger },
  fill: { flex: 1 },
  footer: { position: 'absolute', right: 0, bottom: 0, left: 0 },
  // Hangs from the top of the pill row, so it rests above the pill or, without one, just
  // above the Session bar; full width only to centre the button, touches pass through.
  jump: { position: 'absolute', top: -(JUMP_SIZE + spacing.sm), right: 0, left: 0, alignItems: 'center', zIndex: 1 },
  pill: { alignItems: 'center', paddingTop: spacing.sm, paddingBottom: spacing.sm },
  // Above the floating jump: the composer's plus and `@`/`$` menus rise over it.
  footerInner: { zIndex: 2, paddingTop: spacing.md },
  pairFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  pairNotice: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pairNoticeText: { color: colors.muted, fontFamily: fonts.sans, fontSize: 14 },
  closeChat: { borderRadius: radius.round, backgroundColor: colors.surface2, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  closeChatText: { color: colors.text, fontFamily: fonts.sans, fontSize: 14, fontWeight: '500' },
  stopChatText: { color: colors.danger, fontFamily: fonts.sans, fontSize: 14, fontWeight: '500' },
  settledBanner: { position: 'absolute', right: 0, left: 0, zIndex: 1, alignItems: 'center' },
  settledPill: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  settledText: { color: colors.muted, fontFamily: fonts.sans, fontSize: 14 },
  settledDivider: { width: StyleSheet.hairlineWidth, height: 18, backgroundColor: colors.line },
  settledAction: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  settledActionText: { color: colors.text, fontFamily: fonts.sans, fontSize: 14, fontWeight: '500' },
  floatingFallback: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 16,
    elevation: 6,
  },
  pressed: { opacity: 0.64 },
})
