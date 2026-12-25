// A stdio MCP server that plays a case's connector from a JSON file:
//   { "instructions"?, "tools": [{ "name", "description", "inputSchema", "responses": [{ "when"?: "regex on the arguments", "text", "isError"? }] }] }
// Every call is written down; nothing leaves this process.
import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const [file, log, name] = process.argv.slice(2)
const spec = JSON.parse(readFileSync(file, 'utf8'))
const send = (id, body) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...body })}\n`)

createInterface({ input: process.stdin }).on('line', (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  const { id, method, params } = message
  if (id === undefined) return
  if (method === 'initialize') {
    return send(id, { result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name, version: '1' }, ...(spec.instructions ? { instructions: spec.instructions } : {}) } })
  }
  if (method === 'tools/list') return send(id, { result: { tools: spec.tools.map(({ responses: _, ...tool }) => tool) } })
  if (method === 'tools/call') {
    const tool = spec.tools.find((entry) => entry.name === params.name)
    const text = JSON.stringify(params.arguments ?? {})
    const answer = tool?.responses?.find((entry) => entry.when === undefined || new RegExp(entry.when, 'i').test(text)) ?? { text: 'No result.', isError: true }
    appendFileSync(log, `${JSON.stringify({ at: Date.now(), server: name, tool: params.name, arguments: params.arguments ?? {}, answer: answer.text })}\n`)
    return send(id, { result: { content: [{ type: 'text', text: answer.text }], ...(answer.isError ? { isError: true } : {}) } })
  }
  if (method === 'ping') return send(id, { result: {} })
  send(id, { error: { code: -32601, message: 'Unknown method' } })
})
