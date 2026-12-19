import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react-native'
import { StyleSheet, type AccessibilityState } from 'react-native'
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated'

import { GlassPressable, MELT_MS } from '@/components/GlassPressable'
import { colors } from '@/theme'

interface GlassIconButtonProps {
  accessibilityLabel: string
  accessibilityState?: AccessibilityState
  icon: IconSvgElement
  onPress: () => void
  /** Header controls are 44pt. Floating transcript actions use the compact 36pt size. */
  size?: 36 | 44
  iconSize?: number
  /** Fades the icon and melts its glass, for a control that comes and goes in place; see `GlassPressable`. */
  melted?: boolean
}

/** One Liquid Glass icon control for headers, sheets and compact floating actions. */
export function GlassIconButton({
  accessibilityLabel,
  accessibilityState,
  icon,
  onPress,
  size = 44,
  iconSize,
  melted,
}: GlassIconButtonProps) {
  const resolvedIconSize = iconSize ?? (size === 36 ? 20 : 22)
  const fade = useAnimatedStyle(() => ({ opacity: withTiming(melted === true ? 0 : 1, { duration: MELT_MS }) }))
  return (
    <GlassPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityState}
      fill
      hitSlop={6}
      {...(melted === undefined ? {} : { melted })}
      onPress={onPress}
      radius={size / 2}
      style={{ width: size, height: size }}
    >
      <Animated.View style={[styles.content, fade]}>
        <HugeiconsIcon color={colors.text} icon={icon} size={resolvedIconSize} strokeWidth={1.8} />
      </Animated.View>
    </GlassPressable>
  )
}

const styles = StyleSheet.create({
  content: { flex: 1, alignItems: 'center', justifyContent: 'center' },
})
