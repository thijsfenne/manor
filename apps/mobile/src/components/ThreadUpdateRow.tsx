import type { ThreadUpdate } from '@manor/client-runtime/state'
import { actionNotice } from '@manor/client-runtime/notices'
import { useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'

import { ExpandableText } from '@/components/ExpandableText'
import { Text } from '@/components/Text'
import { noticeStore } from '@/lib/notices'
import { relativeTime } from '@/lib/time'
import { useWorkspaceActions } from '@/providers/WorkspaceProvider'
import { colors, fonts, spacing } from '@/theme'

/**
 * One small update of a project thread, the phone twin of the Mac's: what was written,
 * answered, reported or learned, what it is and when, and its one action at the end.
 */
export function ThreadUpdateRow({ threadId, update, onChangeAnswer }: {
  threadId: string
  update: ThreadUpdate
  /** Set while the user may still give another answer than the thread did. */
  onChangeAnswer?: () => void
}) {
  const { undoMemoryWrite } = useWorkspaceActions()
  const [undoing, setUndoing] = useState(false)
  const { text, at, tag, question, advice, write } = update
  const writeId = write?.writeId
  const undone = write?.undone === true
  const undo = () => {
    if (writeId === undefined) return
    setUndoing(true)
    undoMemoryWrite(threadId, writeId)
      .catch((error: unknown) => noticeStore.push(actionNotice('error', error instanceof Error ? error.message : 'Could not undo')))
      .finally(() => setUndoing(false))
  }
  const action = onChangeAnswer !== undefined ? { label: 'Other answer', run: onChangeAnswer }
    : writeId === undefined || undone ? undefined
      : { label: undoing ? 'Undoing…' : 'Undo', run: undo }
  return (
    <View style={styles.row}>
      {question === undefined ? null : <Text style={styles.aside}>{question}</Text>}
      <ExpandableText style={[styles.text, undone && styles.undone]} text={text} />
      {advice === undefined ? null : <Text style={styles.aside}>Suggested: {advice}</Text>}
      <View style={styles.meta}>
        <Text numberOfLines={1} style={[styles.metaText, styles.tag]}>{undone ? `Undone, ${tag}` : tag}</Text>
        <Text style={styles.metaText}>{relativeTime(at)}</Text>
        {action === undefined ? null : (
          <Pressable accessibilityRole="button" disabled={undoing} hitSlop={12} onPress={action.run} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
            <Text style={styles.actionText}>{action.label}</Text>
          </Pressable>
        )}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { gap: 2, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  text: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13, lineHeight: 18 },
  undone: { color: colors.dim, textDecorationLine: 'line-through' },
  aside: { color: colors.dim, fontFamily: fonts.sans, fontSize: 13, lineHeight: 18 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  metaText: { color: colors.dim, fontFamily: fonts.sans, fontSize: 12, lineHeight: 16 },
  tag: { flexShrink: 1 },
  action: { marginLeft: 'auto' },
  actionText: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13, lineHeight: 18 },
  pressed: { opacity: 0.6 },
})
