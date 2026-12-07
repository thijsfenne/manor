import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MODELS, setAntigravityModels, type ServerMessage } from '@manor/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { createAntigravityModels } from '../src/antigravityModels.js'

const pro = { value: 'antigravity:pro', label: 'Gemini Pro', efforts: ['low' as const, 'high' as const] }
const place = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'manor-antigravity-models-')), 'below', 'models.json')

afterEach(() => setAntigravityModels([]))

describe('the models of the Google account', () => {
  it('reach every client once, and are still there after a restart', () => {
    const file = place()
    const sent: ServerMessage[] = []
    const models = createAntigravityModels({ file, broadcast: (message) => sent.push(message) })
    expect(models.read()).toEqual([])
    models.write([pro])
    models.write([pro])
    expect(sent).toEqual([{ type: 'antigravity_models', models: [pro] }])
    setAntigravityModels([])
    expect(createAntigravityModels({ file, broadcast: () => undefined }).read()).toEqual([pro])
    expect(MODELS.antigravity).toEqual([{ value: 'antigravity:pro', label: 'Gemini Pro' }])
    models.write([])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
  })

  it('start empty from a file that cannot be read', () => {
    const file = path.join(path.dirname(path.dirname(place())), 'models.json')
    writeFileSync(file, '[{"value":')
    expect(createAntigravityModels({ file, broadcast: () => undefined }).read()).toEqual([])
  })
})
