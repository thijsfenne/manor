/*
 * THESIS: A DM's bot at a glance, one step behind the chat: who she is, what she runs on and what she holds.
 * FIRST VIEWPORT: Back, her face with name and role where her DM's header has them, the Name and Title fields, Model, then Library, Scheduled tasks, Skills and Connectors.
 */
import ArrowLeft01Icon from '@hugeicons/core-free-icons/ArrowLeft01Icon'
import { openSubagentQuestion } from '@manor/client-runtime/state'
import { router, useLocalSearchParams } from 'expo-router'
import { StyleSheet, View } from 'react-native'
import { useSharedValue } from 'react-native-reanimated'

import { BotPage } from '@/components/BotPage'
import { ConnectGate } from '@/components/ConnectGate'
import { DM_BUTTON_TOP, DM_OVERVIEW_HEADER_HEIGHT, DmIdentity } from '@/components/DmIdentity'
import { GlassIconButton } from '@/components/GlassIconButton'
import { SectionScaffold, ScrimFrame } from '@/components/SectionScaffold'
import { Text } from '@/components/Text'
import { botOfDm } from '@/lib/botOverview'
import { useWorkspace } from '@/providers/WorkspaceProvider'
import { colors, fonts, spacing } from '@/theme'

export default function BotOverviewScreen() {
  return (
    <ConnectGate>
      <BotOverview />
    </ConnectGate>
  )
}

/**
 * Her overview as a screen of its own, for a way in other than her DM's header (which
 * slides the same page up in place). Her face and name sit exactly where that header
 * holds them, so both ways in look the same.
 */
function BotOverview() {
  const { chatId } = useLocalSearchParams<{ chatId: string }>()
  const { workspace } = useWorkspace()
  const bot = botOfDm(workspace, chatId)
  const shown = useSharedValue(1)
  const activity = workspace.activity[chatId]
  const busy = activity !== undefined && activity.runningTurns.length > 0 && activity.awaitingInput.length === 0 && openSubagentQuestion(workspace, chatId) === null
  const back = () => (router.canGoBack() ? router.back() : router.replace({ pathname: '/chat/[id]', params: { id: chatId } }))

  if (bot === undefined) {
    return (
      <SectionScaffold onBack={back} title="">
        <Text style={styles.gone}>This bot is no longer in Manor.</Text>
      </SectionScaffold>
    )
  }

  const header = (
    <View pointerEvents="box-none" style={styles.header}>
      <DmIdentity
        bot={bot}
        onEdit={() => router.push({ pathname: '/bot/[chatId]/face', params: { chatId } })}
        open
        progress={shown}
        working={busy}
      />
      <View style={styles.back}>
        <GlassIconButton accessibilityLabel="Back" icon={ArrowLeft01Icon} onPress={back} />
      </View>
    </View>
  )

  return (
    <ScrimFrame header={header} headerHeight={DM_OVERVIEW_HEADER_HEIGHT}>
      {/* Keyed on the bot, so a draft never carries over to another one. */}
      <BotPage bot={bot} chatId={chatId} key={bot.id} />
    </ScrimFrame>
  )
}

const styles = StyleSheet.create({
  gone: { color: colors.muted, fontFamily: fonts.sans, fontSize: 15, padding: spacing.lg },
  header: { height: DM_OVERVIEW_HEADER_HEIGHT },
  back: { position: 'absolute', top: DM_BUTTON_TOP, left: spacing.lg },
})
