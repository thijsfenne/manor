import { turnFace, type FaceState } from '@manor/client-runtime/face-activity'
import type { DmStatus, DmWorking } from '@manor/client-runtime/turn-trace'
import { useEffect } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, { cancelAnimation, Easing, FadeOut, Keyframe, LayoutAnimationConfig, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated'

import { SENT_BUBBLE_PAD } from '@/components/bubbleShape'
import { ShimmerText } from '@/components/ShimmerText'
import { ARRIVAL_SPRING } from '@/lib/arrival'
import { useDmStatusLabel } from '@/lib/useDmStatusLabel'
import { colors, fonts, radius, spacing, squircle } from '@/theme'

/** The Mac's text swap: 150ms, eased both ways, four points of travel. */
export const SWAP_MS = 150
const swapEase = Easing.inOut(Easing.ease)
/** A builder call changes the keyframe it is called on, so each arrival is built on its own. */
const arrival = () => new Keyframe({
  0: { opacity: 0, transform: [{ translateY: 4 }] },
  100: { opacity: 1, transform: [{ translateY: 0 }], easing: swapEase },
}).duration(SWAP_MS).reduceMotion(ReduceMotion.System)
const wordsArrive = arrival()
/**
 * The same arrival once the words before it have left, for a line that centres its
 * words: two of unequal width fading through each other read as a smear, and a phone
 * has no blur to hide it.
 */
export const wordsArriveAfter = arrival().delay(SWAP_MS)
export const wordsLeave = new Keyframe({
  0: { opacity: 1, transform: [{ translateY: 0 }] },
  100: { opacity: 0, transform: [{ translateY: -4 }], easing: swapEase },
}).duration(SWAP_MS).reduceMotion(ReduceMotion.System)

/**
 * What a DM's face shows while she works: waiting on a colleague, thinking before a
 * turn has drawn anything, and otherwise whatever her turn is doing.
 */
export function dmWorkingAsk(working: DmWorking): FaceState | undefined {
  return working.kind === 'consult' ? 'waiting' : working.kind === 'turn' ? turnFace(working.turn) : 'thinking'
}

/**
 * A project thread's one sign of life: a shimmering label at the foot of the chat,
 * under the last message, from the send until the reply is whole. A project thread
 * speaks as the project and has no face, so the words stand alone. A DM says the same
 * words in its header, in place of her name (`DmIdentity`).
 */
export function ThreadWorkingLabel({ status }: { status: DmStatus }) {
  const shown = useDmStatusLabel(status)
  if (shown === undefined) return null
  return (
    <Animated.View accessibilityLabel={shown} accessible entering={wordsArrive} style={styles.indicator}>
      {/* Keyed by the words, so a new phase swaps in place. The first words arrive with the
          row itself: their own entering would lift them twice as far. */}
      <View style={styles.label}>
        <LayoutAnimationConfig skipEntering>
          <Animated.View entering={wordsArrive} exiting={wordsLeave} key={shown}>
            <ShimmerText style={styles.text} text={shown} />
          </Animated.View>
        </LayoutAnimationConfig>
      </View>
    </Animated.View>
  )
}

const DOT = 7
const DOT_BEAT_MS = 280
/** One dot starts this long after the one before it, so the three rise as a wave. */
const DOT_STAGGER_MS = 140

/**
 * A typing bubble comes in from a little under half size at its foot on the left, on the
 * arrival spring, while the rows above make room for it. Under Reduce Motion it only fades.
 */
function growIn() {
  'worklet'
  return {
    initialValues: { opacity: 0, transform: [{ scale: 0.4 }] },
    animations: {
      opacity: withTiming(1, { duration: 120, reduceMotion: ReduceMotion.Never }),
      transform: [{ scale: withSpring(1, { ...ARRIVAL_SPRING, reduceMotion: ReduceMotion.System }) }],
    },
  }
}

/** It fades where it stands, as her reply takes its place. */
const fadeOut = FadeOut.duration(120).reduceMotion(ReduceMotion.Never)

/**
 * The one thing at the foot of a DM while she works: three dots in a reply's own bubble,
 * and only while she writes that reply. What she does before it stands in the header.
 * A reply shows once it is whole, so the dots are all there is to see of the writing.
 */
export function DmTypingDots({ name }: { name: string }) {
  return (
    <Animated.View accessibilityLabel={`${name} is writing`} accessible entering={growIn} exiting={fadeOut} style={styles.typing}>
      <TypingDot index={0} />
      <TypingDot index={1} />
      <TypingDot index={2} />
    </Animated.View>
  )
}

/** One dot of the wave. Under Reduce Motion the three stand still. */
function TypingDot({ index }: { index: number }) {
  const still = useReducedMotion()
  const beat = useSharedValue(0)
  useEffect(() => {
    if (still) return undefined
    const rise = withTiming(1, { duration: DOT_BEAT_MS, easing: swapEase })
    const fall = withTiming(0, { duration: DOT_BEAT_MS, easing: swapEase })
    // The rest is as long for every dot, so the wave keeps its shape round after round.
    beat.set(withDelay(index * DOT_STAGGER_MS, withRepeat(withSequence(rise, fall, withDelay(2 * DOT_BEAT_MS, withTiming(0, { duration: 0 }))), -1)))
    return () => {
      cancelAnimation(beat)
      beat.set(0)
    }
  }, [beat, index, still])
  const dot = useAnimatedStyle(() => ({ opacity: 0.4 + 0.6 * beat.get(), transform: [{ translateY: -3 * beat.get() }] }))
  return <Animated.View style={[styles.dot, dot]} />
}

const styles = StyleSheet.create({
  // The list cancels its last row's gap, so the footer brings the feed's own gap: the
  // distance a reply keeps from the bubble above it.
  indicator: { minHeight: 32, marginTop: spacing.xl, flexDirection: 'row', alignItems: 'center' },
  label: { flex: 1, minWidth: 0, flexDirection: 'row' },
  text: { color: colors.muted, fontFamily: fonts.sans, fontSize: 16, fontWeight: '500' },
  // A reply's bubble, as tall as one line of it.
  typing: {
    alignSelf: 'flex-start',
    marginTop: spacing.xl,
    height: 25 + 2 * SENT_BUBBLE_PAD.y,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: radius.composer,
    ...squircle,
    backgroundColor: colors.bubble,
    paddingHorizontal: SENT_BUBBLE_PAD.x + 2,
    transformOrigin: 'left bottom',
  },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: colors.muted },
})
