import { StyleSheet, View } from 'react-native'
import type { AgentConfig, EventImage, FileAttachment } from '@manor/contracts'
import { Attachments } from './Attachments'
import { Blobatar } from './Blobatar'
import { SENT_BUBBLE_PAD, useBubbleCorner } from './bubbleShape'
import { FoldedBody } from './FoldedBody'
import { bubbleText, colors, fonts, radius, spacing, squircle } from '@/theme'
import { Markdown } from './Markdown'
import { Text } from './Text'

/** One body line at the small reading size. */
const LINE = 22
/** Five lines, the same cut the Mac's kickoff card makes. */
const CLOSED_LINES = 5
/** Lines a helper's role adds to the fold, so the task keeps its own five under it. */
const ROLE_LINES = 3

/**
 * A Session's brief, or a DM brief handed to the project thread, folded to its opening
 * lines so the thread starts on the work.
 * The header already names the project, so the card carries only the brief. Folded, its
 * last lines dissolve into the card through a mask on the text itself, as on the Mac,
 * and Show more sits on that faded tail rather than under it.
 */
export function KickoffCard({ text, agents, images = [], files = [], role, from }: { text: string; agents: AgentConfig[]; images?: EventImage[]; files?: FileAttachment[]; role?: string | undefined; from?: AgentConfig }) {
  if (from !== undefined) return <BriefBubble agents={agents} files={files} from={from} images={images} text={text} />
  return (
    <View style={styles.card}>
      <Attachments images={images} files={files} size={52} />
      <FoldedBody lineHeight={LINE} lines={role === undefined ? CLOSED_LINES : CLOSED_LINES + ROLE_LINES}>
        {/* A helper's role leads its task inside the fold, so a folded card shows both. */}
        {role === undefined ? null : (
          <>
            <Text style={styles.role}>{role}</Text>
            <View style={styles.divider} />
          </>
        )}
        <Markdown agents={agents} size="small" text={text} />
      </FoldedBody>
    </View>
  )
}

/**
 * A DM agent's brief in the Session it started: her DM bubble with her face at its foot,
 * so it reads as what she said in the DM.
 */
function BriefBubble({ text, agents, images, files, from }: { text: string; agents: AgentConfig[]; images: EventImage[]; files: FileAttachment[]; from: AgentConfig }) {
  const [corner, measureCorner] = useBubbleCorner()
  return (
    <View style={styles.briefRow}>
      <Blobatar color={from.color} name={from.name} shape={from.avatarShape} finish={from.avatarFinish} tone={from.avatarTone} size={32} src={from.avatar} />
      <View onLayout={measureCorner} style={[styles.bubble, { borderRadius: corner }]}>
        <Attachments images={images} files={files} size={52} />
        <FoldedBody lineHeight={bubbleText.lineHeight} lines={CLOSED_LINES}>
          <Markdown agents={agents} size="bubble" text={text} />
        </FoldedBody>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  briefRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, maxWidth: '86%' },
  bubble: { flexShrink: 1, gap: spacing.sm, ...squircle, backgroundColor: colors.bubble, paddingHorizontal: SENT_BUBBLE_PAD.x, paddingVertical: SENT_BUBBLE_PAD.y },
  card: { gap: spacing.sm, borderRadius: radius.lg, ...squircle, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, backgroundColor: colors.surface, paddingHorizontal: spacing.md, paddingVertical: spacing.md },
  role: { color: colors.muted, fontFamily: fonts.sans, fontSize: 15, lineHeight: LINE },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: spacing.sm, backgroundColor: colors.line },
})
