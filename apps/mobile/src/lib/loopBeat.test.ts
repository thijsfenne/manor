import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FIRST_BEAT_MS, joinBeat, type Beat } from './loopBeat'

describe('joinBeat', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('calls the same move at the same moment for every face in a band', () => {
    const header: Beat[] = []
    const foot: Beat[] = []
    const leaveHeader = joinBeat('dm:a', (beat) => header.push(beat))
    const leaveFoot = joinBeat('dm:a', (beat) => foot.push(beat))
    vi.advanceTimersByTime(FIRST_BEAT_MS)
    expect(header).toHaveLength(1)
    expect(foot).toEqual(header)
    vi.advanceTimersByTime(header[0]!.seconds * 1000)
    expect(header).toHaveLength(2)
    expect(foot).toEqual(header)
    leaveHeader()
    leaveFoot()
  })

  it('lets a later face play from the next move on', () => {
    const first: Beat[] = []
    const later: Beat[] = []
    const leaveFirst = joinBeat('dm:b', (beat) => first.push(beat))
    vi.advanceTimersByTime(FIRST_BEAT_MS)
    const leaveLater = joinBeat('dm:b', (beat) => later.push(beat))
    expect(later).toHaveLength(0)
    vi.advanceTimersByTime(first[0]!.seconds * 1000)
    expect(later).toEqual([first[1]])
    leaveFirst()
    leaveLater()
  })

  it('stops a band once its last face leaves, and starts it afresh after', () => {
    const beats: Beat[] = []
    const leave = joinBeat('dm:c', (beat) => beats.push(beat))
    leave()
    vi.advanceTimersByTime(60_000)
    expect(beats).toHaveLength(0)
    const again = joinBeat('dm:c', (beat) => beats.push(beat))
    vi.advanceTimersByTime(FIRST_BEAT_MS)
    expect(beats).toHaveLength(1)
    again()
  })

  it('keeps bands apart', () => {
    const a: Beat[] = []
    const b: Beat[] = []
    const leaveA = joinBeat('dm:d', (beat) => a.push(beat))
    vi.advanceTimersByTime(FIRST_BEAT_MS / 2)
    const leaveB = joinBeat('dm:e', (beat) => b.push(beat))
    vi.advanceTimersByTime(FIRST_BEAT_MS / 2)
    expect(a).toHaveLength(1)
    expect(b).toHaveLength(0)
    leaveA()
    leaveB()
  })
})
