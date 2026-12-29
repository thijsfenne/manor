import { useMemo } from 'react'
import type { HouseSettings } from '@manor/contracts'
import { desktopPermissions } from '../../desktopBrowser'
import type { Manor } from '../../useWorkspace'
import { COMPOSIO_SERVER_NAME } from '../connectors/composioCatalogue'
import { Onboarding } from './Onboarding'

/** The onboarding wired to the workspace. */
export function OnboardingHost({ manor, settings, leaving }: { manor: Manor; settings: HouseSettings; leaving: boolean }) {
  const { workspace, checkProviders, signInProvider, cancelProviderSignIn, installProvider, cancelApp, listAppConnections } = manor
  const composioRow = workspace.mcpServers.find(({ name }) => name === COMPOSIO_SERVER_NAME)
  const subscriptions = useMemo(
    () => ({ onCheck: checkProviders, onSignIn: signInProvider, onCancelSignIn: cancelProviderSignIn, onInstall: installProvider }),
    [checkProviders, signInProvider, cancelProviderSignIn, installProvider],
  )
  const appActions = useMemo(() => ({ onCancel: cancelApp, onRefresh: listAppConnections }), [cancelApp, listAppConnections])
  return (
    <Onboarding
      settings={settings}
      profile={workspace.profile}
      aboutYou={workspace.aboutYou}
      connections={workspace.providerConnections}
      bots={workspace.bots}
      apps={workspace.appConnections}
      composio={{
        live: manor.status === 'live',
        hasKey: workspace.composioKey !== null && workspace.composioKey !== 'none',
        attached: composioRow !== undefined && workspace.bots[0]?.mcpServers.some(({ serverId }) => serverId === composioRow.id) === true,
        onSaveKey: manor.setComposioKey,
      }}
      permissions={desktopPermissions()}
      requestEvents={manor.requestEvents}
      subscriptions={subscriptions}
      appActions={appActions}
      onConnectApp={manor.connectApp}
      onAskAboutYou={manor.getAboutYou}
      onSaveAboutYou={manor.saveAboutYou}
      onSaveSettings={manor.saveHouseSettings}
      onSaveBot={manor.saveBot}
      onBegin={manor.beginFirstChat}
      leaving={leaving}
    />
  )
}
