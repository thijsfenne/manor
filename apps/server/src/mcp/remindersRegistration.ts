import type { McpServerConfig, McpServerDraft } from '@manor/contracts'
import type { Store } from '../store.js'
import { remindersBinaries } from '../reminders.js'
import { builtInMcpArgs, nodeRuntimeEnvKeys } from './browserAttachment.js'
import { EVENTKIT_HELPER_ENV, eventkitArgs } from './eventkit.js'
import { reconcileDerivedServer } from './mailRegistration.js'
import { APPLE_REMINDERS_MCP_NAME } from './remindersWrite.js'

/**
 * The EventKit helper of this app, only on a Mac that has neither Reminders CLI: those
 * read sections and assignees, which EventKit does not have.
 */
function plainHelper(): string | undefined {
  const { remctl, remindctl } = remindersBinaries()
  return remctl === undefined && remindctl === undefined ? process.env[EVENTKIT_HELPER_ENV] : undefined
}

/** Whether anything here can read Reminders: one of the CLIs, or this app's helper. */
export function remindersReachable(): boolean {
  const { remctl, remindctl } = remindersBinaries()
  return remctl !== undefined || remindctl !== undefined || plainHelper() !== undefined
}

/**
 * The registry row for Apple Reminders. A row rather than a built-in so which
 * personas hold the user's reminders stays their per-persona call. Creating runs without a
 * card; completing and deleting ask a human through the broker's always-ask list
 * whatever the row says.
 */
export function remindersMcpDraft(
  runtime: { execPath?: string; execArgv?: readonly string[]; entryPath?: string } = {},
  helper: string | undefined = plainHelper(),
): McpServerDraft {
  return {
    name: APPLE_REMINDERS_MCP_NAME,
    command: runtime.execPath ?? process.execPath,
    args: [...builtInMcpArgs('reminders', runtime), ...(helper === undefined ? [] : eventkitArgs(helper))],
    // RemCTL lives under ~/bin and both CLIs resolve their state under HOME.
    // The shared list names reach the connector's own process, where deletes are refused.
    envKeys: ['HOME', 'MANOR_REMINDERS_SHARED_LISTS', ...nodeRuntimeEnvKeys()],
    description: 'Read and create the user’s Apple Reminders, and complete or delete one after their approval. Cannot edit.',
    writes: true,
    effectPolicy: 'confirm_writes',
  }
}

/** Re-points the derived row at this runtime at startup, exactly like the mail rows. Never fatal. */
export function reconcileRemindersServer(
  store: Store,
  registry: readonly McpServerConfig[],
): Promise<McpServerConfig[]> {
  return reconcileDerivedServer(store, registry, remindersMcpDraft())
}
