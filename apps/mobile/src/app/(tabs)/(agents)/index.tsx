import BotIcon from '@hugeicons/core-free-icons/BotIcon'
import { EmptyState } from '@/components/EmptyState'
import type { AgentConfig } from '@manor/contracts'
import { chatList, chatListPins, sameStructure, type ChatListRow } from '@manor/client-runtime/state'
import { Redirect, router, useFocusEffect, useIsFocused } from 'expo-router'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'

import { AgentStack } from '@/components/AgentStack'
import { ConnectGate } from '@/components/ConnectGate'
import { ScrimFlatList } from '@/components/EdgeScrim'
import { Blobatar } from '@/components/Blobatar'
import { RoleBadge } from '@/components/RoleBadge'
import { ItemInView, ROW_VIEWABILITY } from '@/components/RowInView'
import { SectionScaffold } from '@/components/SectionScaffold'
import { UsageButton } from '@/components/UsageButton'
import { Text } from '@/components/Text'
import { listFace } from '@manor/client-runtime/face-activity'
import { createRowsInView } from '@/lib/rowsInView'
import { relativeTime } from '@/lib/time'
import { useFaceState } from '@/lib/useFaceState'
import { useWorkspaceActions, useWorkspaceCreated, useWorkspaceListed, useWorkspaceSelector, useWorkspaceStatus } from '@/providers/WorkspaceProvider'
import { benchMark } from '@/lib/bench'
import { colors, fonts, radius, spacing, squircle } from '@/theme'

const newRequestId = () => `mobile-dm-${Date.now()}-${Math.random().toString(36).slice(2)}`

/** The faces column, so a group's cluster and a DM's portrait start their text at the same x. */
const FACE_WIDTH = 56
const CHIEF_FACE_SIZE = 96
/** Small enough that two pinned personas share one row. */
const PINNED_FACE_SIZE = 72

/** The pinned personas are the list's first item rather than its header, so the list says when they scroll off screen. */
const PINNED = 'pinned'

export default function DirectScreen() {
  return <ConnectGate><DirectOrLimited /></ConnectGate>
}

/** A phone limited to one agent has no list: it opens her DM and stays there. */
function DirectOrLimited() {
  const scope = useWorkspaceSelector((workspace) => workspace.deviceScope)
  if (scope !== null) return <Redirect href={{ pathname: '/chat/[id]', params: { id: scope.chatId } }} />
  return <SectionScaffold title="Agents" trailing={<UsageButton />}><DirectList /></SectionScaffold>
}

/**
 * The messaging inbox: the chief of staff is the fixed way into the house, while
 * every other DM and group keeps the recency order supplied by chatList. A persona
 * with no DM yet is still a row; tapping her creates it before navigating.
 */
