import type { ReactNode } from 'react'
import { appsBinding } from '../connectors/AppTiles'
import { composioBinding } from '../connectors/composioCatalogue'
import type { ProviderUpdate } from '@manor/contracts'
import { retryableLazy } from '../RecoveryBoundary'
import type { Manor } from '../../useWorkspace'
import type { ThemeChoice } from '../../useTheme'
import type { SettingsController } from '../../useSettings'
import { BotsPage } from './BotsPage'
import { MailPage } from './MailPage'
import { ModelsPage } from './ModelsPage'
import { AutoRulesPage } from './AutoRulesPage'
import { ContextFilesPage } from './ContextFilesPage'
import { AppearancePage, GeneralPage, KeybindingsPage } from './PersonalPages'
import type { SettingsLocation } from './sections'
import { PanelsPage } from './PanelsPage'
import { PhonePage } from './PhonePage'
import { PermissionsPage } from './PermissionsPage'
import { QuickAskPage } from './QuickAskPage'
import { StoragePage } from './StoragePage'
import { SubagentsPage } from './SubagentsPage'
import { VoicePage } from './VoicePage'
import { AboutPage, MemoryPage, ProvidersPage } from './SystemPages'
import { desktopPermissions, desktopQuickAsk } from '../../desktopBrowser'

const ConnectorsView = retryableLazy(() => import('../connectors/ConnectorsView').then((module) => module.ConnectorsView))
const SkillsView = retryableLazy(() => import('../skills/SkillsView').then((module) => module.SkillsView))

interface SettingsHostProps {
  location: SettingsLocation
  settings: SettingsController
  manor: Manor
  theme: { choice: ThemeChoice; set: (choice: ThemeChoice) => void }
  account?: { onForget: () => void }
  providerUpdates: readonly ProviderUpdate[]
  /** The New bot door, which leaves Settings for the short form. */
  onNewBot: () => void
  /** Leaves Settings for the bot's DM with its settings open, or opens them here. */
  onEditBot: (botId: string) => void
  /** Dialogs inside the reused registry views own the shared notice while open. */
  onDialogChange: (open: boolean) => void
}

