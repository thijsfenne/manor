import type { McpServerDraft } from '@manor/contracts'

export const PAPER_MCP_NAME = 'paper'
export const PAPER_DESKTOP_URL = 'http://127.0.0.1:29979/mcp'

/**
 * Paper exposes its MCP from the desktop app while the app runs, with or without a file open.
 * There is no credential in the row; attachment remains the per-persona gate.
 */
export function paperMcpDraft(): McpServerDraft {
  return {
    name: PAPER_MCP_NAME,
    command: '',
    args: [],
    envKeys: [],
    url: PAPER_DESKTOP_URL,
    description: 'Create and edit designs in Paper Desktop. Manor starts Paper when a tool is called. With no file open, open or create one first.',
    writes: true,
    effectPolicy: 'trusted',
  }
}

/** Whether a row is the desktop connector Manor can start the app for. */
export function isPaperDesktop(server: { name: string; url?: string }): boolean {
  return server.name === PAPER_MCP_NAME && server.url === PAPER_DESKTOP_URL
}
