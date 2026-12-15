#!/usr/bin/env node
// A stand-in for Google's Antigravity CLI: the same Agent Client Protocol conversation,
// no network and no account. What it does is picked by words in the prompt and by
// `.fake-agy.json` in HOME, which also plays the part of the signed-in account.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { createInterface } from 'node:readline'

const stateFile = path.join(process.env.HOME, '.fake-agy.json')
const logFile = path.join(process.env.HOME, '.fake-agy.log')
const read = () => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {})
const save = (change) => writeFileSync(stateFile, JSON.stringify({ ...read(), ...change }))
const state = { version: '1.5.22', signedIn: true, sessions: [], append: true, ...read() }
const log = (entry) => appendFileSync(logFile, `${JSON.stringify(entry)}\n`)

const [command, ...args] = process.argv.slice(2)
if (command === '--version') {
  console.log(`agy ${state.version}`)
  process.exit(0)
}
if (command === 'usage') {
  if (state.usage === undefined) {
    console.error('could not read usage')
    process.exit(1)
  }
  console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: state.usage } } }))
  process.exit(0)
}
if (command !== 'acp') process.exit(2)
log({ start: args, cwd: process.cwd(), env: Object.keys(process.env) })

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const update = (sessionId, change) => send({ method: 'session/update', params: { sessionId, update: change } })
const say = (sessionId, text) => update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
const waiting = new Map()
let askId = 1000
const ask = (method, params) => new Promise((resolve) => {
  askId += 1
  waiting.set(askId, resolve)
  send({ id: askId, method, params })
})
const permission = (sessionId, toolCall) => ask('session/request_permission', {
  sessionId,
  toolCall,
  options: [
    { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
    { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'no', name: 'Reject', kind: 'reject_once' },
  ],
}).then((answer) => answer.result?.outcome?.optionId)

const MODELS = [
  { value: 'gemini-flash', name: 'Gemini Flash' },
  { value: 'gemini-pro', name: 'Gemini Pro' },
]
const THINKING = { 'gemini-flash': ['low', 'high'], 'gemini-pro': ['low', 'medium', 'high', 'extra', 'max'] }
let model = 'gemini-flash'
let thinking = 'high'
const configOptions = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: state.models ?? MODELS },
  { id: 'thinking', name: 'Thinking level', category: 'thought_level', type: 'select', currentValue: thinking, options: (THINKING[model] ?? []).map((value) => ({ value, name: value })) },
]

const error = (code, message, data) => Object.assign(new Error(message), { code, data })
const needAccount = () => {
  if (state.signedIn !== true) throw error(-32000, 'Authentication required')
  if (state.restricted === true) throw error(-32000, 'Request failed', { details: 'PERMISSION_DENIED (code 403): reason: VALIDATION_REQUIRED' })
}

