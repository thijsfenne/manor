/*
 * THESIS: A project's Sessions read as the Mac's overview beside the thread, one page right of the thread, never as a second home list.
 * FIRST VIEWPORT: Back to the thread, then Needs you, Working and Settled with their counts.
 */
import ArrowLeft01Icon from '@hugeicons/core-free-icons/ArrowLeft01Icon'
import type { AgentConfig } from '@manor/contracts'
import type { SessionOverview, ThreadUpdate } from '@manor/client-runtime/state'
import { StyleSheet, View } from 'react-native'

import { CHAT_HEADER_HEIGHT } from '@/components/ChatHeader'
import { GlassIconButton } from '@/components/GlassIconButton'
import { ScrimFrame } from '@/components/SectionScaffold'
import { SessionOverviewList } from '@/components/SessionOverviewList'
import { Text } from '@/components/Text'
import { colors, fonts, spacing } from '@/theme'

/** A project thread's Sessions, the page `ThreadPager` slides in to the right of the thread. */
export function ProjectSessionsPage({ threadId, projectName, overview, agents, updates, changeable, onBack, onOpen, onRevealProposal, onChangeAnswer }: {
  threadId: string
  /** Names the page's project in its title, cut with an ellipsis when long. */
  projectName?: string
  overview: SessionOverview
  agents: AgentConfig[]
  /** The thread's small updates, newest first, and the answers among them the user may still replace. */
  updates: readonly ThreadUpdate[]
  changeable: ReadonlyMap<string, unknown>
  onBack: () => void
  onOpen: (chatId: string) => void
  onRevealProposal: (rowKey: string) => void
  onChangeAnswer: (noteId: string) => void
}) {
  return (
    <ScrimFrame
      header={(
        <View pointerEvents="box-none" style={styles.row}>
          <GlassIconButton accessibilityLabel="Back to the thread" icon={ArrowLeft01Icon} onPress={onBack} />
          <View style={styles.heading}>
            <Text maxFontSizeMultiplier={1.35} numberOfLines={1} style={styles.title}>{projectName === undefined ? 'Sessions' : `Sessions in ${projectName}`}</Text>
          </View>
          <View style={styles.side} />
        </View>
      )}
      headerHeight={CHAT_HEADER_HEIGHT}
    >
      <SessionOverviewList
        agents={agents}
        changeable={changeable}
        onChangeAnswer={onChangeAnswer}
        onOpen={onOpen}
        onRevealProposal={onRevealProposal}
        overview={overview}
        threadId={threadId}
        updates={updates}
      />
    </ScrimFrame>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg, paddingTop: 6 },
  side: { width: 44, height: 44 },
  heading: { flex: 1, minWidth: 0, alignItems: 'center', paddingHorizontal: spacing.sm },
  title: { maxWidth: '100%', color: colors.text, fontFamily: fonts.display, fontSize: 18, letterSpacing: -0.25, textAlign: 'center' },
})
