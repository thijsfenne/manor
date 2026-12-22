import CellsIcon from '@hugeicons/core-free-icons/CellsIcon'
import { HugeiconsIcon } from '@hugeicons/react-native'
import { SESSION_MARK_GLYPH, SESSION_MARK_TEXT, foldedSessions, type SessionListEntry, type SessionListRow, type SessionMark } from '@manor/client-runtime/state'
import { useEffect } from 'react'
import { Pressable, StyleSheet, View, useWindowDimensions, type ColorValue } from 'react-native'
import Animated, { Easing, FadeIn, LayoutAnimationConfig, ReduceMotion, cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated'
import Svg, { Path } from 'react-native-svg'

import { useSeen } from '@/components/Seen'
import { Text } from '@/components/Text'
import { colors, fonts } from '@/theme'

const DOT: Record<SessionMark, ColorValue> = {
  waiting: colors.warning,
  working: colors.busy,
  started: colors.background,
  failed: colors.danger,
  stopped: colors.dim,
  done: colors.ok,
}

/** The Mac's reorder: a row whose Session moved up or down the list travels there. */
const REORDER = { duration: 280, easing: Easing.bezier(0.4, 0, 0.2, 1), reduceMotion: ReduceMotion.System }
const ROW_HEIGHT = 30
const ROW_GAP = 2
const TITLE_LINE = 17
const JOIN = FadeIn.duration(360).reduceMotion(ReduceMotion.System)
const PULSE_MS = 1800

/**
 * The Sessions of one stretch of a project thread, the phone twin of the Mac's list: the
 * Sessions mark with a dot for where it stands, and the title. A tap opens the Session.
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
  // The user's own text size can need more than the face's room.
  const height = Math.max(ROW_HEIGHT, Math.ceil(TITLE_LINE * useWindowDimensions().fontScale))
  const step = height + ROW_GAP
  return (
    <View style={styles.list}>
      <View style={[styles.rows, { height: shown.length * step }]}>
        {/* The rows the list draws with are simply there; only one that joins later fades in. */}
        <LayoutAnimationConfig skipEntering>
          {shown.map((session, index) => <SessionRow key={session.chatId} height={height} place={index * step} session={session} onOpen={() => onOpenChat(session.chatId)} />)}
        </LayoutAnimationConfig>
      </View>
      {open || folded.more === 0 ? null : (
        <Pressable accessibilityRole="button" hitSlop={{ top: 4, bottom: 12, left: 8, right: 24 }} onPress={onShowAll} style={({ pressed }) => [styles.more, pressed && styles.pressed]}>
          <Text style={styles.moreText}>{folded.more} more done</Text>
        </Pressable>
      )}
    </View>
  )
}

/**
 * Every row stands at its own height by its place in the list. A layout transition would
 * measure the row on screen instead, and keep it off by however far the transcript moved
 * around it.
 */
function SessionRow({ session, height, place, onOpen }: { session: SessionListEntry; height: number; place: number; onOpen: () => void }) {
  const { mark, title } = session
  const top = useSharedValue(place)
  useEffect(() => {
    top.set(withTiming(place, REORDER))
  }, [place, top])
  const travel = useAnimatedStyle(() => ({ transform: [{ translateY: top.get() }] }))
  const glyph = SESSION_MARK_GLYPH[mark]
  return (
    <Animated.View entering={JOIN} style={[styles.item, travel]}>
      <Pressable
        accessibilityLabel={`${title}, ${SESSION_MARK_TEXT[mark]}`}
        accessibilityRole="button"
        // The rows sit close, so the reach grows sideways and only to the next row's edge.
        hitSlop={{ top: 1, bottom: 1, left: 8, right: 24 }}
        onPress={onOpen}
        style={({ pressed }) => [styles.row, { height }, pressed && styles.pressed]}
      >
        <View style={styles.face}>
          <HugeiconsIcon color={colors.muted} icon={CellsIcon} size={15} strokeWidth={1.7} />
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
        <Text numberOfLines={1} style={styles.title}>{title}</Text>
      </Pressable>
    </Animated.View>
  )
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
  rows: { alignSelf: 'stretch' },
  item: { position: 'absolute', top: 0, left: 0, maxWidth: '100%' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  pressed: { opacity: 0.6 },
  face: { width: 26, height: 26, flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderRadius: 13, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface2 },
  dot: { position: 'absolute', right: -4, bottom: -3, width: 14, height: 14, alignItems: 'center', justifyContent: 'center', borderRadius: 7, borderWidth: 2, borderColor: colors.background },
  ring: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 5, borderWidth: 1.5, borderColor: colors.muted },
  pulse: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 5, backgroundColor: colors.busy },
  title: { flexShrink: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 13, fontWeight: '500', lineHeight: TITLE_LINE },
  // Under the titles: the face's 26 and the row's gap.
  more: { minHeight: 22, marginLeft: 36, justifyContent: 'center' },
  moreText: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13, lineHeight: 17 },
})
