import type { McpServerConfig, McpServerDraft } from '@manor/contracts'
import type { Store } from '../store.js'
import { builtInMcpArgs, nodeRuntimeEnvKeys } from './browserAttachment.js'
import { APPLE_CALENDAR_MCP_NAME, CALENDAR_ENV_KEYS, ICLOUD_CALENDAR_MCP_NAME } from './calendarCreate.js'
import { EVENTKIT_HELPER_ENV, eventkitArgs } from './eventkit.js'
import { reconcileDerivedServer } from './mailRegistration.js'

/**
 * The registry row for the iCloud calendar. A row rather than a built-in for the
 * same reason as mail: it is a credential, and which personas hold it is the user's
 * per-persona call. `confirm_writes` is belt and braces; `create_event` stays a guarded
 * write whatever the row says, so an unattended turn never creates an event.
 */
export function calendarMcpDraft(
  runtime: { execPath?: string; execArgv?: readonly string[]; entryPath?: string } = {},
): McpServerDraft {
  return {
    name: ICLOUD_CALENDAR_MCP_NAME,
    command: runtime.execPath ?? process.execPath,
    args: builtInMcpArgs('calendar', runtime),
    envKeys: [...CALENDAR_ENV_KEYS, ...nodeRuntimeEnvKeys()],
    description: 'Read the user’s iCloud calendars, find free time, and create events. Cannot edit or delete.',
    writes: true,
    effectPolicy: 'confirm_writes',
  }
}

/**
 * The row for the calendars on this Mac, whatever accounts they come from. Undefined
 * outside the desktop app, which is where the EventKit helper lives.
 */
export function appleCalendarMcpDraft(helper = process.env[EVENTKIT_HELPER_ENV]): McpServerDraft | undefined {
  if (helper === undefined) return undefined
  return {
    name: APPLE_CALENDAR_MCP_NAME,
    command: process.execPath,
    args: [...builtInMcpArgs('calendar'), ...eventkitArgs(helper)],
    envKeys: nodeRuntimeEnvKeys(),
    description: 'Read the calendars on the user’s Mac, find free time, and create events. Cannot edit or delete.',
    writes: true,
    effectPolicy: 'confirm_writes',
  }
}

/** Re-points the derived rows at this runtime at startup, exactly like the mail rows. Never fatal. */
export async function reconcileCalendarServer(
  store: Store,
  registry: readonly McpServerConfig[],
): Promise<McpServerConfig[]> {
  const reconciled = await reconcileDerivedServer(store, registry, calendarMcpDraft())
  const mac = appleCalendarMcpDraft()
  return mac === undefined ? reconciled : reconcileDerivedServer(store, reconciled, mac)
}
