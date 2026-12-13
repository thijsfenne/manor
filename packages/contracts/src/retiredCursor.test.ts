import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ClientMessageSchema, KNOWN_MODELS, MODELS, driverForModel, modelLabel, moveCursorRuntime, moveCursorRuntimes } from './index.js'

test('a saved Cursor runtime lands on a Grok model and an effort that model runs', () => {
  const moved = (model: string, effort: string) => moveCursorRuntime({ driver: 'cursor', model, effort, speed: 'fast' })
  assert.deepEqual(moved('cursor-grok-4.6', 'high'), { driver: 'grok', model: 'grok-4.6', effort: 'high' })
  assert.deepEqual(moved('cursor-grok-4.7', 'max'), { driver: 'grok', model: 'grok-4.7', effort: 'xhigh' })
  assert.deepEqual(moved('cursor-claude-opus-5-5', 'max'), { driver: 'grok', model: 'grok-4.7', effort: 'xhigh' })
  assert.deepEqual(moved('cursor-composer-2.5', 'low'), { driver: 'grok', model: 'grok-4.7', effort: 'low' })
  // No model saved stays no model, so it keeps following the provider's default.
  assert.deepEqual(moveCursorRuntime({ driver: 'cursor', effort: 'max' }), { driver: 'grok', effort: 'xhigh' })
  // Twice is the same as once.
  assert.deepEqual(moveCursorRuntime(moved('cursor-grok-4.7', 'max')), moved('cursor-grok-4.7', 'max'))
})

test('a runtime that names no Cursor comes back as the same object', () => {
  const runtime = { driver: 'codex', model: 'gpt-6.2-sol', effort: 'max', speed: 'fast', lastOn: { claude: { model: 'claude-opus-5-5', effort: 'max' } } }
  assert.equal(moveCursorRuntime(runtime), runtime)
})

test('the place a chat left on Cursor becomes its place on Grok, unless it has one', () => {
  const cursor = { model: 'cursor-claude-opus-5-5', effort: 'max' }
  assert.deepEqual(moveCursorRuntime({ driver: 'claude', lastOn: { cursor } }), { driver: 'claude', lastOn: { grok: { model: 'grok-4.7', effort: 'xhigh' } } })
  const grok = { model: 'grok-4.5', effort: 'low' }
  assert.deepEqual(moveCursorRuntime({ driver: 'claude', lastOn: { cursor, grok } }), { driver: 'claude', lastOn: { grok } })
})

test('a frame from a phone that still knows Cursor validates, and its text stays as typed', () => {
  const pin = { type: 'set_chat_override', chatId: 'chat', agentId: 'sage', override: { driver: 'cursor', model: 'cursor-grok-4.7', effort: 'max', speed: 'fast' } }
  assert.equal(ClientMessageSchema.safeParse(pin).success, false)
  const parsed = ClientMessageSchema.parse(moveCursorRuntimes(pin))
  assert.deepEqual(parsed.type === 'set_chat_override' && parsed.override, { driver: 'grok', model: 'grok-4.7', effort: 'xhigh' })
  const side = { type: 'set_side_runtime', chatId: 'chat', model: 'cursor-composer-2.5', effort: 'max' }
  assert.deepEqual(moveCursorRuntimes(side), { ...side, model: 'grok-4.7', effort: 'xhigh' })
  const open = { type: 'open_session_folder', chatId: 'chat', root: '/repo', app: 'cursor' }
  assert.deepEqual(moveCursorRuntimes(open), open)
  const message = { type: 'user_message', text: 'cursor-grok-4.7 and {"driver":"cursor"}' }
  assert.deepEqual(moveCursorRuntimes(message), message)
})

test('a Cursor model keeps its label in history and is offered nowhere', () => {
  const labels = {
    'cursor-grok-4.6': 'Grok 4.6', 'cursor-grok-4.7': 'Grok 4.7', 'cursor-claude-opus-5-5': 'Claude Opus 5.5',
    'cursor-claude-sonnet-5-5': 'Claude Sonnet 5.5', 'cursor-claude-fable-5-2': 'Claude Fable 5.2',
    'cursor-claude-fable-5': 'Claude Fable 5', 'cursor-muse-wonder-1.0': 'Muse Wonder', 'cursor-composer-2.5': 'Composer 2.5',
  }
  for (const [model, label] of Object.entries(labels)) {
    assert.equal(modelLabel('grok', model), label)
    assert.equal(driverForModel(model), undefined)
  }
  assert.equal([...KNOWN_MODELS, ...Object.values(MODELS).flat().map((option) => option.value)].some((model) => model.startsWith('cursor-')), false)
})
