import { workSequence, type Step, type WorkAction } from '@manor/client-runtime/busy-face'

/** What a working face plays: the loop, the dots she writes behind, or the walk home at the end of her turn. */
export type Play = 'loop' | 'dots' | 'home'

/** What a working face is asked to do now. */
export interface WorkCue {
  play: Play
  /** What her turn is doing, which picks the loop's moves. */
  action: WorkAction
  /** Somebody can see her: the app is in front and her row is on screen. */
  live: boolean
  /** She has walked home, and may be swapped for the face at rest. */
  onHome: () => void
}

/** The face as the player moves it. A call that replaces another drops what that one still had to say. */
export interface WorkStage {
  /** Walks from what the face draws right now to the working pose or to the face at rest. */
  walk: (to: 'work' | 'home', arrived: () => void) => void
  /** Plays one step out of the working pose and back, its rest included. */
  play: (step: Step, over: () => void) => void
  /** Stops the face where it is. */
  hold: () => void
}

/**
 * Decides what one working face does next. Each face has a player and a sequence of its
 * own, and asks the sequence for a step only when it is about to play it.
 *
 * Every step starts and ends in the working pose. So another kind of work cuts the step
 * short with one walk back to that pose, and the next step already belongs to the new
 * work. A loop nobody can see stops where it is and goes on with the same walk once she
 * is seen again. The walks to the dots and home are short and end by themselves, so they
 * are made unseen too.
 *
 * The dots are drawn by the face itself. The player keeps their time, because the way
 * out of them starts from where they are, and holds back what comes next until they are gone.
 */
export function createWorkPlayer(stage: WorkStage, next = workSequence(Math.floor(Math.random() * 2 ** 32))) {
  let cue: WorkCue | undefined
  let at: 'held' | 'walking' | 'arrived' | 'playing' = 'held'
  /** Counts what the stage was asked, so an answer to an earlier request is dropped. */
  let asked = 0
  let dots: 'none' | 'on' | 'out' = 'none'
  let dotsSince = 0
  /** When the face went out of sight, while it is. */
  let unseenSince: number | undefined

  const onward = () => {
    if (cue === undefined || at !== 'arrived' || dots !== 'none') return
    if (cue.play === 'home') cue.onHome()
    else if (cue.play === 'loop') {
      at = 'playing'
      stage.play(next(cue.action), answer())
    }
  }
  const answer = () => {
    const mine = ++asked
    return () => {
      if (mine !== asked) return
      at = 'arrived'
      onward()
    }
  }
  const walk = (to: 'work' | 'home') => {
    at = 'walking'
    stage.walk(to, answer())
  }
  const hold = () => {
    asked += 1
    at = 'held'
    stage.hold()
  }

  return {
    direct(wanted: WorkCue) {
      const before = cue
      cue = wanted
      const now = Date.now()
      if (!wanted.live) unseenSince ??= now
      else if (unseenSince !== undefined) {
        dotsSince += now - unseenSince
        unseenSince = undefined
      }

      const turned = before?.play !== wanted.play
      if (wanted.play !== 'loop') {
        if (turned) walk(wanted.play === 'home' ? 'home' : 'work')
      } else if (!wanted.live) {
        if (turned || before?.live === true) hold()
      } else if (turned || before?.live === false || (at === 'playing' && before?.action !== wanted.action)) walk('work')
    },
    /** The dots are drawn, and their pass starts now. */
    dotsOn() {
      dots = 'on'
      dotsSince = Date.now()
      if (unseenSince !== undefined) unseenSince = dotsSince
    },
    /** How long the dots have played, in milliseconds without the time they stood still. Nothing while they do not. */
    dotsAt: () => (dots === 'on' ? (unseenSince ?? Date.now()) - dotsSince : undefined),
    /** The dots are on their way out. */
    dotsOut() {
      dots = 'out'
    },
    /** The dots are out of the way. False when she writes again already, and they stay. */
    dotsGone() {
      if (dots !== 'out') return false
      dots = 'none'
      onward()
      return true
    },
    /** The face leaves the screen for good. */
    stop() {
      cue = undefined
      hold()
    },
  }
}
