import BotIcon from '@hugeicons/core-free-icons/BotIcon'
import { EmptyState } from '@/components/EmptyState'
import type { AgentConfig } from '@manor/contracts'
import { chatList, chatListPins, type ChatListRow } from '@manor/client-runtime/state'
import { Redirect, router, useFocusEffect, useIsFocused } from 'expo-router'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'

import { AgentStack } from '@/components/AgentStack'
import { ConnectGate } from '@/components/ConnectGate'
import { ScrimFlatList } from '@/components/EdgeScrim'
import { Blobatar } from '@/components/Blobatar'
import { RoleBadge } from '@/components/RoleBadge'
import { SectionScaffold } from '@/components/SectionScaffold'
import { UsageButton } from '@/components/UsageButton'
import { Text } from '@/components/Text'
import { relativeTime } from '@/lib/time'
import { useWorkspaceActions, useWorkspaceCreated, useWorkspaceListed, useWorkspaceSelector, useWorkspaceStatus } from '@/providers/WorkspaceProvider'
import { benchMark } from '@/lib/bench'
import { colors, fonts, radius, spacing, squircle } from '@/theme'

const newRequestId = () => `mobile-dm-${Date.now()}-${Math.random().toString(36).slice(2)}`

/** The faces column, so a group's cluster and a DM's portrait start their text at the same x. */
const FACE_WIDTH = 56
const CHIEF_FACE_SIZE = 96
/** Small enough that two pinned personas share one row. */
const PINNED_FACE_SIZE = 72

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
  const { openChat, createChat, clearCreatedChat } = useWorkspaceActions()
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
      data={conversationRows}
      extraData={focused}
      keyExtractor={(row) => row.key}
      ListEmptyComponent={heads.length === 0 ? <EmptyState icon={BotIcon} title="No one to talk to yet" body="Agents show up once your Mac sends them over." /> : null}
      ListHeaderComponent={(
        <View>
          {error === null ? null : <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
          {heads.length === 0 ? null : (
            <View style={styles.heads}>
              {heads.map(({ agent, row }) => (
                <HeadCard
                  key={row.key}
                  agent={agent}
                  compact={heads.length > 1}
                  focused={focused}
                  disabled={pending !== null && row.chat === null}
                  onEnter={enter}
                  row={row}
                />
              ))}
            </View>
          )}
        </View>
      )}
      renderItem={({ item }) => {
        const agent = item.agentId === null ? undefined : agentById.get(item.agentId)
        return (
          <ConversationRow
            agent={agent}
            disabled={pending !== null && item.chat === null}
            focused={focused}
            onEnter={enter}
            row={item}
            roster={agents}
          />
        )
      }}
    />
  )
}

/**
 * Her turn is running and nothing is blocking it. A question of hers that is open
 * keeps the turn running, but a face thinking out loud over a row that says "Waiting"
 * says the opposite of what the row says; waiting is the user's move, not the persona's.
 */
const busy = (row: ChatListRow) => row.running && !row.waiting

/** A persona pinned above the list, usually the chief of staff. */
const HeadCard = memo(function HeadCard({ row, agent, compact, disabled, focused, onEnter }: { row: ChatListRow; agent: AgentConfig; compact: boolean; disabled: boolean; focused: boolean; onEnter: (row: ChatListRow) => void }) {
  const working = focused && busy(row)
  return (
    <Pressable
      accessibilityLabel={`Open conversation with ${agent.name}`}
      accessibilityRole="button"
      disabled={disabled}
      onPress={() => onEnter(row)}
      style={({ pressed }) => [styles.chief, compact && styles.chiefCompact, pressed && styles.chiefPressed, disabled && styles.disabled]}
    >
      {/* The face plays the working loop while her turn runs and blinks at rest. */}
      <Blobatar
        animate={working ? true : 'blink'}
        color={agent.color}
        name={agent.name}
        shape={agent.avatarShape}
        finish={agent.avatarFinish}
        tone={agent.avatarTone}
        size={compact ? PINNED_FACE_SIZE : CHIEF_FACE_SIZE}
        src={agent.avatar}
        working={working}
      />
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
})

const ConversationRow = memo(function ConversationRow({
  row,
  agent,
  roster,
  disabled,
  focused,
  onEnter,
}: {
  row: ChatListRow
  agent: AgentConfig | undefined
  roster: AgentConfig[]
  disabled: boolean
  focused: boolean
  onEnter: (row: ChatListRow) => void
}) {
  const working = focused && busy(row)
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={() => onEnter(row)}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed, disabled && styles.disabled]}
    >
      <View style={styles.face}>
        {agent === undefined ? (
          <AgentStack agentIds={row.agentIds} agents={roster} alive footprint={FACE_WIDTH} size={40} />
        ) : (
          // Every face in the list blinks; one whose turn runs plays the working loop instead.
          <Blobatar
            animate={working ? true : 'blink'}
            color={agent.color}
            name={agent.name}
            shape={agent.avatarShape}
            finish={agent.avatarFinish}
            tone={agent.avatarTone}
            size={FACE_WIDTH}
            src={agent.avatar}
            working={working}
          />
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
      <RowMeta row={row} />
    </Pressable>
  )
})

/** Her role, or the nearest true answer when she has none written down. */
const roleLabel = (agent: AgentConfig) => agent.role || (agent.isCos ? 'Default agent' : agent.driver)

function RowMeta({ row }: { row: ChatListRow }) {
  return (
    <View style={styles.meta}>
      {row.waiting ? (
        <Text style={styles.waiting}>Waiting</Text>
      ) : row.running ? (
        <Text style={styles.running}>Working</Text>
      ) : row.lastMessageAt === null ? null : (
        <Text style={styles.time}>{relativeTime(row.lastMessageAt)}</Text>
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
