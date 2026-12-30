#!/usr/bin/env node
// Stands in for `claude` on the eval server's PATH. It records what Manor asked for, applies the
// case's and variant's overrides, and then runs the real CLI. Side jobs (titles, daily log, summaries) are answered without a model.
import { spawn } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import path from 'node:path'

const run = process.env.HOME === undefined ? '' : path.dirname(process.env.HOME)
const setup = JSON.parse(readFileSync(path.join(run, 'shim.json'), 'utf8'))
const args = process.argv.slice(2)
const at = (flag) => { const index = args.indexOf(flag); return index === -1 ? undefined : index + 1 }

const mcpNames = () => { const index = at('--mcp-config'); return index === undefined ? [] : Object.keys(JSON.parse(args[index]).mcpServers) }

const real = (argv) => {
  // The CLI's own scratch folder is shared by every session on this Mac; a run gets one of its own.
  const child = spawn(setup.claude, argv, { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, CLAUDE_CODE_TMPDIR: path.join(run, 'tmp') } })
  process.stdin.pipe(child.stdin)
  child.stdin.on('error', () => {})
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => child.kill(signal))
  child.on('close', (code) => { process.exitCode = code ?? 1 })
  return child
}

const promptAt = at('--system-prompt')
if (promptAt === undefined) {
  // Only questions about the installed CLI pass; an update or a sign-in never does.
  const harmless = args.includes('--version') || (args[0] === 'auth' && args[1] === 'status') || args.includes('--print')
  if (!harmless) process.exit(1)
  real(args).stdout.pipe(process.stdout)
} else if (args[promptAt].includes(setup.childMarker)) {
  // A delegated child: the case says what it reports, so the lead is what a run measures.
  createInterface({ input: process.stdin }).once('line', async (task) => {
    appendFileSync(path.join(run, 'children.jsonl'), `${JSON.stringify({ model: args[at('--model')], prompt: args[promptAt], task })}\n`)
    const session_id = randomUUID()
    const { text: reply = 'No findings.', seconds = 0 } = setup.childReplies.find((entry) => entry.when === undefined || new RegExp(entry.when, 'i').test(task)) ?? {}
    const say = (event) => process.stdout.write(`${JSON.stringify({ ...event, session_id })}\n`)
    say({ type: 'system', subtype: 'init', model: args[at('--model')], tools: [], mcp_servers: [] })
    // As long as a real one takes, for a case about what a lead does meanwhile.
    // It speaks once a minute, because Manor takes a silent child for a stalled one.
    for (let left = seconds; left > 0; left -= 60) {
      say({ type: 'assistant', message: { id: `msg_${session_id}_${left}`, role: 'assistant', type: 'message', model: args[at('--model')], content: [{ type: 'text', text: 'Still reading.' }], usage: { input_tokens: 1, output_tokens: 1 } } })
      await new Promise((resolve) => setTimeout(resolve, Math.min(left, 60) * 1000))
    }
    say({ type: 'assistant', message: { id: `msg_${session_id}`, role: 'assistant', type: 'message', model: args[at('--model')], content: [{ type: 'text', text: reply }], usage: { input_tokens: 1, output_tokens: 1 } } })
    say({ type: 'result', subtype: 'success', is_error: false, result: reply, usage: { input_tokens: 1, output_tokens: 1 }, num_turns: 1, duration_ms: 1 })
    process.exit(0)
  })
} else if (setup.sessionMarker !== undefined && args[promptAt].includes(setup.sessionMarker)) {
  // A Session of the Track a case is about: it takes its message and stays at work, without a model.
  const session_id = randomUUID()
  const say = (event) => process.stdout.write(`${JSON.stringify({ ...event, session_id })}\n`)
  say({ type: 'system', subtype: 'init', model: args[at('--model')], tools: [], mcp_servers: [] })
  const work = () => say({ type: 'assistant', message: { id: `msg_${randomUUID()}`, role: 'assistant', type: 'message', model: args[at('--model')], content: [{ type: 'text', text: 'Working on it.' }], usage: { input_tokens: 1, output_tokens: 1 } } })
  createInterface({ input: process.stdin }).once('line', work)
  setInterval(work, 60_000)
} else if (mcpNames().length === 0) {
  // A side job. Its caller falls back to a plain answer when no provider can do it.
  process.stdin.resume()
  process.stderr.write('Side jobs are off in the eval.\n')
  process.exit(1)
} else {
  let prompt = args[promptAt]
  for (const { find, replace } of setup.promptEdits) {
    if (!prompt.includes(find)) { process.stderr.write(`Eval override: the prompt has no "${find.slice(0, 80)}"\n`); process.exit(1) }
    prompt = prompt.split(find).join(replace)
  }
  if (setup.promptAppend) prompt += `\n\n${setup.promptAppend}`
  if (setup.prompt) prompt = setup.prompt
  args[promptAt] = prompt
  const mcpAt = at('--mcp-config')
  const kept = []
  if (mcpAt !== undefined) {
    const config = JSON.parse(args[mcpAt])
    for (const [name, server] of Object.entries(config.mcpServers)) {
      kept.push(name)
      // Manor's own servers go past the override proxy, which edits their tool descriptions.
      if (setup.toolProxy && server.url) server.url = `${setup.toolProxy}/${encodeURIComponent(name)}/${encodeURIComponent(server.url)}`
    }
    args[mcpAt] = JSON.stringify(config)
  }
  const n = existsSync(path.join(run, 'calls.jsonl')) ? readFileSync(path.join(run, 'calls.jsonl'), 'utf8').split('\n').length : 1
  const value = (flag) => { const index = at(flag); return index === undefined ? undefined : args[index] }
  writeFileSync(path.join(run, `prompt-${n}.md`), prompt)
  appendFileSync(path.join(run, 'calls.jsonl'), `${JSON.stringify({ n, model: value('--model'), effort: value('--effort'), resume: value('--resume'), servers: kept, promptChars: prompt.length })}\n`)
  process.stdin.on('data', (chunk) => appendFileSync(path.join(run, `stdin-${n}.jsonl`), chunk))
  const child = real(args)
  child.stdout.on('data', (chunk) => { appendFileSync(path.join(run, `stream-${n}.jsonl`), chunk); process.stdout.write(chunk) })
}
