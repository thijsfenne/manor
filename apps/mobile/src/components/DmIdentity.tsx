import PencilEdit02Icon from '@hugeicons/core-free-icons/PencilEdit02Icon'
import type { FaceState } from '@manor/client-runtime/face-activity'
import type { DmStatus } from '@manor/client-runtime/turn-trace'
import type { AgentConfig } from '@manor/contracts'
import { useState } from 'react'
import { Pressable, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native'
import Animated, { Easing, FadeIn, FadeOut, LayoutAnimationConfig, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming, ZoomIn, ZoomOut, type SharedValue } from 'react-native-reanimated'

import { Blobatar, faceFootOf } from '@/components/Blobatar'
import { SWAP_MS, wordsArriveAfter, wordsLeave } from '@/components/DmWorkingIndicator'
import { GlassIconButton } from '@/components/GlassIconButton'
import { GlassSurface, LIQUID_GLASS_AVAILABLE } from '@/components/GlassSurface'
import { ShimmerText } from '@/components/ShimmerText'
import { Text } from '@/components/Text'
import { useDmStatusLabel } from '@/lib/useDmStatusLabel'
import { colors, fonts, spacing } from '@/theme'

/** The face at the top of a DM and of her overview. */
const FACE = 80
/**
 * Where the pill's top edge lies. The face stands in front of it, a few points over the
 * edge and clear of the words. The pill is at one height for everyone; each face moves up
 * or down to it, because no two heads end at the same place (see `footOf`).
 */
const PILL_TOP = 68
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
/**
 * The pill reaching the width of new words, on the curve the phone's glass moves on. It
 * lasts as long as the two halves of the words' swap together and is nearly there by the
 * half, when the new words start to show, so they never arrive clipped.
 */
const PILL_RESIZE = { duration: 2 * SWAP_MS, easing: Easing.out(Easing.cubic) }
/** Under Reduce Motion the words trade places on a short fade, with no travel. */
const wordsFadeIn = FadeIn.duration(SWAP_MS).delay(SWAP_MS).reduceMotion(ReduceMotion.Never)
const wordsFadeOut = FadeOut.duration(SWAP_MS).reduceMotion(ReduceMotion.Never)

/** How far under the status bar the face and the name under it reach. */
export const DM_HEADER_HEIGHT = PILL_TOP + PILL_HEIGHT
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
  /** She works: the face plays the working loop. */
  working?: boolean
  /** What her work is doing, shown on the face. */
  face?: FaceState | undefined
  /** What she is doing, in words. It takes her name's place on the pill while her turn runs, and the name returns after. */
  status?: DmStatus | undefined
  /** Opens her Face page; the button shows only while her overview does. */
  onEdit?: () => void
}

/**
 * Her face and name, centred at the top of a DM, the one element the DM and her
 * overview share. The overview slides up under it and the face stays put: the pill
 * behind the name goes, the name sinks a little and her role fades in under it.
 * While she works the pill says what she is doing instead of her name; her overview
 * always names her.
 */
export function DmIdentity({ agent, progress, open, onPress, working = false, face, status, onEdit }: DmIdentityProps) {
  const hasRole = agent.role !== ''
  const looks = { color: agent.color, finish: agent.avatarFinish, name: agent.name, shape: agent.avatarShape, size: FACE, src: agent.avatar, tone: agent.avatarTone }
  const foot = faceFootOf(looks)
  const standsAt = { transform: [{ translateY: foot === undefined ? 0 : PILL_TOP - (foot.seam / 100) * FACE }] }
  const doing = useDmStatusLabel(open ? undefined : status)
  // A screen reader still hears who this is while the pill shows her status.
  const named = hasRole ? `${agent.name}, ${agent.role}` : agent.name
  const said = doing === undefined ? named : `${named}, ${doing.replace(/…$/u, '')}`
  // Reduced motion fades the overview, so the name takes its place at once instead of sinking.
  const still = useReducedMotion()
  const sunk = open ? 1 : 0
  const name = useAnimatedStyle(() => ({ transform: [{ translateY: (still ? sunk : progress.get()) * NAME_DROP }] }))
  // The role comes down with the name as it fades in.
  const role = useAnimatedStyle(() => ({ opacity: progress.get(), transform: [{ translateY: still ? 0 : (progress.get() - 1) * NAME_DROP }] }))
  // Only the backing and the flat fallback may fade by opacity: native glass under an opacity renders flat.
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
        <View style={[styles.face, standsAt]}>
          <Blobatar {...looks} animate={working ? true : 'blink'} {...(face === undefined ? {} : { face })} foot={foot} working={working} />
        </View>
        <View style={styles.line}>
          <View style={styles.nameSlot}>
            {LIQUID_GLASS_AVAILABLE ? (
              <>
                <Animated.View pointerEvents="none" style={[styles.backing, flatPill]} />
                <GlassSurface
                  glassStyle={{ style: open ? 'none' : 'regular', animate: true, animationDuration: 0.3 }}
                  pointerEvents="none"
                  radius={PILL_HEIGHT / 2}
                  style={StyleSheet.absoluteFill}
                />
              </>
            ) : (
              <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, flatPill]}>
                <GlassSurface radius={PILL_HEIGHT / 2} style={styles.fill} />
              </Animated.View>
            )}
            <Animated.View style={name}>
              <NameLine name={agent.name} status={doing} waiting={status?.waiting === true} />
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
        <View pointerEvents="box-none" style={[styles.editRow, standsAt]}>
          <Animated.View entering={ZoomIn.duration(200)} exiting={ZoomOut.duration(150)}>
            <GlassIconButton accessibilityLabel={`Edit ${agent.name}'s face`} icon={PencilEdit02Icon} iconSize={17} onPress={onEdit} size={EDIT} />
          </Animated.View>
        </View>
      ) : null}
    </View>
  )
}