function DirectList() {
  const listed = useWorkspaceListed()
  const status = useWorkspaceStatus()
  const hasDirectory = useWorkspaceSelector((workspace) => workspace.hasDirectory)
  const { openChat, prefetchChat, createChat, clearCreatedChat } = useWorkspaceActions()
  const { createdChat } = useWorkspaceCreated()
  const notice = useWorkspaceSelector((workspace) => workspace.notice)
  const agents = listed.agents
  const agentById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents])
  const rows = useMemo(() => chatList(listed), [listed])
  // The personas pinned to the top on the Mac, at most two, chief first.
  const heads = useMemo(() => chatListPins(agents).flatMap((agent) => {
    const row = rows.find((candidate) => candidate.kind === 'dm' && candidate.agentId === agent.id)
    return row === undefined ? [] : [{ agent, row }]
  }), [agents, rows])
  const conversationRows = useMemo(() => {
    const headKeys = new Set(heads.map((head) => head.row.key))
    return rows.filter((row) => !headKeys.has(row.key) && row.chat?.kind !== 'pair')
  }, [heads, rows])
  const items = useMemo(() => [...(heads.length === 0 ? [] : [PINNED] as const), ...conversationRows], [conversationRows, heads.length])
  const [rowsInView] = useState(createRowsInView)
  const hasRows = conversationRows.length > 0
  useEffect(() => {
    if (hasRows) benchMark('list')
  }, [hasRows])
  // A list under an open chat stays mounted; its faces rest there rather than play to nobody.
  const focused = useIsFocused()
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // A pending creation settles in the render that sees the server's answer: a
  // notice becomes the error, a dropped connection fails it. The confirmed chat is
  // kept as state rather than derived, because a value the adjustment itself nulls
  // never reaches the commit, and only committed state can feed the navigation
  // effect.
  const [confirmedChatId, setConfirmedChatId] = useState<string | null>(null)
  if (
    createdChat !== null &&
    pending !== null &&
    createdChat.requestId === pending &&
    confirmedChatId !== createdChat.chatId
  ) {
    setConfirmedChatId(createdChat.chatId)
    setPending(null)
  }
  if (pending !== null && notice?.requestId === pending) {
    setError(notice.text)
    setPending(null)
  }
  if (pending !== null && status !== 'live') {
    setError('The connection dropped before Manor confirmed the chat.')
    setPending(null)
  }

  useFocusEffect(
    useCallback(
      () => () => {
        setPending(null)
        setConfirmedChatId(null)
        clearCreatedChat()
      },
      [clearCreatedChat],
    ),
  )

  useEffect(() => {
    if (confirmedChatId === null) return
    clearCreatedChat()
    openChat(confirmedChatId)
    router.push({ pathname: '/chat/[id]', params: { id: confirmedChatId } })
  }, [clearCreatedChat, confirmedChatId, openChat])

  const prefetch = useCallback((row: ChatListRow) => {
    if (row.chat !== null) prefetchChat(row.chat.id)
  }, [prefetchChat])

  const enter = useCallback((row: ChatListRow) => {
    if (row.chat !== null) {
      openChat(row.chat.id)
      router.push({ pathname: '/chat/[id]', params: { id: row.chat.id } })
      return
    }
    if (row.agentId === null || status !== 'live' || pending !== null) return
    const requestId = newRequestId()
    setError(null)
    if (createChat({ kind: 'dm', agentId: row.agentId }, { text: '', images: [] }, {}, requestId)) setPending(requestId)
    else setError('Manor could not send the request to your Mac.')
  }, [createChat, openChat, pending, status])

  return (
    <ScrimFlatList
      contentContainerStyle={[styles.list, conversationRows.length === 0 && styles.fill]}
      data={items}
      extraData={focused}
      keyExtractor={(item) => (item === PINNED ? PINNED : item.key)}
      ListEmptyComponent={hasDirectory
        ? <EmptyState icon={BotIcon} title="No agents yet" body="Add one under Agents on your Mac." />
        : <EmptyState icon={BotIcon} title={status === 'offline' ? 'No connection to your Mac' : status === 'connecting' ? 'Connecting to your Mac' : 'Loading agents'} body={status === 'offline' ? 'Open Manor on your Mac.' : undefined} />}
      ListHeaderComponent={error === null ? null : <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      onViewableItemsChanged={rowsInView.onViewableItemsChanged}
      renderItem={({ item, index }) => (
        <ItemInView index={index} rows={rowsInView}>
          {item === PINNED ? (
            <View style={styles.heads}>
              {heads.map(({ agent, row }) => (
                <HeadCard
                  key={row.key}
                  agent={agent}
                  compact={heads.length > 1}
                  focused={focused}
                  disabled={pending !== null && row.chat === null}
                  onEnter={enter}
                  onPrefetch={prefetch}
                  row={row}
                />
              ))}
            </View>
          ) : (
            <ConversationRow
              agent={item.agentId === null ? undefined : agentById.get(item.agentId)}
              disabled={pending !== null && item.chat === null}
              focused={focused}
              onEnter={enter}
              onPrefetch={prefetch}
              row={item}
              roster={agents}
              time={item.lastMessageAt === null ? null : relativeTime(item.lastMessageAt)}
            />
          )}
        </ItemInView>
      )}
      viewabilityConfig={ROW_VIEWABILITY}
    />
  )
}

