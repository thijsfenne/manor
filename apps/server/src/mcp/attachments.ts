import type { BotConfig, AttachedMcpServer, McpServerConfig } from '@manor/contracts'
import { mcpHttpUrl } from '@manor/contracts'
import { FIGMA_REMOTE_URL } from './figmaAttachment.js'
import { accessTokenFor, mcpBearerEnvKey } from './oauth.js'

/**
 * A persona's attachments with their registry rows filled in, in registry order.
 *
 * An attachment naming a server the registry no longer has is dropped rather than
 * treated as an error. Deleting a server detaches it everywhere (see `Store`), so a
 * dangling id should not exist; if one ever does, the honest reading is "this persona
 * does not have that server" and a turn that refuses to start would be a worse
 * outcome than a turn that runs with one capability missing.
 *
 * Registry order rather than attachment order so the rendered argv is stable: the
 * Claude driver's `--mcp-config` becomes part of the request, and a config whose key
 * order shuffles between turns would invalidate the cached conversation prefix.
 */
export function resolveAttachments(
  bot: BotConfig,
  registry: readonly McpServerConfig[],
): AttachedMcpServer[] {
  if (bot.mcpServers.length === 0) return []
  const wanted = new Map(bot.mcpServers.map((attachment) => [attachment.serverId, attachment]))
  const resolved: AttachedMcpServer[] = []
  for (const server of registry) {
    const attachment = wanted.get(server.id)
    if (attachment === undefined || server.unavailable !== undefined) continue
    resolved.push({ server, disabledTools: [...attachment.disabledTools] })
  }
  return resolved
}

/**
 * Adds a live bearer from the on-disk OAuth store, never from the registry row. A Grok
 * turn gets no Figma login: Figma granted that one to Manor's Claude and Codex clients (`oauth.ts`).
 */
export async function withMcpOAuth(
  attached: readonly AttachedMcpServer[],
  driver: BotConfig['driver'],
): Promise<AttachedMcpServer[]> {
  return Promise.all(attached.map(async (item) => {
    const url = mcpHttpUrl(item.server)
    // A refresh that cannot reach its server costs this connector its login, never the turn.
    const token = url === undefined || (driver === 'grok' && url === FIGMA_REMOTE_URL) ? undefined : await accessTokenFor(url).catch(() => undefined)
    if (token === undefined) return item
    const key = mcpBearerEnvKey(item.server.name)
    return {
      ...item,
      runtimeEnv: { ...item.runtimeEnv, [key]: token },
    }
  }))
}