/**
 * Her name, or her status in its place, on the pill's one line. The words before leave
 * upward, then the next arrive from below. The line is as wide as its words and eases to
 * the width of the next ones, so the pill never jumps as they change. It is never
 * narrower than words still on show: it widens as the old ones leave, and narrows only
 * once they have gone. Words too long for the screen end in an ellipsis.
 */
function NameLine({ name, status, waiting }: { name: string; status: string | undefined; waiting: boolean }) {
  const still = useReducedMotion()
  const room = useWindowDimensions().width - 2 * spacing.lg
  const width = useSharedValue(0)
  // Until the first words are measured the line sizes itself; from then on it is given its width.
  const [sized, setSized] = useState(false)
  const line = useAnimatedStyle(() => (width.get() === 0 ? {} : { width: width.get() }))
  const onWords = (event: LayoutChangeEvent) => {
    const next = Math.ceil(event.nativeEvent.layout.width)
    const from = width.get()
    // Reduce Motion takes the width in one step, and still waits for longer words to leave.
    const settle = still ? withTiming(next, { duration: 0, reduceMotion: ReduceMotion.Never }) : withTiming(next, PILL_RESIZE)
    width.set(from === 0 ? next : next < from ? withDelay(SWAP_MS, settle, ReduceMotion.Never) : settle)
    setSized(true)
  }
  return (
    <Animated.View style={[styles.nameLine, line]}>
      {/* A view of its own, so words on their way out stay centred instead of riding the line's moving edge. */}
      <View collapsable={false} style={sized ? [styles.wordsFree, { width: room }] : [styles.wordsFlow, { maxWidth: room }]}>
        <LayoutAnimationConfig skipEntering>
          <Animated.View entering={still ? wordsFadeIn : wordsArriveAfter} exiting={still ? wordsFadeOut : wordsLeave} key={status ?? name} onLayout={onWords} style={styles.words}>
            {status === undefined
              ? <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={styles.name}>{name}</Text>
              // She holds for the user: nothing works, so nothing shimmers.
              : waiting
                ? <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={[styles.name, styles.status]}>{status}</Text>
                : <ShimmerText maxFontSizeMultiplier={1.2} style={styles.name} text={status} />}
          </Animated.View>
        </LayoutAnimationConfig>
      </View>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  // Wide enough to hold the edit button that overhangs the face, so it stays inside the touch area.
  identity: { alignSelf: 'center', maxWidth: '100%', minWidth: FACE + EDIT, alignItems: 'center' },
  press: { alignItems: 'center' },
  // Centred on the face like the Pressable, so the button's right end overhangs the face by half a button, less the inset.
  editRow: { position: 'absolute', top: FACE - EDIT - EDIT_IN / 2, alignSelf: 'center', width: FACE + EDIT - 2 * EDIT_IN, alignItems: 'flex-end' },
  // Drawn after the pill, though it comes first in the column.
  face: { zIndex: 1 },
  line: { height: PILL_HEIGHT, marginTop: PILL_TOP - FACE, flexDirection: 'row', alignItems: 'center' },
  nameSlot: { flexShrink: 1, height: PILL_HEIGHT, justifyContent: 'center' },
  // Clips the words to the pill while it resizes; as tall as the pill, so their four points of travel stay inside.
  nameLine: { height: PILL_HEIGHT, justifyContent: 'center', alignItems: 'center', overflow: 'hidden' },
  wordsFlow: { flexDirection: 'row', justifyContent: 'center' },
  // Out of the line's layout, so the words are measured at their own width whatever the line is at just then.
  wordsFree: { position: 'absolute', flexDirection: 'row', justifyContent: 'center' },
  words: { flexShrink: 1, paddingHorizontal: PILL_PAD },
  status: { color: colors.muted },
  fill: { flex: 1 },
  // The page's own colour behind the glass, so the words on it read over a bright bubble too.
  backing: { ...StyleSheet.absoluteFill, borderRadius: PILL_HEIGHT / 2, backgroundColor: colors.background },
  // Negative margins as large as the slot keep it out of the layout, so the name stays the
  // only thing that sizes the tap target and the role hangs centred under it.
  roleSlot: { width: ROLE_WIDTH, height: ROLE_LINE, marginTop: ROLE_TOP, marginHorizontal: -ROLE_WIDTH / 2, marginBottom: -(ROLE_TOP + ROLE_LINE) },
  name: { color: colors.text, fontFamily: fonts.sansMedium, fontSize: 18, lineHeight: NAME_LINE, letterSpacing: -0.2 },
  role: { color: colors.muted, fontFamily: fonts.sans, fontSize: 15, lineHeight: ROLE_LINE, textAlign: 'center' },
})
