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
 */
export function EmptyState({ icon, title, body, action, style }: {
  icon: ComponentProps<typeof HugeiconsIcon>['icon']
  title: string
  body?: string | undefined
  action?: { label: string, onPress: () => void } | undefined
  /** Layout only, never looks. */
  style?: StyleProp<ViewStyle>
}) {
  return (
    <View accessibilityRole="summary" style={[styles.root, style]}>
      <View style={styles.stack}>
        <View style={[styles.tile, styles.back, styles.left]} />
        <View style={[styles.tile, styles.back, styles.right]} />
        <View style={[styles.tile, styles.front]}>
          <HugeiconsIcon color={colors.text} icon={icon} size={22} strokeWidth={1.6} />
        </View>
      </View>
      <Text style={styles.title}>{title}</Text>
      {body === undefined ? null : <Text style={styles.body}>{body}</Text>}
      {action === undefined ? null : (
        <CardButton variant="primary" label={action.label} onPress={action.onPress} style={styles.action} />
      )}
    </View>
  )
}

const TILE = 48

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
})
