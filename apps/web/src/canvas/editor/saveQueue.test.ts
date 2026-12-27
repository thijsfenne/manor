import { importHtml } from '@manor/canvas'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UnansweredError } from '../canvasRequest'
import type { DesignDraft } from './editorModel'
import { createSaveQueue, SAVE_RETRY_MS, type SaveState } from './saveQueue'

const draft = (text: string): DesignDraft => ({ frames: [{ id: 'home', x: 0, y: 0, title: 'Home', width: 1280, height: 800, style: '', tree: importHtml(`<p>${text}</p>`).tree }] })

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function harness(answer: (base: number) => Promise<number> = async (base) => base + 1) {
  const sent: { draft: DesignDraft; base: number }[] = []
  const states: string[] = []
  const queue = createSaveQueue({
    baseRevision: 5,
    idleMs: 1000,
    send: (sentDraft, base) => {
      sent.push({ draft: sentDraft, base })
      return answer(base)
    },
    onState: (state: SaveState, reason) => states.push(reason === undefined ? state : `${state}: ${reason}`),
  })
  return { queue, sent, states }
}

describe('the save queue', () => {
  it('stores a burst of changes once, after the pause, as the newest draft', async () => {
    const { queue, sent, states } = harness()
    const last = draft('c')
    queue.change(draft('a'))
    await vi.advanceTimersByTimeAsync(500)
    queue.change(draft('b'))
    await vi.advanceTimersByTimeAsync(500)
    queue.change(last)
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toEqual([{ draft: last, base: 5 }])
    expect(states.at(-1)).toBe('saved')
    expect(queue.baseRevision).toBe(6)
  })

  it('sends one save at a time and the next over the revision the last one made', async () => {
    let finish: (revision: number) => void = () => {}
    const { queue, sent } = harness((base) => (base === 5 ? new Promise((resolve) => { finish = resolve }) : Promise.resolve(base + 10)))
    queue.change(draft('a'))
    await vi.advanceTimersByTimeAsync(1000)
    queue.change(draft('b'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(sent).toHaveLength(1)
    finish(7)
    await queue.flush()
    expect(sent.map((save) => save.base)).toEqual([5, 7])
    expect(queue.baseRevision).toBe(17)
  })

  it('stores at once on flush, and stops after a refusal', async () => {
    const { queue, sent, states } = harness(() => Promise.reject(new Error('This frame changed since you opened it.')))
    queue.change(draft('a'))
    await queue.flush()
    expect(sent).toHaveLength(1)
    expect(states.at(-1)).toBe('failed: This frame changed since you opened it.')
    queue.change(draft('b'))
    await vi.advanceTimersByTimeAsync(5000)
    await queue.flush()
    expect(sent).toHaveLength(1)
  })

  it('tries a save that got no answer again, with what changed since, also after the editor closed', async () => {
    let online = false
    const { queue, sent, states } = harness((base) => online ? Promise.resolve(base + 1) : Promise.reject(new UnansweredError('Not connected.')))
    queue.change(draft('a'))
    await queue.flush()
    expect(states.at(-1)).toBe('failed: Not connected.')
    const last = draft('b')
    queue.change(last)
    online = true
    await vi.advanceTimersByTimeAsync(SAVE_RETRY_MS)
    expect(sent.at(-1)).toEqual({ draft: last, base: 5 })
    expect(states.at(-1)).toBe('saved')
    queue.change(draft('c'))
    await queue.flush()
    expect(sent.at(-1)?.base).toBe(6)
  })

  it('sends nothing for an editor closed without a change', async () => {
    const { queue, sent } = harness()
    await queue.flush()
    expect(sent).toEqual([])
  })
})
