/*
 * THESIS: One thing a DM's bot holds, listed read-only; changing it stays on the Mac.
 * FIRST VIEWPORT: Back to her overview, the list's title, then its rows or what is missing.
 */
import BoxIcon from '@hugeicons/core-free-icons/BoxIcon'
import Clock01Icon from '@hugeicons/core-free-icons/Clock01Icon'
import ConnectIcon from '@hugeicons/core-free-icons/ConnectIcon'
import { router, useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'

import { ConnectGate } from '@/components/ConnectGate'
import { ScrimScrollView } from '@/components/EdgeScrim'
import { EmptyState } from '@/components/EmptyState'
import { byName, ConnectorRow, SkillRow } from '@/components/PluginRows'
import { RoutineRow } from '@/components/RoutineRow'
import { SectionScaffold } from '@/components/SectionScaffold'
import { Text } from '@/components/Text'
import { botHoldings, botOfDm, isBotList, type BotList } from '@/lib/botOverview'
import { useBenchScreen } from '@/lib/bench'
import { useWorkspace } from '@/providers/WorkspaceProvider'
import { colors, fonts, spacing } from '@/theme'

const TITLES: Record<BotList, string> = { tasks: 'Scheduled tasks', skills: 'Skills', connectors: 'Connectors' }

export default function BotListScreen() {
  const { chatId, list } = useLocalSearchParams<{ chatId: string; list: string }>()
  const kind: BotList = isBotList(list) ? list : 'tasks'
  const back = () => (router.canGoBack() ? router.back() : router.replace({ pathname: '/bot/[chatId]', params: { chatId } }))
  return (
    <ConnectGate>
      <SectionScaffold onBack={back} title={TITLES[kind]}>
        <BotListBody chatId={chatId} kind={kind} />
      </SectionScaffold>
    </ConnectGate>
  )
}

function BotListBody({ chatId, kind }: { chatId: string; kind: BotList }) {
  const { workspace } = useWorkspace()
  // Read once: a read-only list has no countdown to keep current.
  const [at] = useState(Date.now)
  useBenchScreen(kind, true)
  const bot = botOfDm(workspace, chatId)
  if (bot === undefined) return <Text style={styles.note}>This bot is no longer in Manor.</Text>
  const holdings = botHoldings(workspace, bot)

  const items = kind === 'tasks'
    ? holdings.tasks.map((routine) => <RoutineRow bot={bot} at={at} key={routine.id} routine={routine} />)
    : kind === 'skills'
      ? [...holdings.skills].sort(byName).map((skill) => <SkillRow key={skill.id} skill={skill} />)
      : [...holdings.connectors].sort(byName).map((server) => <ConnectorRow key={server.id} server={server} />)
  const empty = {
    tasks: <EmptyState icon={Clock01Icon} title="No scheduled tasks" body={`Ask ${bot.name} in this chat to remind you or check something later.`} />,
    skills: <EmptyState icon={BoxIcon} title="No skills on" body={`Turn skills on for ${bot.name} in Bot settings on your Mac.`} />,
    connectors: <EmptyState icon={ConnectIcon} title="No connectors on" body={`Attach connectors to ${bot.name} in Bot settings on your Mac.`} />,
  }[kind]

  return (
    <ScrimScrollView contentContainerStyle={styles.page}>
      <Text style={styles.note}>{kind === 'tasks' ? 'Run or change these on the Scheduled tasks page or your Mac.' : 'Change these in Bot settings on your Mac.'}</Text>
      {items.length === 0 ? empty : <View style={[styles.rows, kind !== 'tasks' && styles.plugins]}>{items}</View>}
    </ScrimScrollView>
  )
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, width: '100%', maxWidth: 760, alignSelf: 'center', gap: spacing.lg, padding: spacing.lg, paddingBottom: 48 },
  note: { color: colors.muted, fontFamily: fonts.sans, fontSize: 15, lineHeight: 21 },
  rows: { gap: spacing.xs },
  // A plugin row pads its own tile, so the list hangs it on the page edge as Plugins does.
  plugins: { marginHorizontal: -spacing.sm },
})