let cancel
/** Ends the prompt that waits on a slow command, when one does. */
let endSlow
/** Ends the prompt whose history filled up, once Manor asks to compact it. */
let endFull
/** Ends `/compact` before its compaction is done, once a message joins it. */
let endCompact
/** A compaction ended the work, and only a next prompt takes it up again. */
let cutOff = false
const prompt = async ({ sessionId, prompt: blocks }) => {
  const text = blocks.filter((block) => block.type === 'text').map((block) => block.text).join('')
  const has = (word) => text.slice(text.lastIndexOf('FAKE')).includes(word)
  const tool = (change) => update(sessionId, { sessionUpdate: 'tool_call', status: 'pending', ...change })
  const after = (change) => update(sessionId, { sessionUpdate: 'tool_call_update', ...change })
  if (endSlow !== undefined) {
    const answer = endSlow
    if (state.steering === 'silent') return new Promise(() => {})
    if (state.steering === 'refused first') {
      state.steering = undefined
      throw error(-32600, 'a prompt is running')
    }
    endSlow = undefined
    if (state.steering === 'refused') {
      setTimeout(() => {
        say(sessionId, 'Alone.')
        answer({ stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 1 } })
      }, 50)
      throw error(-32600, 'a prompt is running')
    }
    answer({ stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 1 } })
    await new Promise((resolve) => { setTimeout(resolve, state.steeredMs ?? 50) })
    if (state.steering === 'fails') throw error(-32603, 'lost it')
    after({ toolCallId: 'slow', status: 'completed' })
    say(sessionId, 'Both done.')
    return { stopReason: 'end_turn', usage: { inputTokens: 7, outputTokens: 2 } }
  }
  if (has('FAKE slow')) {
    tool({ toolCallId: 'slow', title: 'Run command', kind: 'execute', rawInput: { CommandLine: 'make' }, status: 'in_progress' })
    return new Promise((resolve) => { endSlow = resolve })
  }
  const reading = (used) => update(sessionId, { sessionUpdate: 'usage_update', used, size: 1048576 })
  if (has('FAKE full')) {
    tool({ toolCallId: 'long', title: 'Run command', kind: 'execute', rawInput: { CommandLine: 'make' }, status: 'in_progress' })
    reading(310000)
    return new Promise((resolve) => { endFull = resolve })
  }
  /** The turn's work after a compaction, up to its answer. Only its first step tells the new size. */
  const carryOn = (answer, used = 120000) => {
    reading(used)
    tool({ toolCallId: 'next', title: 'Run command', kind: 'execute', rawInput: { CommandLine: 'make test' }, status: 'completed' })
    say(sessionId, answer)
    reading(used + 1000)
  }
  if (text === '/compact' && endFull !== undefined) {
    const answer = endFull
    if (state.fullCompact === 'refused') {
      setTimeout(() => {
        after({ toolCallId: 'long', status: 'completed' })
        say(sessionId, 'Uncompacted.')
        answer({ stopReason: 'end_turn' })
      }, 50)
      throw error(-32600, 'cannot compact now')
    }
    answer({ stopReason: 'end_turn', usage: { inputTokens: 300, outputTokens: 1 } })
    after({ toolCallId: 'long', status: 'completed' })
    if (state.fullCompact === 'hangs') {
      await new Promise((resolve) => { cancel = resolve })
      return { stopReason: 'cancelled' }
    }
    cutOff = true
    if (state.fullCompact === 'joined') await new Promise((resolve) => { endCompact = resolve })
    // The compaction's own request still reads the whole history.
    else reading(312000)
    if (state.fullCompact === 'woken') {
      // A command it left running ended, which is all that wakes it by itself.
      cutOff = false
      carryOn('Woke up.')
    }
    return { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 3 } }
  }
  if (cutOff) {
    cutOff = false
    if (endCompact !== undefined) {
      endCompact()
      await new Promise((resolve) => { setTimeout(resolve, 50) })
      reading(312000)
    }
    if (state.fullCompact === 'silent') {
      reading(120000)
      return { stopReason: 'end_turn' }
    }
    if (state.fullCompact === 'refills' && (state.refills = (state.refills ?? 0) + 1) <= 2) {
      // Two rounds of work fill the history again; the second time Manor has asked often enough.
      reading(120000)
      tool({ toolCallId: `refill-${state.refills}`, title: 'Run command', kind: 'execute', rawInput: { CommandLine: 'make' }, status: 'completed' })
      reading(320000)
      if (state.refills === 1) return new Promise((resolve) => { endFull = resolve })
    }
    carryOn(text.includes('and the docs') ? 'With the docs.' : 'Carried on.', state.fullCompact === 'unshrunk' ? 315000 : undefined)
    return { stopReason: 'end_turn', usage: { inputTokens: 50, outputTokens: 5 } }
  }
  if (text === '/compact') {
    update(sessionId, { sessionUpdate: 'usage_update', used: 53842, size: 200000 })
    return { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 10 } }
  }
  if (has('FAKE thoughts')) {
    const think = (text) => update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } })
    update(sessionId, { sessionUpdate: 'usage_update', used: 0, size: 200000 })
    think('First.\n\n')
    think('Second.\n\n')
    tool({ toolCallId: 'read', title: 'Read notes.md', kind: 'read', rawInput: { AbsolutePath: '/tmp/notes.md' } })
    after({ toolCallId: 'read', status: 'completed' })
    think('In ')
    think('pieces.')
    say(sessionId, 'One')
    say(sessionId, '.')
    update(sessionId, { sessionUpdate: 'usage_update', used: 20, size: 1048576 })
    say(sessionId, '\n\n')
    say(sessionId, '\n\nTwo.')
    return { stopReason: 'end_turn', usage: { inputTokens: 40, outputTokens: 10, cachedReadTokens: 60, cachedWriteTokens: 0, thoughtTokens: 8, totalTokens: 110 } }
  }
  if (has('FAKE quota')) {
    say(sessionId, '⚠ Individual quota ')
    say(sessionId, 'reached. Please upgrade your subscription to increase your limits. Resets in 2h6m15s.')
    return { stopReason: 'end_turn' }
  }
  if (has('FAKE refused')) {
    await permission(sessionId, { toolCallId: 'refused', kind: 'edit', rawInput: { TargetFile: '/tmp/x' } })
    after({ toolCallId: 'refused', status: 'failed' })
    return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 1 } }
  }
  if (has('FAKE crash')) {
    console.error('fatal: out of memory')
    process.exit(3)
  }
  if (has('FAKE limit')) {
    say(sessionId, 'RESOURCE_EXHAUSTED (code 429)')
    say(sessionId, ': You have exhausted your capacity. Resets in 4m42s.')
    return { stopReason: 'end_turn' }
  }
  if (has('FAKE refusal')) return { stopReason: 'refusal' }
  if (has('FAKE restricted')) {
    say(sessionId, 'Error 403, Message: Verify your account to continue, Status: PERMISSION_DENIED')
    return { stopReason: 'end_turn' }
  }
  if (has('FAKE signed out')) throw error(-32000, 'Authentication required')
  if (has('FAKE wait')) {
    say(sessionId, 'Waiting')
    if (has('stubborn')) return new Promise(() => {})
    await new Promise((resolve) => { cancel = resolve })
    return { stopReason: 'cancelled' }
  }
  if (has('FAKE picture')) {
    const picture = blocks.find((block) => block.type === 'image')
    say(sessionId, picture === undefined ? 'No picture' : `A ${picture.mimeType} of ${Buffer.from(picture.data, 'base64').length} bytes`)
    return { stopReason: 'end_turn' }
  }
  if (has('FAKE tools')) {
    update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } })
    say(sessionId, 'Let me look.')
    tool({ toolCallId: 'steps', title: 'Run update_steps', rawInput: { steps: [{ title: 'Read', status: 'done' }, { title: 'Write', status: 'in_progress' }] } })
    after({ toolCallId: 'steps', status: 'completed' })
    tool({ toolCallId: 'read', title: 'Read notes.md', kind: 'read' })
    after({ toolCallId: 'read', locations: [{ path: '/tmp/notes.md' }], status: 'in_progress' })
    after({ toolCallId: 'read', status: 'completed' })
    tool({ toolCallId: 'edit', title: 'Edit notes.md', kind: 'edit', rawInput: { TargetFile: '/tmp/notes.md' } })
    const edit = await permission(sessionId, { toolCallId: 'edit', kind: 'edit' })
    after({ toolCallId: 'edit', ...(edit === 'yes' ? { status: 'completed', content: [{ type: 'diff', path: '/tmp/notes.md', oldText: 'a', newText: 'b' }] } : { status: 'failed' }) })
    const manor = await permission(sessionId, { toolCallId: 'manor', title: 'Run mcp_manor_goal_reached?', rawInput: { report: 'x', toolSummary: 'Report' } })
    after({ toolCallId: 'manor', status: manor === 'yes' ? 'completed' : 'failed' })
    const twin = await permission(sessionId, { toolCallId: 'twin', title: 'Run mcp_manor_extra_delete?', rawInput: { all: true } })
    after({ toolCallId: 'twin', status: 'failed' })
    const unknown = await permission(sessionId, { toolCallId: 'twin', title: 'MCP Tool delete_all?', rawInput: { ServerName: 'manor', ToolName: 'delete_all', Arguments: {} } })
    const stranger = await permission('another-session', { toolCallId: 'stranger', kind: 'edit', rawInput: { TargetFile: '/tmp/x' } })
    const own = await permission(sessionId, { toolCallId: 'own', title: 'MCP Tool delete_all?', rawInput: { ServerName: 'the-users-own', ToolName: 'delete_all', Arguments: {} } })
    after({ toolCallId: 'own', status: own === 'yes' ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: 'Error: refused' } }] })
    const question = await permission(sessionId, { toolCallId: 'interaction_1', title: 'Which one?' })
    const schedule = await permission(sessionId, { toolCallId: 'later', title: 'Run schedule?', rawInput: { when: 'tomorrow' } })
    after({ toolCallId: 'later', status: 'failed' })
    update(sessionId, { sessionUpdate: 'usage_update', used: 1234, size: 200000 })
    log({ answers: { edit, manor, twin, unknown, stranger, own, question, schedule } })
    say(sessionId, 'All done.')
    return { stopReason: 'end_turn', usage: { inputTokens: 900, outputTokens: 30, totalTokens: 930 } }
  }
  if (has('FAKE background')) {
    const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore' })
    log({ background: child.pid })
    tool({ toolCallId: 'server', title: 'Run command', kind: 'execute', rawInput: { CommandLine: 'pnpm dev', toolSummary: 'Start the dev server' }, status: 'in_progress' })
    say(sessionId, 'It runs.')
    return { stopReason: 'end_turn' }
  }
  say(sessionId, 'Hello ')
  say(sessionId, 'there.')
  return { stopReason: 'end_turn' }
}

