import type { AttachedMcpServer } from '@manor/contracts'
import { CANVAS_TOOL_NAMES } from '../canvasTool.js'

export const CANVAS_BROKER_CAPABILITY_ENV = 'MANOR_CANVAS_BROKER_CAPABILITY'
export const BUILT_IN_CANVAS_MCP_NAME = 'canvas'

export function canvasMcpAttachment(
  brokerUrl: string,
  capability: string,
): AttachedMcpServer {
  return {
    server: {
      id: 'builtin_canvas',
      name: BUILT_IN_CANVAS_MCP_NAME,
      command: '',
      args: ['--broker-url', brokerUrl],
      envKeys: [],
      description: 'Read, draw, edit, remove and view the static design frames on this conversation’s canvas.',
      writes: true,
      effectPolicy: 'trusted',
      tools: [...CANVAS_TOOL_NAMES],
      readOnlyTools: ['read_canvas', 'view_frame'],
      schemaChars: 0,
    },
    disabledTools: [],
    runtimeEnv: { [CANVAS_BROKER_CAPABILITY_ENV]: capability },
  }
}
