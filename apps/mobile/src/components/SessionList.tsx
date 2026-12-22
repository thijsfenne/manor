import CellsIcon from '@hugeicons/core-free-icons/CellsIcon'
import { HugeiconsIcon } from '@hugeicons/react-native'
import { SESSION_MARK_GLYPH, SESSION_MARK_TEXT, foldedSessions, sessionBranches, sessionEntryKey, type SessionListEntry, type SessionListRow, type SessionMark } from '@manor/client-runtime/state'
import { sessionRuntimeLabel, subscribeOffModels, type SessionRuntime } from '@manor/client-runtime/runtime-choices'
import { useEffect, useSyncExternalStore } from 'react'
import { Pressable, StyleSheet, View, useWindowDimensions, type ColorValue } from 'react-native'
import Animated, { Easing, FadeIn, LayoutAnimationConfig, ReduceMotion, cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated'
import Svg, { Path } from 'react-native-svg'

import { ProviderMark } from '@/components/ProviderMark'
import { useSeen } from '@/components/Seen'
import { Text } from '@/components/Text'
import { colors, fonts, spacing } from '@/theme'

const DOT: Record<SessionMark, ColorValue> = {
  waiting: colors.warning,
  working: colors.busy,
  started: colors.background,
  failed: colors.danger,
  stopped: colors.dim,
  done: colors.ok,
  rejected: colors.dim,
}

/** The Mac's reorder: a row whose Session moved up or down the list travels there. */
const REORDER = { duration: 280, easing: Easing.bezier(0.4, 0, 0.2, 1), reduceMotion: ReduceMotion.System }
const ROW_HEIGHT = 38
const ROW_GAP = 6
const TITLE_LINE = 17
const RUNTIME_LINE = 16
const LINE_GAP = 1
const MORE_HEIGHT = 22
/** Where the rows start when the branching line stands before them. */
const BRANCH_ROOM = 22
const JOIN = FadeIn.duration(360).reduceMotion(ReduceMotion.System)
const PULSE_MS = 1800

/**
 * The Sessions of one stretch of a project thread, the phone twin of the Mac's list: the
 * Sessions mark with a dot for where it stands, the title, and under it what the Session runs on.
 * It has no frame, time or chevron, so it never reads as a subagent's card. A tap opens the Session.
 * A proposal the user rejected stands there too, struck through and muted, with nothing to press.
 * Several stand under the title "Sessions", tied to it by one branching line.
 * Above three rows the oldest finished ones wait behind a quiet line that opens them.
 */
export function SessionList({ row, open, onShowAll, onOpenChat }: {
  row: SessionListRow
  /** Whether the finished rows it folds away show too. */
  open: boolean
  onShowAll: () => void
  onOpenChat: (chatId: string) => void
}) {
  const folded = foldedSessions(row.sessions)
  const shown = open ? row.sessions : folded.shown
  const more = open ? null : folded.more
  const several = row.sessions.length > 1
  // The user's own text size can need more than the face's room.
  const { fontScale } = useWindowDimensions()
  const line = Math.ceil(TITLE_LINE * fontScale)
  const height = Math.max(ROW_HEIGHT, line + LINE_GAP + Math.ceil(RUNTIME_LINE * fontScale))
  const moreHeight = Math.max(MORE_HEIGHT, line)
  const step = height + ROW_GAP
  const list = (
    <View style={[styles.list, several && styles.branched]}>
      {several ? (
        <Svg pointerEvents="none" fill="none" height={shown.length * step + moreHeight} style={styles.line} width={BRANCH_ROOM}>
          <Path d={sessionBranches([...shown.map((_, index) => index * step + height / 2), ...(more === null ? [] : [shown.length * step + moreHeight / 2])])} opacity={0.6} stroke={colors.dim} strokeWidth={1.25} />
        </Svg>
      ) : null}
      <View style={[styles.rows, { height: shown.length * step }]}>
        {/* The rows the list draws with are simply there; only one that joins later fades in. */}
        <LayoutAnimationConfig skipEntering>
          {shown.map((session, index) => <SessionRow key={sessionEntryKey(session)} height={height} place={index * step} session={session} onOpenChat={onOpenChat} />)}
        </LayoutAnimationConfig>
      </View>
      {more === null ? null : (
        <Pressable accessibilityRole="button" hitSlop={{ top: 4, bottom: 12, left: 8, right: 24 }} onPress={onShowAll} style={({ pressed }) => [styles.more, { height: moreHeight }, pressed && styles.pressed]}>
          <Text style={styles.moreText}>{more}</Text>
        </Pressable>
      )}
    </View>
  )
  return several ? (
    <View style={styles.titled}>
      <Text accessibilityRole="header" style={styles.heading}>Sessions</Text>
      {list}
    </View>
  ) : list
}

/**
 * Every row stands at its own height by its place in the list. A layout transition would
 * measure the row on screen instead, and keep it off by however far the transcript moved
 * around it.
 */
function SessionRow({ session, height, place, onOpenChat }: { session: SessionListEntry; height: number; place: number; onOpenChat: (chatId: string) => void }) {
  const { chatId, mark, title, runtime } = session
  const rejected = mark === 'rejected'
  const label = useRuntimeLabel(runtime)
  const top = useSharedValue(place)
  useEffect(() => {
    top.set(withTiming(place, REORDER))
  }, [place, top])
  const travel = useAnimatedStyle(() => ({ transform: [{ translateY: top.get() }] }))
  const glyph = SESSION_MARK_GLYPH[mark]
  const spoken = `${title}, ${SESSION_MARK_TEXT[mark]}`
  const content = (
    <>
      <View style={[styles.face, rejected && styles.faceRejected]}>
        <HugeiconsIcon color={rejected ? colors.dim : colors.muted} icon={CellsIcon} size={15} strokeWidth={1.7} />
        <View style={[styles.dot, { backgroundColor: DOT[mark] }]}>
          {mark === 'working' ? <Pulse /> : null}
          {mark === 'started' ? <View style={styles.ring} /> : null}
          {glyph === undefined ? null : (
            <Svg fill="none" height={10} viewBox="0 0 8 8" width={10}>
              <Path d={glyph} stroke={colors.background} strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.3} />
            </Svg>
          )}
        </View>
      </View>
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.title, rejected && styles.titleRejected]}>{title}</Text>
        {rejected ? <Text numberOfLines={1} style={styles.runtimeText}>{SESSION_MARK_TEXT[mark]}</Text> : null}
        {runtime === undefined ? null : (
          <View style={styles.runtime}>
            <ProviderMark driver={runtime.driver} size={12} />
            <Text numberOfLines={1} style={styles.runtimeText}>{label}</Text>
          </View>
        )}
      </View>
    </>
  )
  return (
    <Animated.View entering={JOIN} style={[styles.item, travel]}>
      {chatId === null ? (
        // No Session came of it, so there is nothing to press.
        <View accessible accessibilityLabel={spoken} style={[styles.row, { height }]}>{content}</View>
      ) : (
        <Pressable
          accessibilityLabel={spoken}
          accessibilityRole="button"
          {...(label === undefined ? {} : { accessibilityValue: { text: label } })}
          // The rows sit close, so the reach grows sideways and only to the next row's edge.
          hitSlop={{ top: ROW_GAP / 2, bottom: ROW_GAP / 2, left: 8, right: 24 }}
          onPress={() => onOpenChat(chatId)}
          style={({ pressed }) => [styles.row, { height }, pressed && styles.pressed]}
        >
          {content}
        </Pressable>
      )}
    </Animated.View>
  )
}