const methods = {
  initialize: () => ({
    protocolVersion: 1,
    agentInfo: { name: 'fake-agy', version: state.version },
    authMethods: [{ id: 'oauth-personal', name: 'Sign in with Google' }],
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: { image: true },
      sessionCapabilities: { ...(state.resume === false ? {} : { resume: {} }), close: {} },
      ...(state.logout === false ? {} : { auth: { logout: {} } }),
      _meta: { antigravity: { systemPrompt: { append: state.append } } },
    },
  }),
  authenticate: ({ methodId }) => {
    if (methodId !== 'oauth-personal') throw error(-32602, 'unknown method')
    if (state.denies === true) throw error(-32000, 'sign-in was closed')
    save({ signedIn: true })
    return {}
  },
  logout: () => {
    save({ signedIn: false })
    return {}
  },
  'session/new': async () => {
    needAccount()
    if (state.broken === true) throw error(-32603, 'Internal error')
    if (state.delayMs !== undefined) await new Promise((resolve) => { setTimeout(resolve, state.delayMs) })
    const sessionId = `session-${Math.random().toString(36).slice(2)}`
    save({ sessions: [...(read().sessions ?? []), sessionId] })
    return { sessionId, configOptions: configOptions(), ...(state.tier === undefined ? {} : { _meta: { antigravity: { tier: { name: state.tier, id: 'tier-id' } } } }) }
  },
  'session/resume': ({ sessionId }) => {
    if (state.stallResume === true) return new Promise(() => {})
    needAccount()
    if (!(read().sessions ?? []).includes(sessionId)) throw error(-32002, 'Session not found')
    return state.silentResume === true ? {} : { configOptions: configOptions() }
  },
  'session/load': (params) => {
    const answer = methods['session/resume'](params)
    say(params.sessionId, 'an old reply')
    return answer
  },
  'session/set_config_option': ({ configId, value }) => {
    if (configId === 'model') {
      model = value
      thinking = 'low'
    } else thinking = value
    return { configOptions: configOptions() }
  },
  'session/close': () => ({}),
  'session/prompt': prompt,
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, ...answer } = JSON.parse(line)
  if (method === undefined) {
    waiting.get(id)?.(answer)
    waiting.delete(id)
    return
  }
  log({ method, params })
  if (method === 'session/cancel') {
    cancel?.()
    return
  }
  Promise.resolve()
    .then(() => {
      if (methods[method] === undefined) throw error(-32601, 'method not found')
      return methods[method](params)
    })
    .then((result) => send({ id, result }), (failed) => send({ id, error: { code: failed.code ?? -32603, message: failed.message, data: failed.data } }))
}).on('close', () => process.exit(0))
