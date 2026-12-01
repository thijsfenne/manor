import { describe, expect, it } from 'vitest'
import { CANVAS_DESIGN_LIMITS, designBounds, framePlaces, nextFramePlace, parseDesignBody } from './design'

const frame = (id: string, x = 0, y = 0) => ({ id, title: id, x, y, width: 100, height: 50, style: '', tree: { roots: [], layers: {} } })

describe('a design body', () => {
  it('keeps only the known fields and lists the places without the layers', () => {
    const body = parseDesignBody({ frames: [{ ...frame('a'), extra: 1 }], also: true })
    expect(body).toEqual({ frames: [frame('a')] })
    expect(framePlaces(body)).toEqual([{ id: 'a', title: 'a', x: 0, y: 0, width: 100, height: 50 }])
  })

  it.each([
    ['no frames', { frames: [] }, 'at least one frame'],
    ['two frames with one id', { frames: [frame('a'), frame('a', 200)] }, 'share the id a'],
    ['a frame off the canvas', { frames: [frame('a', CANVAS_DESIGN_LIMITS.reach + 1)] }, 'outside the canvas'],
    ['too many frames', { frames: Array.from({ length: CANVAS_DESIGN_LIMITS.frames + 1 }, (_, index) => frame(`f${index}`)) }, 'at most'],
    ['a tree that does not read', { frames: [{ ...frame('a'), tree: { roots: ['x'], layers: {} } }] }, 'Layer x'],
  ])('refuses %s', (_, value, message) => {
    expect(() => parseDesignBody(value)).toThrow(message)
  })

  it('bounds every frame and places a new one to the right of them, level with the top', () => {
    const frames = [frame('a', -20, 10), frame('b', 300, -40)]
    expect(designBounds([])).toBeNull()
    expect(designBounds(frames)).toEqual({ x: -20, y: -40, width: 420, height: 100 })
    expect(nextFramePlace([])).toEqual({ x: 0, y: 0 })
    expect(nextFramePlace(frames)).toEqual({ x: 400 + CANVAS_DESIGN_LIMITS.gap, y: -40 })
  })
})
