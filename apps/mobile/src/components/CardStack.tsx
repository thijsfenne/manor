import ArrowLeft01Icon from '@hugeicons/core-free-icons/ArrowLeft01Icon'
import ArrowRight01Icon from '@hugeicons/core-free-icons/ArrowRight01Icon'
import { HugeiconsIcon } from '@hugeicons/react-native'
import { stackFront, type CardStackRow, type StackFront, type WorkHandoffRow } from '@manor/client-runtime/state'
import type { ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import Animated, { Easing, LayoutAnimationConfig, ReduceMotion, withTiming } from 'react-native-reanimated'

import { Text } from '@/components/Text'
import { colors, fonts, radius, spacing, squircle } from '@/theme'

const RISE_FROM = 8
/** A card coming up from the stack. It only travels: a fading parent would draw its glass flat. */
const RISE = () => {
  'worklet'
  return {
    initialValues: { transform: [{ translateY: RISE_FROM }] },
    animations: { transform: [{ translateY: withTiming(0, { duration: 180, easing: Easing.bezier(0.16, 1, 0.3, 1), reduceMotion: ReduceMotion.System }) }] },
  }
}

/**
 * The cards of a project thread that wait on the user, the phone twin of the Mac's stack.
 * Several stand as one to browse through or to open into the full list; one alone is just
 * that card. Browsing goes by the arrows, because a sideways swipe opens the Sessions page.
 */
export function CardStack({ row, open, front, onOpen, onFront, renderCard }: {
  row: CardStackRow
  open: boolean
  front: StackFront | undefined
  onOpen: (open: boolean) => void
  onFront: (front: StackFront) => void
  renderCard: (card: WorkHandoffRow) => ReactNode
}) {
  const { cards } = row
  const several = cards.length > 1
  const closed = several && !open
  const at = stackFront(cards, front)
  const browse = (place: number) => {
    const card = cards[place]
    if (card !== undefined) onFront({ key: card.key, place })
  }
  return (
    <View>
      <View style={styles.cards}>
        {closed && cards.length > 2 ? <View style={[styles.edge, styles.last]} /> : null}
        {closed ? <View style={[styles.edge, styles.next]} /> : null}
        {/* The cards the stack draws with are simply there; only one browsed to later comes up. */}
        <LayoutAnimationConfig skipEntering>
          {(open ? cards : cards.slice(at, at + 1)).map((card) => (
            <Animated.View key={card.key} entering={RISE}>{renderCard(card)}</Animated.View>
          ))}
        </LayoutAnimationConfig>
      </View>
      {several ? (
        <View style={[styles.controls, closed && styles.underEdges]}>
          {closed ? (
            <View style={styles.browse}>
              <Arrow icon={ArrowLeft01Icon} label="Previous card" disabled={at === 0} onPress={() => browse(at - 1)} />
              <Text accessibilityLiveRegion="polite" style={styles.count}>{at + 1} of {cards.length}</Text>
              <Arrow icon={ArrowRight01Icon} label="Next card" disabled={at === cards.length - 1} onPress={() => browse(at + 1)} />
            </View>
          ) : <View />}
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} hitSlop={8} onPress={() => onOpen(!open)} style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}>
            <Text style={styles.toggleText}>{open ? 'Show less' : 'Show all'}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  )
}

function Arrow({ icon, label, disabled, onPress }: { icon: typeof ArrowLeft01Icon; label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [styles.arrow, disabled && styles.disabled, pressed && styles.pressed]}
    >
      <HugeiconsIcon color={colors.muted} icon={icon} size={18} strokeWidth={1.8} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  cards: { gap: spacing.sm },
  // The cards behind the front one show as edges under it.
  edge: { position: 'absolute', height: 44, borderWidth: 1, borderColor: colors.line, borderRadius: radius.panel, backgroundColor: colors.surface, ...squircle },
  next: { left: 12, right: 12, bottom: -7 },
  last: { left: 24, right: 24, bottom: -14 },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.sm },
  underEdges: { marginTop: 14 + spacing.sm },
  browse: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  arrow: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.6 },
  count: { minWidth: 44, textAlign: 'center', color: colors.muted, fontFamily: fonts.sans, fontSize: 13, lineHeight: 17, fontVariant: ['tabular-nums'] },
  toggle: { minHeight: 32, justifyContent: 'center', paddingHorizontal: spacing.sm },
  toggleText: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13, lineHeight: 17 },
})
