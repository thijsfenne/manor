import { HugeiconsIcon } from '@hugeicons/react-native'
import type { ComponentProps } from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'

import { CardButton } from '@/components/CardButton'
import { Text } from '@/components/Text'
import { colors, fonts, radius, spacing, squircle } from '@/theme'

/**
 * What every empty view on the phone shows, the same as the Mac's: the view's glyph
 * on a small stack of cards, a title, a line or two on what goes here, and the next
 * step as one Liquid Glass button when the phone can really take it. Most adding
 * happens on the Mac, so most views name the place there and offer no button.
 * Centred in whatever room it gets: `flex: 1` in a list's empty slot needs the list's
 * content container to grow as well.
 *
 * `compact` is the same picture one size down, for a section of a list: only as tall
 * as what it holds, quieter than the heading above it and without a second line, as on the Mac.
 */
export function EmptyState({ icon, title, body, action, compact = false, style }: {
  icon: ComponentProps<typeof HugeiconsIcon>['icon']
  title: string
  action?: { label: string, onPress: () => void } | undefined
  /** Layout only, never looks. */
  style?: StyleProp<ViewStyle>
} & ({ compact?: false, body?: string | undefined } | { compact: true, body?: never })) {
  const tile = [styles.tile, compact && styles.tileSmall]
  return (
    <View accessibilityRole={compact ? undefined : 'summary'} style={[styles.root, compact && styles.rootSmall, style]}>
      <View style={[styles.stack, compact && styles.stackSmall]}>
        <View style={[tile, styles.back, compact ? styles.leftSmall : styles.left]} />
        <View style={[tile, styles.back, compact ? styles.rightSmall : styles.right]} />
        <View style={[tile, styles.front]}>
          <HugeiconsIcon color={compact ? colors.dim : colors.text} icon={icon} size={compact ? 16 : 22} strokeWidth={1.6} />
        </View>
      </View>
      <Text style={[styles.title, compact && styles.titleSmall]}>{title}</Text>
      {body === undefined ? null : <Text style={styles.body}>{body}</Text>}
      {action === undefined ? null : (
        <CardButton variant="primary" label={action.label} onPress={action.onPress} style={styles.action} />
      )}
    </View>
  )
}

const TILE = 48
const TILE_SMALL = 32

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 240, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xl, paddingVertical: 40 },
  stack: { width: TILE, height: TILE, marginBottom: 20 },
  tile: { position: 'absolute', top: 0, left: 0, width: TILE, height: TILE, borderRadius: radius.md, ...squircle, borderWidth: StyleSheet.hairlineWidth * 2, borderColor: colors.line },
  back: { opacity: 0.7 },
  left: { transform: [{ translateX: -6 }, { rotate: '-9deg' }] },
  right: { transform: [{ translateX: 6 }, { rotate: '9deg' }] },
  front: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.raised },
  title: { color: colors.text, fontFamily: fonts.sans, fontSize: 16, fontWeight: '500', textAlign: 'center' },
  body: { maxWidth: 300, marginTop: 6, color: colors.muted, fontFamily: fonts.sans, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  action: { marginTop: spacing.xl },
  rootSmall: { flex: 0, minHeight: 0, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  stackSmall: { width: TILE_SMALL, height: TILE_SMALL, marginBottom: 10 },
  tileSmall: { width: TILE_SMALL, height: TILE_SMALL, borderRadius: radius.sm },
  leftSmall: { transform: [{ translateX: -4 }, { rotate: '-9deg' }] },
  rightSmall: { transform: [{ translateX: 4 }, { rotate: '9deg' }] },
  titleSmall: { color: colors.dim, fontSize: 13, fontWeight: '400' },
})
