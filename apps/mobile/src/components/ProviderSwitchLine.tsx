import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import ArrowRight02Icon from '@hugeicons/core-free-icons/ArrowRight02Icon'
import { HugeiconsIcon } from '@hugeicons/react-native'
import { WAVE, wavePath, type ProviderSwitch, type SwitchEnd } from '@manor/client-runtime/provider-switches'
import Svg, { Path } from 'react-native-svg'

import { ProviderMark } from '@/components/ProviderMark'
import { Text } from '@/components/Text'
import { colors, fonts, spacing, transcriptMark } from '@/theme'

/** The line above the first turn on another provider, as the Mac draws it: the model before, the model now. */
export function ProviderSwitchLine({ from, to }: ProviderSwitch) {
  return (
    <View accessible accessibilityLabel={`Switched from ${from.label} to ${to.label}`} style={styles.line}>
      <Wave />
      <View style={styles.names}>
        <ModelName {...from} />
        <HugeiconsIcon color={colors.muted} icon={ArrowRight02Icon} size={12} strokeWidth={1.8} />
        <ModelName {...to} now />
      </View>
      <Wave />
    </View>
  )
}

function ModelName({ driver, label, now = false }: SwitchEnd & { now?: boolean }) {
  return (
    <View style={styles.name}>
      <ProviderMark driver={driver} size={14} />
      <Text numberOfLines={1} style={[styles.label, now && styles.now]}>{label}</Text>
    </View>
  )
}

/** Drawn to its measured width, so it ends on a whole wave. Two waves stay when the names are long. */
function Wave() {
  const [width, setWidth] = useState(0)
  const path = wavePath(width)
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={styles.wave}>
      {path === undefined ? null : (
        <Svg fill="none" height={WAVE.height} width={width}>
          <Path d={path} stroke={colors.wave} strokeLinecap="round" strokeLinejoin="round" strokeWidth={WAVE.stroke} />
        </Svg>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  names: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, gap: spacing.sm },
  name: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, gap: 6 },
  label: { color: colors.muted, flexShrink: 1, fontFamily: fonts.sans, fontSize: transcriptMark.fontSize, lineHeight: transcriptMark.lineHeight },
  now: { color: colors.text },
  wave: { flexGrow: 1, flexShrink: 0, flexBasis: 2 * WAVE.period, height: WAVE.height },
})
