import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MODELS, defaultModel, setAntigravityModels, setGrokModels, type ServerMessage } from '@manor/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { createListedModels } from '../src/listedModels.js'

const pro = { value: 'antigravity:pro', label: 'Gemini Pro', efforts: ['low' as const, 'high' as const] }
const place = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'manor-antigravity-models-')), 'below', 'models.json')

afterEach(() => { setAntigravityModels([]); setGrokModels([]) })

describe('the models of the Google account', () => {
  it('reach every client once, and are still there after a restart', () => {
    const file = place()
    const sent: ServerMessage[] = []
    const models = createListedModels('antigravity', { file, broadcast: (message) => sent.push(message) })
    expect(models.read()).toEqual([])
    models.write([pro])
    models.write([pro])
    expect(sent).toEqual([{ type: 'antigravity_models', models: [pro] }])
    setAntigravityModels([])
    expect(createListedModels('antigravity', { file, broadcast: () => undefined }).read()).toEqual([pro])
    expect(MODELS.antigravity).toEqual([{ value: 'antigravity:pro', label: 'Gemini Pro' }])
    models.write([])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
  })

  it('start empty from a file that cannot be read', () => {
    const file = path.join(path.dirname(path.dirname(place())), 'models.json')
    writeFileSync(file, '[{"value":')
    expect(createListedModels('antigravity', { file, broadcast: () => undefined }).read()).toEqual([])
  })
})

describe('the other brands of the Grok Build account', () => {
  const muse = { value: 'grok:muse-wonder-1.0', label: 'Muse Wonder', efforts: ['high' as const], contextTokens: 400_000 }

  it('stand behind Grok\'s own models, and leave them alone when the account drops out', () => {
    const own = [...MODELS.grok]
    const file = place()
    const sent: ServerMessage[] = []
    createListedModels('grok', { file, broadcast: (message) => sent.push(message) }).write([muse])
    expect(sent).toEqual([{ type: 'grok_models', models: [muse] }])
    setGrokModels([])
    const again = createListedModels('grok', { file, broadcast: () => undefined })
    expect(MODELS.grok).toEqual([...own, { value: muse.value, label: 'Muse Wonder' }])
    expect(defaultModel('grok')).toBe('grok-4.7')
    again.write([])
    expect(MODELS.grok).toEqual(own)
  })
})
