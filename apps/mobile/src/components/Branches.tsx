import { SESSION_BRANCH, sessionBranches } from '@manor/client-runtime/state'
import { StyleSheet, View } from 'react-native'
import Svg, { Path } from 'react-native-svg'

import { colors } from '@/theme'

/** The room a list keeps free for its line. */
export const BRANCH_ROOM = 22
/** Further down than any row reaches; the svg cuts the line off at its own foot. */
const PAST_THE_FOOT = 9999

/**
 * One row's piece of the line that ties a list to its head: a rounded branch to the row's
 * centre, and `onward` to the next row at whatever height this one has. The opacity is the
 * view's, so the stroke never doubles where the two meet.
 */
export function Branches({ centre, onward, left = 0 }: { centre: number; onward: boolean; left?: number }) {
  return (
    <View pointerEvents="none" style={[styles.line, { left }]}>
      <Svg fill="none" height="100%" width={BRANCH_ROOM}>
        <Path d={`${sessionBranches([centre])}${onward ? `M${SESSION_BRANCH.x} ${centre - SESSION_BRANCH.radius}V${PAST_THE_FOOT}` : ''}`} stroke={colors.dim} strokeWidth={1.25} />
      </Svg>
    </View>
  )
}

const styles = StyleSheet.create({
  line: { position: 'absolute', top: 0, bottom: 0, width: BRANCH_ROOM, opacity: 0.6 },
})
