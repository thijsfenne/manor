import PencilEdit02Icon from '@hugeicons/core-free-icons/PencilEdit02Icon'
import type { FaceState } from '@manor/client-runtime/face-activity'
import type { AgentConfig } from '@manor/contracts'
import { Pressable, StyleSheet, View } from 'react-native'
import Animated, { useAnimatedStyle, useReducedMotion, ZoomIn, ZoomOut, type SharedValue } from 'react-native-reanimated'

import { Blobatar } from '@/components/Blobatar'
import { GlassIconButton } from '@/components/GlassIconButton'
import { GlassSurface, LIQUID_GLASS_AVAILABLE } from '@/components/GlassSurface'
import { Text } from '@/components/Text'
import { colors, fonts } from '@/theme'

/** The face at the top of a DM and of her overview. */
const FACE = 80
/** The name's line rides up over the face's chin by this much. */
const CHIN = 18
const PILL_HEIGHT = 32
const PILL_PAD = 12
/** How far the name sinks once its pill has gone, clear of the face. */
const NAME_DROP = 16
const NAME_LINE = 22
const ROLE_LINE = 18
/** Her role starts where the sunken name's line ends, so the name sits closer to it than to the face. */
const ROLE_TOP = NAME_DROP - (PILL_HEIGHT - NAME_LINE) / 2
/** Room for her role under the name; a longer one truncates. */
const ROLE_WIDTH = 200
/** The edit button on her overview, on the lower right of the face. */
const EDIT = 36
/** How far the edit button sits in from the face's lower right, so about half of it lies over the head. */
const EDIT_IN = 12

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
  /** She works: the face plays the working loop, as her face at the foot of the DM does. */
  working?: boolean
  /** What her work is doing, shown on the face as the face at the foot shows it. */
  face?: FaceState | undefined
  /** Plays the working loop in step with the face at the foot of the DM. */
  inStep?: string
  /** Opens her Face page; the button shows only while her overview does. */
  onEdit?: () => void
}

/**
 * Her face and name, centred at the top of a DM, the one element the DM and her
 * overview share. The overview slides up under it and the face stays put: the pill
 * behind the name goes, the name sinks a little and her role fades in under it.
 */
export function DmIdentity({ agent, progress, open, onPress, working = false, face, inStep, onEdit }: DmIdentityProps) {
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
  // and it is not `disabled`, which a screen reader would read out as dimmed. The edit
  // button sits beside it rather than in it, so a screen reader reaches it on its own.
  return (
    <View pointerEvents="box-none" style={styles.identity}>
      <Pressable
        accessibilityLabel={onPress === undefined ? said : `${said}, overview`}
        accessibilityRole={onPress === undefined ? 'header' : 'button'}
        hitSlop={6}
        onPress={onPress}
        style={styles.press}
      >
        <Blobatar animate={working ? true : 'blink'} {...(face === undefined ? {} : { face })} {...(inStep === undefined ? {} : { inStep })} color={agent.color} finish={agent.avatarFinish} name={agent.name} shape={agent.avatarShape} size={FACE} src={agent.avatar} tone={agent.avatarTone} working={working} />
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
      {/* Grows in rather than fading: native glass under an opacity renders flat. */}
      {open && onEdit !== undefined ? (
        <View pointerEvents="box-none" style={styles.editRow}>
          <Animated.View entering={ZoomIn.duration(200)} exiting={ZoomOut.duration(150)}>
            <GlassIconButton accessibilityLabel={`Edit ${agent.name}'s face`} icon={PencilEdit02Icon} iconSize={17} onPress={onEdit} size={EDIT} />
          </Animated.View>
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  // Wide enough to hold the edit button that overhangs the face, so it stays inside the touch area.
  identity: { alignSelf: 'center', maxWidth: '100%', minWidth: FACE + EDIT, alignItems: 'center' },
  press: { alignItems: 'center' },
  // Centred on the face like the Pressable, so the button's right end overhangs the face by half a button, less the inset.
  editRow: { position: 'absolute', top: FACE - EDIT - EDIT_IN / 2, alignSelf: 'center', width: FACE + EDIT - 2 * EDIT_IN, alignItems: 'flex-end' },
  line: { height: PILL_HEIGHT, marginTop: -CHIN, flexDirection: 'row', alignItems: 'center' },
  nameSlot: { flexShrink: 1, height: PILL_HEIGHT, justifyContent: 'center', paddingHorizontal: PILL_PAD },
  fill: { flex: 1 },
  // Negative margins as large as the slot keep it out of the layout, so the name stays the
  // only thing that sizes the tap target and the role hangs centred under it.
  roleSlot: { width: ROLE_WIDTH, height: ROLE_LINE, marginTop: ROLE_TOP, marginHorizontal: -ROLE_WIDTH / 2, marginBottom: -(ROLE_TOP + ROLE_LINE) },
  name: { color: colors.text, fontFamily: fonts.sansMedium, fontSize: 18, lineHeight: NAME_LINE, letterSpacing: -0.2 },
  role: { color: colors.muted, fontFamily: fonts.sans, fontSize: 15, lineHeight: ROLE_LINE, textAlign: 'center' },
})
