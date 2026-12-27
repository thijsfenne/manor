/*
 * THESIS: A DM's Library is the Mac's library for that bot, behind the chat or its bot overview, with the viewer for the quick look.
 * FIRST VIEWPORT: Back to the chat, the title Library, the All / Media / Files chips and this week's rows.
 */
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { useCallback } from 'react'

import { ConnectGate } from '@/components/ConnectGate'
import { FileLibrary } from '@/components/FileLibrary'
import { SectionScaffold } from '@/components/SectionScaffold'
import { leaveEventReveal } from '@/lib/threadReveal'
import { useBenchScreen } from '@/lib/bench'
import { useWorkspace, useWorkspaceSocket } from '@/providers/WorkspaceProvider'

export default function DmFilesScreen() {
  return (
    <ConnectGate>
      <DmFiles />
    </ConnectGate>
  )
}

function DmFiles() {
  const { chatId } = useLocalSearchParams<{ chatId: string }>()
  const { workspace, status, getDmFiles } = useWorkspace()
  const back = () => (router.canGoBack() ? router.back() : router.replace({ pathname: '/chat/[id]', params: { id: chatId } }))

  // Asked on focus, so coming back from the chat refreshes the list, and again once the
  // socket is live, since a request sent while it was down went nowhere.
  const botId = workspace.chats.find((chat) => chat.id === chatId)?.memberIds[0]
  const name = workspace.bots.find((bot) => bot.id === botId)?.name ?? 'this bot'
  const live = status === 'live'
  const socket = useWorkspaceSocket()
  useBenchScreen('files', workspace.dmFiles[chatId] !== undefined)
  useFocusEffect(useCallback(() => {
    if (live && socket > 0) getDmFiles(chatId)
  }, [live, socket, getDmFiles, chatId]))

  return (
    <SectionScaffold onBack={back} title="Library">
      <FileLibrary
        bots={workspace.bots}
        name={name}
        files={workspace.dmFiles[chatId]}
        onShowInChat={(eventId) => {
          leaveEventReveal(chatId, eventId)
          // Opened from the bot's overview too, so go to the chat itself rather than one step back.
          router.dismissTo({ pathname: '/chat/[id]', params: { id: chatId } })
        }}
      />
    </SectionScaffold>
  )
}
