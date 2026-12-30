import type { AttachedMcpServer } from '@manor/contracts'
import { DROP_TOOL_NAME, ORDER_TOOL_NAME, PLAN_TOOL_NAME, WORK_TOOL_NAME, type WorkToolRoom } from '../workTool.js'

export const WORK_BROKER_CAPABILITY_ENV = 'MANOR_WORK_BROKER_CAPABILITY'
export const BUILT_IN_WORK_MCP_NAME = 'work'

export function workMcpAttachment(
  brokerUrl: string,
  capability: string,
  room?: WorkToolRoom,
): AttachedMcpServer {
  return {
    server: {
      id: 'builtin_work',
      name: BUILT_IN_WORK_MCP_NAME,
      command: '',
      args: ['--broker-url', brokerUrl, ...(room === undefined ? [] : ['--room', room])],
      envKeys: [],
      description: room === 'track' || room === 'work-session'
        ? 'Add a Session to this Track, within the goal the user approved.'
        : 'Propose a Session for explicitly requested project work; this takes priority over in-Chat persona delegation.',
      writes: true,
      effectPolicy: 'trusted',
      tools: [WORK_TOOL_NAME, ...(room === 'project-thread' || room === 'track' ? [PLAN_TOOL_NAME] : []), ...(room === 'track' ? [DROP_TOOL_NAME, ORDER_TOOL_NAME] : [])],
      readOnlyTools: [],
      schemaChars: 0,
    },
    disabledTools: [],
    runtimeEnv: { [WORK_BROKER_CAPABILITY_ENV]: capability },
  }
}