/**
 * Her turn is running and nothing is blocking it. A question of hers that is open
 * keeps the turn running, but a face thinking out loud over a row that says "Waiting"
 * says the opposite of what the row says; waiting is the user's move, not the persona's.
 */
const busy = (row: ChatListRow) => row.running && !row.waiting

/**
 * Her face in the list. It shows what her turn is doing while it runs, or only that she
 * works when the phone does not know, and blinks at rest.
 */
function RowFace({ row, agent, size, focused }: { row: ChatListRow; agent: AgentConfig; size: number; focused: boolean }) {
  const working = focused && busy(row)
  const chatId = working ? row.chat?.id : undefined
  const asked = useWorkspaceSelector((workspace) => (chatId === undefined ? undefined : listFace(workspace.threads[chatId])))
  const face = useFaceState(asked, undefined, working)
  return (
    <Blobatar
      animate={working ? true : 'blink'}
      color={agent.color}
      face={face}
      finish={agent.avatarFinish}
      name={agent.name}
      shape={agent.avatarShape}
      size={size}
      src={agent.avatar}
      tone={agent.avatarTone}
      working={working}
    />
  )
}

/**
 * A persona pinned above the list, usually the chief of staff. The list is built again on
 * every change in any chat, so this and every row below compare what they show.
 */
const HeadCard = memo(function HeadCard({ row, agent, compact, disabled, focused, onEnter, onPrefetch }: { row: ChatListRow; agent: AgentConfig; compact: boolean; disabled: boolean; focused: boolean; onEnter: (row: ChatListRow) => void; onPrefetch: (row: ChatListRow) => void }) {
  return (
    <Pressable
      accessibilityLabel={`Open conversation with ${agent.name}`}
      accessibilityRole="button"
      disabled={disabled}
      onPressIn={() => onPrefetch(row)}
      onPress={() => onEnter(row)}
      style={({ pressed }) => [styles.chief, compact && styles.chiefCompact, pressed && styles.chiefPressed, disabled && styles.disabled]}
    >
      <RowFace agent={agent} focused={focused} row={row} size={compact ? PINNED_FACE_SIZE : CHIEF_FACE_SIZE} />
      <View style={styles.chiefNameRow}>
        <View style={styles.chiefNameInner}>
          <Text numberOfLines={1} style={styles.chiefName}>{agent.name}</Text>
          {row.waiting || row.running || row.unread ? (
            <View style={[styles.activityDot, row.waiting ? styles.waitingDot : styles.busyDot]} />
          ) : null}
        </View>
      </View>
      {/* Her role under her name, as the Mac's chief wears it. Her fixed place says she
          is the way in, not what she does, and every other row in the list says both. */}
      <View style={styles.chiefRole}>
        <RoleBadge label={roleLabel(agent)} />
      </View>
    </Pressable>
  )
}, sameStructure)

const ConversationRow = memo(function ConversationRow({
  row,
  agent,
  roster,
  time,
  disabled,
  focused,
  onEnter,
  onPrefetch,
}: {
  row: ChatListRow
  agent: AgentConfig | undefined
  roster: AgentConfig[]
  /** Its age in words, worked out by the list: a row that keeps still would not age. */
  time: string | null
  disabled: boolean
  focused: boolean
  onEnter: (row: ChatListRow) => void
  onPrefetch: (row: ChatListRow) => void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPressIn={() => onPrefetch(row)}
      onPress={() => onEnter(row)}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed, disabled && styles.disabled]}
    >
      <View style={styles.face}>
        {agent === undefined ? (
          <AgentStack agentIds={row.agentIds} agents={roster} alive footprint={FACE_WIDTH} size={40} />
        ) : (
          <RowFace agent={agent} focused={focused} row={row} size={FACE_WIDTH} />
        )}
      </View>
      <View style={styles.copy}>
        <View style={styles.titleRow}>
          <Text numberOfLines={1} style={styles.title}>{row.title}</Text>
          <RoleBadge label={row.kind === 'pair' ? 'View only' : agent === undefined ? 'Group' : roleLabel(agent)} />
        </View>
        <Text numberOfLines={1} style={styles.preview}>
          {row.chat === null ? 'No conversation yet.' : row.preview || 'Nothing said yet.'}
        </Text>
      </View>
      <RowMeta row={row} time={time} />
    </Pressable>
  )
}, sameStructure)

