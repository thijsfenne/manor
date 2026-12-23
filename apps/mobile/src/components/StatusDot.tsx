import { SESSION_MARK_GLYPH, type SessionMark } from '@manor/client-runtime/state'
import { useEffect } from 'react'
import { StyleSheet, View, type ColorValue, type StyleProp, type ViewStyle } from 'react-native'
import Animated, { Easing, cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated'
import Svg, { Path } from 'react-native-svg'

import { useSeen } from '@/components/Seen'
import { colors } from '@/theme'

const FILL: Record<SessionMark, ColorValue> = {
  waiting: colors.warning,
  working: colors.busy,
  started: colors.background,
  failed: colors.danger,
  stopped: colors.dim,
  done: colors.ok,
  rejected: colors.dim,
}

const PULSE_MS = 1800

/** Where a Session or subagent stands, drawn over the lower right of its round face. */
export function StatusDot({ mark, edge, style }: {
  mark: SessionMark
  /** The colour of the surface behind the face, for the dot's border. */
  edge: ColorValue
  /** Its place on the face. */
  style: StyleProp<ViewStyle>
}) {
  const glyph = SESSION_MARK_GLYPH[mark]
  return (
    <View style={[styles.dot, { backgroundColor: FILL[mark], borderColor: edge }, style]}>
      {mark === 'working' ? <Pulse /> : null}
      {mark === 'started' ? <View style={styles.ring} /> : null}
      {glyph === undefined ? null : (
        <Svg fill="none" height={10} viewBox="0 0 8 8" width={10}>
          <Path d={glyph} stroke={colors.background} strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.3} />
        </Svg>
      )}
    </View>
  )
}

/** The ring that leaves the dot while the work goes. Still under Reduce Motion. */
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
  dot: { position: 'absolute', width: 14, height: 14, alignItems: 'center', justifyContent: 'center', borderRadius: 7, borderWidth: 2 },
  ring: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 5, borderWidth: 1.5, borderColor: colors.muted },
  pulse: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 5, backgroundColor: colors.busy },
})
