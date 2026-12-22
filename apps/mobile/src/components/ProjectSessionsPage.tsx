/*
 * THESIS: A project's Sessions read as the Mac's overview beside the thread, one page right of the thread, never as a second home list.
 * FIRST VIEWPORT: Back to the thread, then Needs you, Working and Settled with their counts.
 */
import ArrowLeft01Icon from '@hugeicons/core-free-icons/ArrowLeft01Icon'
import type { AgentConfig } from '@manor/contracts'
import type { SessionOverview, ThreadUpdate } from '@manor/client-runtime/state'
import { StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { CHAT_HEADER_HEIGHT } from '@/components/ChatHeader'
import { EdgeScrim, SCRIM_REACH } from '@/components/EdgeScrim'
import { GlassIconButton } from '@/components/GlassIconButton'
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
  // Inside a tab stack the bottom inset is the tab bar plus the home indicator.
  const insets = useSafeAreaInsets()

  return (
    <View style={styles.screen}>
      <SessionOverviewList
        agents={agents}
        changeable={changeable}
        inset={{ top: insets.top + CHAT_HEADER_HEIGHT + spacing.sm, bottom: insets.bottom + spacing.sm }}
        onChangeAnswer={onChangeAnswer}
        onOpen={onOpen}
        onRevealProposal={onRevealProposal}
        overview={overview}
        threadId={threadId}
        updates={updates}
      />
      <EdgeScrim edge="bottom" height={insets.bottom + SCRIM_REACH} />
      {/* Drawn over the list, as the thread's own header, so rows scroll up softly behind it. */}
      <View pointerEvents="box-none" style={styles.header}>
        <EdgeScrim edge="top" height={insets.top + CHAT_HEADER_HEIGHT + SCRIM_REACH} />
        <View pointerEvents="box-none" style={[styles.row, { paddingTop: insets.top + 6 }]}>
          <GlassIconButton accessibilityLabel="Back to the thread" icon={ArrowLeft01Icon} onPress={onBack} />
          <View style={styles.heading}>
            <Text maxFontSizeMultiplier={1.35} numberOfLines={1} style={styles.title}>{projectName === undefined ? 'Sessions' : `Sessions in ${projectName}`}</Text>
          </View>
          <View style={styles.side} />
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: { position: 'absolute', top: 0, right: 0, left: 0 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg },
  side: { width: 44, height: 44 },
  heading: { flex: 1, minWidth: 0, alignItems: 'center', paddingHorizontal: spacing.sm },
  title: { maxWidth: '100%', color: colors.text, fontFamily: fonts.display, fontSize: 18, letterSpacing: -0.25, textAlign: 'center' },
})
