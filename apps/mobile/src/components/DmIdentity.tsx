import type { AgentConfig } from '@manor/contracts'
import { Pressable, StyleSheet, View } from 'react-native'
import Animated, { useAnimatedStyle, useReducedMotion, type SharedValue } from 'react-native-reanimated'

import { Blobatar } from '@/components/Blobatar'
import { GlassSurface, LIQUID_GLASS_AVAILABLE } from '@/components/GlassSurface'
import { Text } from '@/components/Text'
import { colors, fonts } from '@/theme'

/** The face at the top of a DM and of her overview. */
const FACE = 80
/** The name's line rides up over the face's chin by this much. */
const CHIN = 18
const PILL_HEIGHT = 30
const PILL_PAD = 12
/** How far the name sinks once its pill has gone, clear of the face. */
const NAME_DROP = 16
const NAME_LINE = 20
const ROLE_LINE = 16
/** Her role starts where the sunken name's line ends, so the name sits closer to it than to the face. */
const ROLE_TOP = NAME_DROP - (PILL_HEIGHT - NAME_LINE) / 2
/** Room for her role under the name; a longer one truncates. */
const ROLE_WIDTH = 200

/** How far under the status bar the face and the name on its chin reach. */
export const DM_HEADER_HEIGHT = FACE - CHIN + PILL_HEIGHT
/** The same on her overview, where her role stands under the lowered name. */
export const DM_OVERVIEW_HEADER_HEIGHT = DM_HEADER_HEIGHT + ROLE_TOP + ROLE_LINE
/** Where a 44pt header button sits so it centres on the face. */
export const DM_BUTTON_TOP = FACE / 2 - 22

interface DmIdentityProps {
  agent: AgentConfig
  /**
   * 0 in the DM, where her name sits on a glass pill; 1 on her overview, where the pill
   * is gone, the name sits a little lower and her role stands under it. Between the two
   * while the overview slides over the chat. The face never moves with it.
   */
  progress: SharedValue<number>
  /** Where the progress is heading. The native glass melts away and back on its own clock, so it follows this rather than every frame. */
  open: boolean
  /** Opens her overview; absent where she already shows it. */
  onPress?: () => void
}

/**
 * Her face and name, centred at the top of a DM, the one element the DM and her
 * overview share. The overview slides up under it and the face stays put: the pill
 * behind the name goes, the name sinks a little and her role fades in under it.
 */
export function DmIdentity({ agent, progress, open, onPress }: DmIdentityProps) {
  const hasRole = agent.role !== ''
  const said = hasRole ? `${agent.name}, ${agent.role}` : agent.name
  // Reduced motion fades the overview, so the name takes its place at once instead of sinking.
  const still = useReducedMotion()
  const sunk = open ? 1 : 0
  const name = useAnimatedStyle(() => ({ transform: [{ translateY: (still ? sunk : progress.get()) * NAME_DROP }] }))
  // The role comes down with the name as it fades in.
  const role = useAnimatedStyle(() => ({ opacity: progress.get(), transform: [{ translateY: still ? 0 : (progress.get() - 1) * NAME_DROP }] }))
  // Only the flat fallback may fade by opacity: native glass under an opacity renders flat.
  const flatPill = useAnimatedStyle(() => ({ opacity: 1 - progress.get() }))

  // One Pressable whether or not it presses, so opening the overview never remounts the
  // glass view, which then would miss its own melt. Without `onPress` it does nothing,
  // and it is not `disabled`, which a screen reader would read out as dimmed.
  return (
    <Pressable
      accessibilityLabel={onPress === undefined ? said : `${said}, overview`}
      accessibilityRole={onPress === undefined ? 'header' : 'button'}
      hitSlop={6}
      onPress={onPress}
      style={styles.identity}
    >
      <Blobatar animate="blink" color={agent.color} finish={agent.avatarFinish} name={agent.name} shape={agent.avatarShape} size={FACE} src={agent.avatar} tone={agent.avatarTone} />
      <View style={styles.line}>
        <View style={styles.nameSlot}>
          {LIQUID_GLASS_AVAILABLE ? (
            <GlassSurface
              glassStyle={{ style: open ? 'none' : 'regular', animate: true, animationDuration: 0.3 }}
              pointerEvents="none"
              radius={PILL_HEIGHT / 2}
              style={StyleSheet.absoluteFill}
            />
          ) : (
            <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, flatPill]}>
              <GlassSurface radius={PILL_HEIGHT / 2} style={styles.fill} />
            </Animated.View>
          )}
          <Animated.View style={name}>
            <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={styles.name}>{agent.name}</Text>
          </Animated.View>
        </View>
      </View>
      {hasRole ? (
        <Animated.View pointerEvents="none" style={[styles.roleSlot, role]}>
          <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={styles.role}>{agent.role}</Text>
        </Animated.View>
      ) : null}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  identity: { alignSelf: 'center', alignItems: 'center', maxWidth: '100%' },
  line: { height: PILL_HEIGHT, marginTop: -CHIN, flexDirection: 'row', alignItems: 'center' },
  nameSlot: { flexShrink: 1, height: PILL_HEIGHT, justifyContent: 'center', paddingHorizontal: PILL_PAD },
  fill: { flex: 1 },
  // Negative margins as large as the slot keep it out of the layout, so the name stays the
  // only thing that sizes the tap target and the role hangs centred under it.
  roleSlot: { width: ROLE_WIDTH, height: ROLE_LINE, marginTop: ROLE_TOP, marginHorizontal: -ROLE_WIDTH / 2, marginBottom: -(ROLE_TOP + ROLE_LINE) },
  name: { color: colors.text, fontFamily: fonts.sansMedium, fontSize: 16, lineHeight: NAME_LINE, letterSpacing: -0.2 },
  role: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13, lineHeight: ROLE_LINE, textAlign: 'center' },
})
