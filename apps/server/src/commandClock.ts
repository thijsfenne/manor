import { randomUUID } from 'node:crypto'
import type { RuntimeEvent, ThreadEvent } from '@manor/contracts'

/**
 * What the commands of a Track Session cost, told to the lead while it can still choose
 * (2026-12-28). In the Sessions this was built on, tests and builds took two thirds of the
 * time, mostly whole runs repeated after a small fix, and a brief that asked for less did
 * not prevent it. So Manor measures and says it at these minutes, through the same mid-turn
 * path as `repeatNudge`. It never stops a command or a turn, and writes no line in the
 * transcript. A runtime without mid-turn input is not told.
 */
export const COMMAND_MINUTES = [8, 16] as const

/** Times the lead's own commands of one turn. Commands that run beside each other count once. */
export function createCommandClock(now: () => number = Date.now) {
  const running = new Set<string>()
  let since = 0
  let spent = 0
  let told = 0
  const count = () => {
    if (running.size > 0) spent += now() - since
    since = now()
  }
  return {
    /** The minutes to tell the lead, once per mark, as the command that passed it ends. */
    observe(event: RuntimeEvent): CommandCost | undefined {
      // A helper's own commands run beside the lead and are not its to cut.
      if (event.type === 'tool_use' && event.toolCallId !== undefined && event.command !== undefined && event.parentToolCallId === undefined) {
        count()
        running.add(event.toolCallId)
      }
      if (event.type !== 'tool_result' || !running.has(event.toolCallId)) return undefined
      count()
      running.delete(event.toolCallId)
      const minutes = Math.floor(spent / 60_000)
      const passed = COMMAND_MINUTES.filter((mark) => minutes >= mark).length
      if (passed <= told) return undefined
      told = passed
      return { minutes, last: passed === COMMAND_MINUTES.length }
    },
    /** A provider attempt ended, so its open commands never get a result. */
    endAttempt(): void {
      count()
      running.clear()
    },
  }
}

export interface CommandCost {
  minutes: number
  /** No later mark follows. */
  last: boolean
}

/** What the lead is told, mid-turn. Never stored. */
export const commandNudge = ({ minutes, last }: CommandCost): Extract<ThreadEvent, { type: 'system_note' }> => ({
  id: `command_nudge_${randomUUID()}`,
  ts: Date.now(),
  type: 'system_note',
  kind: 'info',
  text: `[Manor] Your commands have taken ${minutes} minutes of this turn. `
    + (last
      ? 'Bring this Session to its end. Fix what is still wrong and rerun only what failed or what the fix touches. Do not repeat a pass that has run; if your own checks have not run at all, run them once. Then report, with what you did not test as a limitation: the final check of the Track looks at everything together.'
      : 'Before you start another long one: your own checks run once in full, and after that only what failed or what a fix touches runs again. Replace fixed waits by waiting for the state you need, and run independent parts, such as screen sizes, beside each other. Leave the other browser and tests of parts you did not change to the final check of the Track.'),
})