/** Redrawn when an account's own model names arrive after the thread. */
function useRuntimeLabel(runtime: SessionRuntime | undefined): string | undefined {
  const read = () => runtime === undefined ? undefined : sessionRuntimeLabel(runtime)
  return useSyncExternalStore(subscribeOffModels, read, read)
}

/** The ring that leaves the dot while a Session works. Still under Reduce Motion. */
function Pulse() {
  const still = useReducedMotion()
  const seen = useSeen()
  const travel = useSharedValue(0)
  useEffect(() => {
    if (still || !seen) return undefined
    travel.set(0)
    travel.set(withRepeat(withTiming(1, { duration: PULSE_MS, easing: Easing.out(Easing.ease) }), -1, false))
    return () => cancelAnimation(travel)
  }, [seen, still, travel])
  const style = useAnimatedStyle(() => ({ opacity: 0.55 * (1 - travel.get()), transform: [{ scale: 1 + 1.3 * travel.get() }] }))
  return still ? null : <Animated.View style={[styles.pulse, style]} />
}

const styles = StyleSheet.create({
  list: { alignSelf: 'stretch', alignItems: 'flex-start' },
  titled: { alignSelf: 'stretch', gap: spacing.xs },
  heading: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13, lineHeight: 18 },
  branched: { paddingLeft: BRANCH_ROOM },
  line: { position: 'absolute', top: 0, left: 0 },
  rows: { alignSelf: 'stretch' },
  item: { position: 'absolute', top: 0, left: 0, maxWidth: '100%' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  pressed: { opacity: 0.6 },
  face: { width: 26, height: 26, flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderRadius: 13, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface2 },
  faceRejected: { backgroundColor: 'transparent' },
  dot: { position: 'absolute', right: -4, bottom: -3, width: 14, height: 14, alignItems: 'center', justifyContent: 'center', borderRadius: 7, borderWidth: 2, borderColor: colors.background },
  ring: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 5, borderWidth: 1.5, borderColor: colors.muted },
  pulse: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 5, backgroundColor: colors.busy },
  text: { flexShrink: 1, minWidth: 0, gap: LINE_GAP },
  title: { color: colors.text, fontFamily: fonts.sans, fontSize: 13, fontWeight: '500', lineHeight: TITLE_LINE },
  titleRejected: { color: colors.muted, fontWeight: '400', textDecorationLine: 'line-through', textDecorationColor: colors.dim },
  runtime: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  runtimeText: { flexShrink: 1, color: colors.muted, fontFamily: fonts.sans, fontSize: 12, lineHeight: RUNTIME_LINE },
  more: { justifyContent: 'center' },
  moreText: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13, lineHeight: 17 },
})
