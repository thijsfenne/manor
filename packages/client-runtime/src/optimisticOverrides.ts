import type { ChatOverride } from '@manor/contracts'
import { withOverride } from './runtimeChoices'

export interface OptimisticChatOverride {
  requestId: string
  agentId: string
  override: ChatOverride
}

/** Replays client-side choices over the last server document while requests settle. */
export function withOptimisticOverrides(
  base: Record<string, ChatOverride>,
  pending: readonly OptimisticChatOverride[],
): Record<string, ChatOverride> {
  let current = base
  for (const change of pending) current = withOverride(current, change.agentId, change.override)
  return current
}
