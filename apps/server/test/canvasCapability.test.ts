import { describe, expect, it } from 'vitest'
import { CanvasCapabilities, InvalidCanvasCapabilityError } from '../src/canvasCapability.js'

const context = { chatId: 'dm_1', agentId: 'sage', turnId: 'turn_1' }

describe('CanvasCapabilities', () => {
  it('binds chat, persona and turn until the turn closes', () => {
    const capabilities = new CanvasCapabilities()
    const token = capabilities.issue(context, 'turn-token')
    expect(capabilities.take(token)).toEqual(context)
    expect(capabilities.take(token)).toEqual(context)
    capabilities.closeTurn(context.turnId)
    expect(() => capabilities.take(token)).toThrow(InvalidCanvasCapabilityError)
  })

  it('refuses empty and unknown capabilities', () => {
    const capabilities = new CanvasCapabilities()
    expect(() => capabilities.take(undefined)).toThrow(InvalidCanvasCapabilityError)
    expect(() => capabilities.take('')).toThrow(InvalidCanvasCapabilityError)
    expect(() => capabilities.take('somebody-else')).toThrow(InvalidCanvasCapabilityError)
  })
})
