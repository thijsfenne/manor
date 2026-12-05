import { WAKE, loopSteps, moveInfo, type MoveId, type Step } from '@manor/client-runtime/busy-face'

/** One move of the working loop, and how long it and the breath after it last, in seconds. */
export interface Beat {
  move: MoveId
  seconds: number
}

/**
 * The first move waits for the walk to the working pose, plus a little, so a face that
 * starts with its band has arrived when the move is called.
 */
export const FIRST_BEAT_MS = WAKE * 1000 + 100

/** Each band takes the next order of moves, from somewhere new on every launch. */
let rounds = Math.floor(Math.random() * 0x10000)

interface Band {
  listeners: Set<(beat: Beat) => void>
  queue: Step[]
  last: MoveId | undefined
  round: number
  timer: ReturnType<typeof setTimeout> | undefined
}

const bands = new Map<string, Band>()

function tick(band: Band) {
  if (band.queue.length === 0) band.queue = loopSteps(band.round++, band.last)
  const next = band.queue.shift()!
  band.last = next.move
  const beat = { move: next.move, seconds: moveInfo(next.move).seconds + next.rest }
  for (const listener of band.listeners) listener(beat)
  band.timer = setTimeout(() => tick(band), beat.seconds * 1000)
}

/**
 * Calls the moves of the working loop for every face in one band, so faces that join
 * the same band play the same move at the same moment: her face in a DM's header and
 * the one at its foot are one face. The first face to join starts the band; a later
 * one plays from the next move on. The band stops when its last face leaves.
 * Returns the leave.
 */
export function joinBeat(key: string, listener: (beat: Beat) => void): () => void {
  let band = bands.get(key)
  if (band === undefined) {
    const started: Band = { listeners: new Set(), queue: [], last: undefined, round: rounds++, timer: undefined }
    started.timer = setTimeout(() => tick(started), FIRST_BEAT_MS)
    bands.set(key, started)
    band = started
  }
  band.listeners.add(listener)
  const joined = band
  return () => {
    joined.listeners.delete(listener)
    if (joined.listeners.size > 0) return
    clearTimeout(joined.timer)
    if (bands.get(key) === joined) bands.delete(key)
  }
}
