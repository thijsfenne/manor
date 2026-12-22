#!/usr/bin/env node
/**
 * Stands in for a provider CLI in `scripts/bench-server.mjs`, so a turn starts every
 * process Manor starts for a real one and spends nothing. It reads Claude's stream-json
 * input, connects to each MCP server in `--mcp-config` the way the CLI does (initialize,
 * then tools/list), calls the tools the message names as `call:<server>.<tool>`, stays
 * busy for `hold:<ms>` and answers.
 */
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const argv = process.argv.slice(2)
if (argv.includes('--version')) {
  console.log('2.1.999 (Claude Code)')
  process.exit(0)
}
if (!argv.includes('--print')) {
  console.log(JSON.stringify({ loggedIn: false }))
  process.exit(0)
}

const started = Date.now()
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const send = (line) => process.stdout.write(`${JSON.stringify(line)}\n`)
const fill = (value) => value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, key) => process.env[key] ?? whole)

function stdioServer(config) {
  const env = { ...process.env, ...Object.fromEntries(Object.entries(config.env ?? {}).map(([key, value]) => [key, fill(value)])) }
  const child = spawn(config.command, config.args ?? [], { env, stdio: ['pipe', 'pipe', 'ignore'] })
  const waiting = new Map()
  let next = 0
  const gone = () => {
    for (const settle of waiting.values()) settle({ error: { message: 'connector closed' } })
    waiting.clear()
  }
  child.on('error', gone)
  child.on('close', gone)
  child.stdin.on('error', () => {})
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    waiting.get(message.id)?.(message)
    waiting.delete(message.id)
  })
  return {
    rpc: (method, params) => new Promise((done) => {
      const id = (next += 1)
      waiting.set(id, done)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    }),
    close: () => child.stdin.end(),
  }
}

function httpServer(config) {
  const headers = Object.fromEntries(Object.entries(config.headers ?? {}).map(([key, value]) => [key, fill(value)]))
  let next = 0
  return {
    rpc: async (method, params) => {
      const response = await fetch(config.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify({ jsonrpc: '2.0', id: (next += 1), method, params }),
      })
      const text = await response.text()
      if (!response.ok) return { error: { message: `HTTP ${response.status}` } }
      const data = /^data: (.*)$/m.exec(text)?.[1] ?? text
      return JSON.parse(data)
    },
    close: () => {},
  }
}

const configAt = argv.indexOf('--mcp-config')
const configs = configAt === -1 ? {} : JSON.parse(argv[configAt + 1]).mcpServers
const servers = new Map()
const failures = []
const connected = Promise.all(Object.entries(configs).map(async ([name, config]) => {
  const server = config.url === undefined ? stdioServer(config) : httpServer(config)
  servers.set(name, server)
  const ready = await server.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bench', version: '1' } })
  const listed = await server.rpc('tools/list', {})
  if (ready.error !== undefined || !Array.isArray(listed.result?.tools)) {
    failures.push(`${name}: ${ready.error?.message ?? listed.error?.message ?? 'no tools'}`)
  }
}))

const session = `bench-${process.pid}`
const usage = { input_tokens: 800, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 60 }
const model = 'claude-opus-4-8'

async function turn(text) {
  send({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: session, tools: [], mcp_servers: [], model, permissionMode: 'default' })
  await connected
  const connectedMs = Date.now() - started
  // Once each: the prompt of a reseeded session repeats the older messages.
  for (const called of new Set(text.match(/call:[\w-]+\.[\w-]+/g))) {
    const [name, tool] = called.slice('call:'.length).split('.')
    const reply = await servers.get(name)?.rpc('tools/call', { name: tool, arguments: {} })
    if (reply === undefined || reply.error !== undefined || reply.result?.isError === true) {
      failures.push(`${name}.${tool}: ${reply?.error?.message ?? reply?.result?.content?.[0]?.text ?? 'not attached'}`)
    }
  }
  const id = `msg_${process.pid}_${Date.now()}`
  const stream = (event) => send({ type: 'stream_event', session_id: session, parent_tool_use_id: null, event })
  stream({ type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage } })
  stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  const until = Date.now() + Number(/hold:(\d+)/.exec(text)?.[1] ?? 0)
  let reply = ''
  do {
    reply += 'one more part of the answer '
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'one more part of the answer ' } })
    if (Date.now() < until) await sleep(50)
  } while (Date.now() < until)
  stream({ type: 'content_block_stop', index: 0 })
  const message = { id, type: 'message', role: 'assistant', model, content: [{ type: 'text', text: reply }], stop_reason: 'end_turn', stop_sequence: null, usage }
  send({ type: 'assistant', session_id: session, parent_tool_use_id: null, message })
  send({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: reply, session_id: session, total_cost_usd: 0, usage })
  // Beside this file, since the CLI's minimal environment carries no bench setting.
  const log = new URL('./turns.jsonl', import.meta.url)
  appendFileSync(log, `${JSON.stringify({ pid: process.pid, servers: Object.keys(configs), connectedMs, failures })}\n`)
}

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line)
  if (message.type !== 'user') continue
  const content = message.message.content
  await turn(typeof content === 'string' ? content : content.map((part) => part.text ?? '').join('\n'))
}
for (const server of servers.values()) server.close()
process.exit(0)
