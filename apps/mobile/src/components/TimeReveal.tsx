import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { Extrapolation, interpolate, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming, type SharedValue } from 'react-native-reanimated'

import { Text } from '@/components/Text'
import { PagerSwipe } from '@/components/ThreadPager'
import { rubberBand } from '@/lib/rubberBand'
import { colors, fonts, transcriptMark } from '@/theme'

/** How far the thread slides to show its times: room for "11:03 AM" with the feed's edge beside it. */
const REVEAL_WIDTH = 76
/** Sideways travel before the swipe is the reveal's; the vertical give before it is a scroll instead. */
const ACTIVE_X = 14
const FAIL_Y = 12
const HOME = { damping: 26, stiffness: 260, mass: 0.7 }
/** Under Reduce Motion the times fade out over this long instead of sliding home. */
const FADE_MS = 180

interface TimeRevealState {
  /** How far the thread is pulled to the left, 0 at rest and negative while held. */
  drag: SharedValue<number>
  still: boolean
}

const TimeRevealContext = createContext<TimeRevealState | undefined>(undefined)

/**
 * A DM's swipe to the left that shows when each message was written, the way a phone's
 * messages app does. It follows the finger 1:1 up to the times' width and gives a fifth
 * of the rest; letting go, cancelled or not, springs it home at the speed it was let go
 * with. Only a clearly sideways drag takes it, so the list still scrolls, a message keeps
 * its swipe to the right for reply and the screen edge keeps its back swipe. A sideways
 * scroller in a message (a code block, a wide table) holds it back through `PagerSwipe`.
 *
 * Under Reduce Motion nothing slides: the times fade in over the thread's right edge.
 */
export function TimeRevealArea({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const still = useReducedMotion()
  const drag = useSharedValue(0)
  const state = useMemo(() => ({ drag, still }), [drag, still])
  const pan = Gesture.Pan()
    .enabled(enabled)
    .activeOffsetX(-ACTIVE_X)
    .failOffsetX(ACTIVE_X)
    .failOffsetY([-FAIL_Y, FAIL_Y])
    .onUpdate((event) => {
      drag.set(rubberBand(Math.min(0, event.translationX), -REVEAL_WIDTH, 0, 0.2))
    })
    .onEnd((event) => {
      // The fade runs under Reduce Motion too, where Reanimated would skip it by default.
      drag.set(still ? withTiming(0, { duration: FADE_MS, reduceMotion: ReduceMotion.Never }) : withSpring(0, { ...HOME, velocity: event.velocityX }))
    })
  if (!enabled) return children
  return (
    <TimeRevealContext.Provider value={state}>
      <PagerSwipe.Provider value={pan}>
        <GestureDetector gesture={pan}>
          <View collapsable={false} style={styles.fill}>{children}</View>
        </GestureDetector>
      </PagerSwipe.Provider>
    </TimeRevealContext.Provider>
  )
}

/**
 * A row's content, which slides with the swipe. The time line above it stays outside, so
 * it holds its place in the middle.
 */
export function TimeRevealSlide({ children }: { children: ReactNode }) {
  const reveal = useContext(TimeRevealContext)
  if (reveal === undefined) return children
  return <Slide reveal={reveal}>{children}</Slide>
}

function Slide({ reveal, children }: { reveal: TimeRevealState; children: ReactNode }) {
  const { drag, still } = reveal
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: still ? 0 : drag.get() }] }))
  return <Animated.View style={style}>{children}</Animated.View>
}

/**
 * The time beside one bubble, vertically centred on it at the thread's right edge. It
 * waits just past that edge and comes in with the slide. Its parent spans the row.
 */
export function TimeRevealLabel({ time }: { time: string | undefined }) {
  const reveal = useContext(TimeRevealContext)
  if (reveal === undefined || time === undefined) return null
  return <Label reveal={reveal} time={time} />
}

/** A bubble that sits narrower than its row, given the row's width so its time can reach the edge. */
export function TimeRevealBeat({ time, children }: { time: string | undefined; children: ReactNode }) {
  const reveal = useContext(TimeRevealContext)
  if (reveal === undefined || time === undefined) return children
  return (
    <View style={styles.beat}>
      {children}
      <Label reveal={reveal} time={time} />
    </View>
  )
}

function Label({ reveal, time }: { reveal: TimeRevealState; time: string }) {
  const { drag, still } = reveal
  // Faded as well as slid: a short time would otherwise peek in past the edge at rest.
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(drag.get(), [-REVEAL_WIDTH * (still ? 0.8 : 0.5), 0], [1, 0], Extrapolation.CLAMP),
  }))
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[styles.label, still ? styles.labelStill : styles.labelSlide, style]}
    >
      <Text numberOfLines={1} style={[styles.time, still && styles.timeStill]}>{time}</Text>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  beat: { alignSelf: 'stretch' },
  label: { position: 'absolute', top: 0, bottom: 0, width: REVEAL_WIDTH, alignItems: 'flex-end', justifyContent: 'center' },
  labelSlide: { right: -REVEAL_WIDTH },
  labelStill: { right: 0 },
  time: { color: colors.dim, fontFamily: fonts.sans, fontSize: transcriptMark.fontSize, lineHeight: transcriptMark.lineHeight },
  // Over a bubble it would otherwise sit on, it carries the room's own colour.
  timeStill: { backgroundColor: colors.background, borderRadius: 6, overflow: 'hidden', paddingHorizontal: 4 },
})