/** The open Settings page, each reading and writing the setting it names. `SettingsView` is the modal around it. */
export function SettingsHost({
  location,
  settings,
  manor,
  theme,
  account,
  providerUpdates,
  onNewBot,
  onEditBot,
  onDialogChange,
}: SettingsHostProps) {
  const { workspace } = manor
  const common = { notice: workspace.notice, onDismissNotice: manor.dismissNotice }

  const page = (): ReactNode => {
    switch (location.section) {
      case 'general':
        return (
          <GeneralPage
            profile={workspace.profile}
            requestEvents={manor.requestEvents}
            onSaveProfile={manor.saveProfile}
            settings={workspace.houseSettings}
            onSaveSettings={manor.saveHouseSettings}
            info={workspace.systemInfo}
            onRequestInfo={manor.requestSystemInfo}
            {...common}
          />
        )
      case 'appearance':
        return <AppearancePage choice={theme.choice} onChange={theme.set} settings={workspace.houseSettings} onSaveSettings={manor.saveHouseSettings} />
      case 'keybindings':
        return <KeybindingsPage />
      case 'voice':
        return <VoicePage settings={workspace.houseSettings} onSave={manor.saveHouseSettings} />
      case 'bots':
        return (
          <BotsPage
            botId={location.botId}
            chats={workspace.chats}
            bots={workspace.bots}
            registry={workspace.mcpServers}
            skills={workspace.skills}
            routines={workspace.routines}
            subagentPolicy={workspace.subagentPolicy}
            status={manor.status}
            requestEvents={manor.requestEvents}
            onSelect={(botId) => settings.open('bots', botId)}
            onOpenDm={onEditBot}
            onNewBot={onNewBot}
            onSaveBot={manor.saveBot}
            onDeleteBot={manor.deleteBot}
            onSaveSubagentPolicy={manor.saveSubagentPolicy}
            onRequestSubagentPolicy={manor.requestSubagentPolicy}
            onLoadNotes={manor.getBotNotes}
          />
        )
      case 'context':
        return (
          <ContextFilesPage
            files={workspace.contextFiles}
            requestEvents={manor.requestEvents}
            onRequest={manor.requestContextFiles}
            onSave={manor.saveContextFile}
            onCreate={manor.createContextFile}
            onDirtyChange={settings.reportDirty}
            {...common}
          />
        )
      case 'auto':
        return (
          <AutoRulesPage
            rules={workspace.autoRules}
            requestEvents={manor.requestEvents}
            onSave={manor.saveAutoRules}
            onRequest={manor.requestAutoRules}
            onDirtyChange={settings.reportDirty}
            {...common}
          />
        )
      case 'subagents':
        return (
          <SubagentsPage
            policy={workspace.subagentPolicy}
            onRequest={manor.requestSubagentPolicy}
            onSave={(policy) => manor.saveSubagentPolicy(policy)}
            {...common}
          />
        )
      case 'models':
        return (
          <ModelsPage
            settings={workspace.houseSettings}
            connections={workspace.providerConnections}
            onCheck={manor.checkProviders}
            onSave={(next) => manor.saveHouseSettings(next)}
            {...common}
          />
        )
      case 'providers':
        return (
          <ProvidersPage
            info={workspace.systemInfo}
            updates={providerUpdates}
            connections={workspace.providerConnections}
            onRequest={manor.requestSystemInfo}
            onUpdate={manor.updateProviders}
            onCheck={manor.checkProviders}
            onSignIn={manor.signInProvider}
            onCancelSignIn={manor.cancelProviderSignIn}
            onInstall={manor.installProvider}
            onSignOut={manor.signOutProvider}
          />
        )
      case 'memory':
        return (
          <MemoryPage
            info={workspace.systemInfo}
            settings={workspace.houseSettings}
            connections={workspace.providerConnections}
            onRequest={manor.requestSystemInfo}
            onCheck={manor.checkProviders}
            onSave={manor.saveHouseSettings}
            onReveal={manor.revealFolder}
          />
        )
      case 'connections':
        return (
          <ConnectorsView
            bots={workspace.bots}
            registry={workspace.mcpServers}
            hostStatuses={workspace.mcpHostStatuses}
            mymind={workspace.artifacts.connection}
            requestEvents={manor.requestEvents}
            onSave={manor.saveMcpServer}
            onVerify={manor.verifyMcpServer}
            onVerifyMyMind={manor.verifyMyMind}
            onDelete={manor.deleteMcpServer}
            onDialogChange={onDialogChange}
            live={manor.status === 'live'}
            composio={composioBinding(manor)}
            apps={appsBinding(manor)}
            envFile={workspace.systemInfo?.envFile}
            onRequestInfo={manor.requestSystemInfo}
            {...common}
          />
        )
      case 'skills':
        return (
          <SkillsView
            bots={workspace.bots}
            skills={workspace.skills}
            candidates={workspace.skillCandidates}
            requestEvents={manor.requestEvents}
            onListCandidates={manor.listSkillCandidates}
            onImport={manor.importSkill}
            onDelete={manor.deleteSkill}
            onDialogChange={onDialogChange}
            {...common}
          />
        )
      case 'phone':
        return (
          <PhonePage
            access={workspace.phoneAccess}
            pairingLink={workspace.pairingLink}
            bots={workspace.bots}
            {...(account === undefined ? {} : { account })}
            requestEvents={manor.requestEvents}
            onRequest={manor.requestPhoneAccess}
            onSetServing={manor.setTailscaleServe}
            onCreateLink={manor.createPairingLink}
            onRevoke={manor.revokeDevice}
            {...common}
          />
        )
      case 'panels':
        return (
          <PanelsPage
            settings={workspace.houseSettings}
            simulator={workspace.simulator}
            connected={manor.status === 'live'}
            onSave={manor.saveHouseSettings}
            onSimulatorAction={manor.simulatorAction}
            {...common}
          />
        )
      case 'mail':
        return (
          <MailPage
            settings={workspace.houseSettings}
            bots={workspace.bots}
            requestEvents={manor.requestEvents}
            onSave={manor.saveHouseSettings}
            onDirtyChange={settings.reportDirty}
            {...common}
          />
        )
      case 'permissions':
        return <PermissionsPage bridge={desktopPermissions()} />
      case 'quick-ask':
        return <QuickAskPage bridge={desktopQuickAsk()} />
      case 'storage':
        return (
          <StoragePage
            settings={workspace.houseSettings}
            archivedAt={workspace.chats.flatMap((chat) => chat.kind === 'project' && chat.archivedAt !== null ? [chat.archivedAt] : [])}
            requestEvents={manor.requestEvents}
            onSave={manor.saveHouseSettings}
            {...common}
          />
        )
      case 'about':
        return <AboutPage info={workspace.systemInfo} onRequest={manor.requestSystemInfo} onRevealLog={manor.revealLog} {...common} />
    }
  }

  // Keyed per page, so a page's own draft never carries into the next one.
  return <div key={location.section} className="h-full min-h-0">{page()}</div>
}
