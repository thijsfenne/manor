/**
 * A third-party stdio connector for `scripts/bench-server.mjs`: plain Node, no state, and
 * as many tools as a typical one lists.
 */
import { createInterface } from 'node:readline'

const tools = Array.from({ length: 30 }, (_, index) => ({
  name: index === 0 ? 'read' : `tool_${index}`,
  description: `Bench tool ${index}. ${'It does what its name says and nothing else. '.repeat(6)}`,
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { id: { type: 'string' }, limit: { type: 'number' } } },
}))
const RESULTS = {
  initialize: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'bench', version: '1' } },
  'tools/list': { tools },
  'tools/call': { content: [{ type: 'text', text: 'done' }] },
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  if (message.id === undefined) return
  const result = RESULTS[message.method]
  const reply = result === undefined ? { error: { code: -32601, message: 'Unknown method.' } } : { result }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...reply })}\n`)
})
