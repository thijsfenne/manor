import { createHash, randomUUID } from 'node:crypto'
import type { RuntimeEvent, ThreadEvent } from '@manor/contracts'

/**
 * How many identical tool calls in a row, within one attempt of a turn, count as a loop.
 *
 * The first loop in a turn gets a nudge to change approach; a second loop after that
 * nudge ends the turn. Both happen in the background, without a line in the transcript.
 * How the nudge arrives depends on the runtime:
 * - Claude Code, Codex and Antigravity take it mid-turn through `TurnHandle.steer`, the
 *   same native path a user's addition uses (stream-json input on Claude, `turn/steer` on
 *   Codex, a second prompt on Antigravity).
 * - Grok, Cursor and the mock have no mid-turn input. Manor stops the attempt at the
 *   repeated call's result and resumes the same session with the nudge, inside the same
 *   Manor turn, like their fallback for a user's addition. A refused steer does the same.
 */
export const REPEATED_CALL_LIMIT = 3

type ToolUse = Extract<RuntimeEvent, { type: 'tool_use' }>

/** A run of identical calls that just reached the limit. */
export interface RepeatedCall {
  tool: string
  /** The call's own label as the transcript shows it, already redacted by the driver. */
  label?: string
}

/**
 * Calls that exist to wait: polling a helper or a background command with the same
 * arguments is the intended use, so a run of them is no loop. A shell command that
 * sleeps before it checks is the same thing written by hand.
 */
const WAITING_TOOL = /(?:^|__|\.)(?:task_result|BashOutput|TaskOutput|get_command_or_subagent_output)$|^manage_task$/
const SLEEPS = /(?:^|[\s;&|(])sleep\s+\d/

const isWaiting = (call: ToolUse): boolean =>
  WAITING_TOOL.test(call.tool) || (call.command !== undefined && SLEEPS.test(call.command))

/**
 * What makes two calls the same: the tool plus the digest of its full arguments, else
 * the shell command or the edits it carries. Undefined when the driver has neither (a
 * call announced before its arguments), which never counts as a repeat.
 */
function callKey(call: ToolUse): string | undefined {
  const args = call.inputKey ?? call.command ?? (call.edits === undefined ? undefined : JSON.stringify(call.edits))
  return args === undefined ? undefined : `${call.tool}\0${args}`
}

/**
 * Counts identical top-level calls in a row for one provider attempt. `observe` is
 * true for the call that completes a run of `REPEATED_CALL_LIMIT`; the run then starts
 * over, so a second loop needs the full count again.
 */
export function createRepeatWatch() {
  let last: string | undefined
  let run = 0
  /** Starts the count over, also for calls sent before Manor acted on a run. */
  const reset = () => {
    last = undefined
    run = 0
  }
  return {
    observe(call: ToolUse): boolean {
      // A helper's own calls are another agent's steps and neither count nor break the run.
      if (call.parentToolCallId !== undefined) return false
      const key = isWaiting(call) ? undefined : callKey(call)
      if (key === undefined) {
        reset()
        return false
      }
      run = key === last ? run + 1 : 1
      last = key
      if (run < REPEATED_CALL_LIMIT) return false
      reset()
      return true
    },
    reset,
  }
}

export function repeatedCallOf(call: ToolUse): RepeatedCall {
  const label = call.subject ?? call.detail ?? call.command
  return { tool: call.tool, ...(label === undefined ? {} : { label: label.replace(/\s+/g, ' ').slice(0, 200) }) }
}

/**
 * Digest of a tool call's full arguments, for `RuntimeEvent` `inputKey`. Never stored.
 * Undefined while the provider has not sent the arguments yet.
 */
export function toolInputKey(input: unknown): string | undefined {
  return input === undefined ? undefined : createHash('sha256').update(stableJson(input)).digest('base64url').slice(0, 22)
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** What the agent is told, mid-turn or at the start of the resumed attempt. Never stored. */
export const repeatNudge = (call: RepeatedCall): Extract<ThreadEvent, { type: 'system_note' }> => ({
  id: `repeat_nudge_${randomUUID()}`,
  ts: Date.now(),
  type: 'system_note',
  kind: 'info',
  text: `You called ${call.tool}${call.label === undefined ? '' : ` (${call.label})`} with the same arguments ${REPEATED_CALL_LIMIT} times in a row. `
    + 'Repeating it will not change the result. Stop and try a different approach: check your assumptions, use another tool or other arguments, '
    + 'or tell the user what is blocking you. If you repeat one step again this turn, Manor ends the turn.',
})
