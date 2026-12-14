import type { Step, WorkAction } from '@manor/client-runtime/busy-face'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createWorkPlayer, type WorkCue } from './workPlayer'

/** A player on a stage that only writes down what it is asked, and finishes a walk or a step when told. */
function staged() {
  const asked: string[] = []
  const picked: WorkAction[] = []
  let ends: (() => void)[] = []
  const onHome = vi.fn()
  const player = createWorkPlayer(
    {
      walk: (to, arrived) => {
        asked.push(`walk ${to}`)
        ends.push(arrived)
      },
      play: (step, over) => {
        asked.push(`play ${step.rest}`)
        ends.push(over)
      },
      hold: () => asked.push('hold'),
    },
    // The rest numbers the steps, so a test can tell one from the next.
    (action): Step => ({ move: 'lean', rest: picked.push(action) }),
  )
  let cue: WorkCue = { play: 'loop', action: 'working', live: true, onHome }
  return {
    player,
    picked,
    onHome,
    /** Changes what is asked of the face, and returns what the stage was asked for it. */
    direct: (change: Partial<WorkCue> = {}) => {
      cue = { ...cue, ...change }
      player.direct(cue)
      return asked.splice(0)
    },
    /** Finishes everything the stage was asked so far, cut short or not. */
    finish: () => {
      const over = ends
      ends = []
      for (const end of over) end()
      return asked.splice(0)
    },
    asked: () => asked.splice(0),
  }
}

describe('the loop', () => {
  it('walks to the working pose and then plays step after step, picking each when it is due', () => {
    const face = staged()
    expect(face.direct({ action: 'reading' })).toEqual(['walk work'])
    expect(face.picked).toEqual([])
    expect(face.finish()).toEqual(['play 1'])
    expect(face.finish()).toEqual(['play 2'])
    expect(face.picked).toEqual(['reading', 'reading'])
  })

  it('cuts a step short for other work, with one walk and no wait for the step to end', () => {
    const face = staged()
    face.direct({ action: 'reading' })
    face.finish()
    expect(face.direct({ action: 'running' })).toEqual(['walk work'])
    // The step that was cut and the walk both report back; only the walk counts.
    expect(face.finish()).toEqual(['play 2'])
    expect(face.picked).toEqual(['reading', 'running'])
  })

  it('does not start a walk again when the work changes on the way, and plays what it is by then', () => {
    const face = staged()
    face.direct({ action: 'working' })
    expect(face.direct({ action: 'searching' })).toEqual([])
    expect(face.direct({ action: 'editing' })).toEqual([])
    expect(face.finish()).toEqual(['play 1'])
    expect(face.picked).toEqual(['editing'])
  })

  it('leaves a step alone when the same work is asked for again', () => {
    const face = staged()
    face.direct()
    face.finish()
    expect(face.direct()).toEqual([])
  })
})

describe('a face nobody sees', () => {
  it('stops where it is, stays there, and walks on into a new step once it is seen', () => {
    const face = staged()
    face.direct()
    face.finish()
    expect(face.direct({ live: false })).toEqual(['hold'])
    expect(face.finish()).toEqual([])
    expect(face.direct({ live: true })).toEqual(['walk work'])
    expect(face.finish()).toEqual(['play 2'])
  })

  it('does not move for other work, and shows it once it is seen', () => {
    const face = staged()
    face.direct({ action: 'reading' })
    face.finish()
    face.direct({ live: false })
    expect(face.direct({ action: 'editing' })).toEqual([])
    face.direct({ live: true })
    face.finish()
    expect(face.picked).toEqual(['reading', 'editing'])
  })

  it('does not start while it comes on off screen', () => {
    const face = staged()
    expect(face.direct({ live: false })).toEqual(['hold'])
    expect(face.finish()).toEqual([])
    expect(face.direct({ live: true })).toEqual(['walk work'])
  })

  it('still goes home when its turn ends', () => {
    const face = staged()
    face.direct()
    face.finish()
    face.direct({ live: false })
    expect(face.direct({ play: 'home' })).toEqual(['walk home'])
    face.finish()
    expect(face.onHome).toHaveBeenCalledOnce()
  })
})

describe('the end of a turn', () => {
  it('walks home from the middle of a step and says so once', () => {
    const face = staged()
    face.direct()
    face.finish()
    expect(face.direct({ play: 'home' })).toEqual(['walk home'])
    expect(face.onHome).not.toHaveBeenCalled()
    expect(face.finish()).toEqual([])
    expect(face.onHome).toHaveBeenCalledOnce()
  })

  it('is taken back by a turn that starts on the way', () => {
    const face = staged()
    face.direct()
    face.direct({ play: 'home' })
    expect(face.direct({ play: 'loop' })).toEqual(['walk work'])
    expect(face.finish()).toEqual(['play 1'])
    expect(face.onHome).not.toHaveBeenCalled()
  })

  it('says nothing more once the face is gone', () => {
    const face = staged()
    face.direct({ play: 'home' })
    face.player.stop()
    expect(face.asked()).toEqual(['hold'])
    face.finish()
    expect(face.onHome).not.toHaveBeenCalled()
  })
})

describe('the dots', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('hold the loop back until they are out of the way', () => {
    const face = staged()
    face.direct({ play: 'dots' })
    face.player.dotsOn()
    expect(face.finish()).toEqual([])
    expect(face.direct({ play: 'loop', action: 'editing' })).toEqual(['walk work'])
    face.player.dotsOut()
    expect(face.finish()).toEqual([])
    expect(face.player.dotsGone()).toBe(true)
    expect(face.asked()).toEqual(['play 1'])
    expect(face.picked).toEqual(['editing'])
  })

  it('hold the way home back too, whichever of the two is over last', () => {
    const face = staged()
    face.direct({ play: 'dots' })
    face.player.dotsOn()
    face.direct({ play: 'home' })
    face.player.dotsOut()
    face.player.dotsGone()
    expect(face.onHome).not.toHaveBeenCalled()
    face.finish()
    expect(face.onHome).toHaveBeenCalledOnce()
  })

  it('stay when she writes again before they are gone', () => {
    const face = staged()
    face.direct({ play: 'dots' })
    face.player.dotsOn()
    face.player.dotsOut()
    face.player.dotsOn()
    expect(face.player.dotsGone()).toBe(false)
    expect(face.player.dotsAt()).toBe(0)
  })

  it('do not age while nobody sees them', () => {
    const face = staged()
    face.direct({ play: 'dots' })
    expect(face.player.dotsAt()).toBeUndefined()
    face.player.dotsOn()
    vi.advanceTimersByTime(500)
    face.direct({ live: false })
    vi.advanceTimersByTime(10_000)
    expect(face.player.dotsAt()).toBe(500)
    face.direct({ live: true })
    vi.advanceTimersByTime(250)
    expect(face.player.dotsAt()).toBe(750)
  })

  it('start their time when they are seen, if they came on unseen', () => {
    const face = staged()
    face.direct({ live: false, play: 'dots' })
    vi.advanceTimersByTime(1_000)
    face.player.dotsOn()
    vi.advanceTimersByTime(1_000)
    expect(face.player.dotsAt()).toBe(0)
    face.direct({ live: true })
    vi.advanceTimersByTime(300)
    expect(face.player.dotsAt()).toBe(300)
  })
})
