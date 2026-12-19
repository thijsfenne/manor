import { useState, type ReactNode } from 'react'
import { StyleSheet, TouchableWithoutFeedback, View, type AccessibilityRole, type AccessibilityState, type ColorValue, type StyleProp, type ViewStyle } from 'react-native'
import { useReducedMotion } from 'react-native-reanimated'

import { GlassSurface, LIQUID_GLASS_AVAILABLE } from '@/components/GlassSurface'

interface GlassPressableProps {
  accessibilityHint?: string
  accessibilityLabel: string
  accessibilityRole?: AccessibilityRole
  accessibilityState?: AccessibilityState
  children: ReactNode
  disabled?: boolean
  /**
   * Cover a surface that was given a size, so the whole of it takes the touch. Omit
   * for a pill, which is as wide as what it says. Stated as a percentage on purpose:
   * `flex: 1` here carries a zero basis, which leaves the surface no content to
   * measure, and a control that reports no height gets whatever its parent has left.
   */
  fill?: boolean
  fallbackColor?: ColorValue
  fallbackStyle?: StyleProp<ViewStyle>
  /**
   * For a control that comes and goes in place: the material melts away and back, since an
   * opacity would turn it flat for good. The caller fades what it says and stops its touches.
   */
  melted?: boolean
  hitSlop?: number
  onPress: () => void
  radius?: number
  style?: StyleProp<ViewStyle>
  tintColor?: string
}

/** How long a control takes to melt away or come back, for what fades along with it. */
export const MELT_MS = 180

/** A native interactive glass surface with one shared touch and fallback treatment. */
export function GlassPressable({
  accessibilityHint,
  accessibilityLabel,
  accessibilityRole = 'button',
  accessibilityState,
  children,
  disabled = false,
  fill = false,
  fallbackColor,
  fallbackStyle,
  melted,
  hitSlop,
  onPress,
  radius = 999,
  style,
  tintColor,
}: GlassPressableProps) {
  const [pressed, setPressed] = useState(false)
  const still = useReducedMotion()

  return (
    // TouchableWithoutFeedback adds Pressability to its one child without adding
    // a native wrapper. GlassSurface forwards those responder/accessibility props
    // to GlassView, so SDK 57's interactive material owns the hold and morph.
    <TouchableWithoutFeedback
      accessibilityHint={accessibilityHint}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={accessibilityRole}
      accessibilityState={accessibilityState}
      disabled={disabled}
      hitSlop={hitSlop}
      onPress={onPress}
      {...(LIQUID_GLASS_AVAILABLE ? {} : {
        onPressIn: () => setPressed(true),
        onPressOut: () => setPressed(false),
      })}
    >
      <GlassSurface
        {...(fallbackColor === undefined ? {} : { fallbackColor })}
        {...(fallbackStyle === undefined ? {} : { fallbackStyle })}
        {...(melted === undefined ? {} : { glassStyle: { style: melted ? 'none' : 'regular', animate: !still, animationDuration: MELT_MS / 1000 } })}
        interactive={!disabled}
        radius={radius}
        style={[style, !LIQUID_GLASS_AVAILABLE && pressed && styles.pressed, !LIQUID_GLASS_AVAILABLE && melted === true && styles.gone]}
        {...(tintColor === undefined ? {} : { tintColor })}
      >
        {/*
          Decorative: the hit target is the surface itself, so nothing here competes
          with it. Being unavailable dims what the control says and never the material
          it is made of, which fades to nothing under an opacity.
        */}
        <View pointerEvents="none" style={[fill && styles.fill, disabled && styles.disabled]}>{children}</View>
      </GlassSurface>
    </TouchableWithoutFeedback>
  )
}

const styles = StyleSheet.create({
  fill: { width: '100%', height: '100%' },
  pressed: { opacity: 0.64 },
  gone: { opacity: 0 },
  disabled: { opacity: 0.4 },
})