/** Her role, or the nearest true answer when she has none written down. */
const roleLabel = (agent: AgentConfig) => agent.role || (agent.isCos ? 'Default agent' : agent.driver)

function RowMeta({ row, time }: { row: ChatListRow; time: string | null }) {
  return (
    <View style={styles.meta}>
      {row.waiting ? (
        <Text style={styles.waiting}>Waiting</Text>
      ) : row.running ? (
        <Text style={styles.running}>Working</Text>
      ) : time === null ? null : (
        <Text style={styles.time}>{time}</Text>
      )}
      {row.unread ? <View style={styles.unreadDot} /> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  list: { width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: spacing.md, paddingBottom: 48 },
  fill: { flexGrow: 1 },
  chief: {
    alignSelf: 'center',
    alignItems: 'center',
    gap: 0,
    marginBottom: spacing.lg,
    borderRadius: radius.lg,
    ...squircle,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.sm,
  },
  heads: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm },
  chiefCompact: { flex: 1, minWidth: 0, alignSelf: 'auto' },
  chiefPressed: { opacity: 0.68 },
  // The dot hangs outside the name's flow so the name stays centred; the padding is its room on both sides.
  chiefNameRow: { maxWidth: 240, flexDirection: 'row', justifyContent: 'center', paddingHorizontal: 14 },
  chiefNameInner: { flexShrink: 1, minWidth: 0, justifyContent: 'center' },
  chiefRole: { maxWidth: 240, marginTop: 4, flexDirection: 'row', justifyContent: 'center' },
  chiefName: { flexShrink: 1, color: colors.muted, fontFamily: fonts.sans, fontSize: 18, fontWeight: '500' },
  activityDot: { position: 'absolute', left: '100%', top: '50%', marginLeft: 6, marginTop: -4, width: 8, height: 8, borderRadius: radius.round },
  busyDot: { backgroundColor: colors.busy },
  waitingDot: { backgroundColor: colors.warning },
  row: { minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderRadius: radius.md, ...squircle, marginBottom: spacing.sm, paddingHorizontal: spacing.xs, paddingVertical: spacing.sm },
  rowPressed: { backgroundColor: colors.surface2 },
  disabled: { opacity: 0.38 },
  face: { width: FACE_WIDTH, flexShrink: 0, alignItems: 'center' },
  copy: { flex: 1, minWidth: 0, gap: 6 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flexShrink: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 18, fontWeight: '500' },
  preview: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13 },
  meta: { flexShrink: 0, minHeight: 44, alignItems: 'flex-end', justifyContent: 'space-between', paddingVertical: 1 },
  time: { color: colors.dim, fontFamily: fonts.sans, fontSize: 12 },
  waiting: { color: colors.warning, fontFamily: fonts.sans, fontSize: 12, fontWeight: '500' },
  running: { color: colors.busy, fontFamily: fonts.sans, fontSize: 12, fontWeight: '500' },
  unreadDot: { width: 7, height: 7, borderRadius: radius.round, backgroundColor: colors.busy },
  error: { color: colors.danger, fontFamily: fonts.sans, fontSize: 13, lineHeight: 18, paddingHorizontal: spacing.md, paddingTop: spacing.md },
})
