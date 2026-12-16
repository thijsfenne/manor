import type { NavDestination } from './navDestination'
import type { RightPanelId } from './useRightPanel'

/**
 * Loads a screen's code as the pointer reaches the door that opens it, so the click does
 * not wait for it, and no screen is held in memory before anyone goes near it. Each entry
 * names the module its screen is lazily loaded from. Loading one again costs nothing, and
 * a load that fails here is the screen's own to report when it opens.
 */
type Loader = () => Promise<unknown>
const preload = (load: Loader | undefined) => void load?.().catch(() => undefined)

const DESTINATION_LOADERS: Partial<Record<NavDestination, Loader>> = {
  mail: () => import('./components/mail/MailView'),
  knowledge: () => import('./components/knowledge/KnowledgePanel'),
  design: () => import('./canvas/DesignPage'),
  routines: () => import('./components/routines/RoutinesView'),
  browser: () => import('./components/BrowserPanel'),
  reminders: () => import('./components/reminders/RemindersView'),
  artifacts: () => import('./components/artifacts/ArtifactsView'),
  plugins: () => Promise.all([
    import('./components/connectors/ConnectorsView'),
    import('./components/skills/SkillsView'),
    import('./components/suggestions/SuggestionsView'),
  ]),
}

const RIGHT_PANEL_LOADERS: Partial<Record<RightPanelId, Loader>> = {
  files: () => import('./components/RepoFilesPanel'),
  knowledge: () => import('./components/knowledge/KnowledgePanel'),
  runs: () => import('./components/routines/RoutineRunsPanel'),
  diff: () => import('./components/session/DiffPanel'),
  canvas: () => import('./canvas/CanvasPanel'),
  browser: () => import('./components/BrowserPanel'),
  side: () => import('./components/SideChatPanel'),
  simulator: () => import('./components/SimulatorPanel'),
  agent: () => import('./components/agents/AgentSettingsPanel'),
}

export const preloadDestination = (destination: NavDestination) => preload(DESTINATION_LOADERS[destination])
export const preloadRightPanel = (panel: RightPanelId) => preload(RIGHT_PANEL_LOADERS[panel])
export const preloadUsage = () => preload(() => import('./components/usage/UsageView'))
export const preloadSettings = () => preload(() => import('./components/settings/SettingsHost'))
