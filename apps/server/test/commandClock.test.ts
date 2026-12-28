import type { RuntimeEvent } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { commandNudge, createCommandClock } from '../src/commandClock.js'

const MINUTE = 60_000

function clocked() {
  let at = 0
  const clock = createCommandClock(() => at)
  return {
    clock,
    wait: (minutes: number) => { at += minutes * MINUTE },
    use: (toolCallId: string, extra: Partial<Extract<RuntimeEvent, { type: 'tool_use' }>> = {}) =>
      clock.observe({ type: 'tool_use', toolCallId, tool: 'Shell', command: 'pnpm test', ...extra }),
    done: (toolCallId: string) => clock.observe({ type: 'tool_result', toolCallId, outcome: 'success' }),
  }
}

describe('the command clock', () => {
  it('tells once per mark, with the minutes measured', () => {
    const t = clocked()
    const run = (id: string, minutes: number) => { t.use(id); t.wait(minutes); return t.done(id) }
    expect(run('a', 5)).toBeUndefined()
    // Time between commands is not the commands'.
    t.wait(30)
    expect(run('b', 4)).toEqual({ minutes: 9, last: false })
    expect(run('c', 1)).toBeUndefined()
    expect(run('d', 7)).toEqual({ minutes: 17, last: true })
    expect(run('e', 60)).toBeUndefined()
  })

  it('counts commands beside each other once and leaves out other tools and a helper\'s commands', () => {
    const t = clocked()
    t.use('a'); t.wait(3)
    t.use('b'); t.wait(3)
    expect(t.done('a')).toBeUndefined()
    t.wait(1)
    expect(t.done('b')).toBeUndefined()
    t.use('helper', { parentToolCallId: 'task' }); t.wait(20)
    expect(t.done('helper')).toBeUndefined()
    t.clock.observe({ type: 'tool_use', toolCallId: 'review', tool: 'mcp__manor__task_result' }); t.wait(20)
    expect(t.done('review')).toBeUndefined()
    t.use('c'); t.wait(1)
    expect(t.done('c')).toEqual({ minutes: 8, last: false })
  })

  it('keeps the time of a command its attempt left open, and starts the next attempt clean', () => {
    const t = clocked()
    t.use('a'); t.wait(8)
    t.clock.endAttempt()
    t.wait(50)
    t.use('b')
    expect(t.done('b')).toEqual({ minutes: 8, last: false })
  })

  it('skips straight to the last message after one very long command', () => {
    const t = clocked()
    t.use('a'); t.wait(25)
    expect(t.done('a')).toEqual({ minutes: 25, last: true })
    t.use('b')
    expect(t.done('b')).toBeUndefined()
  })

  it('asks for less repetition, never for less proof', () => {
    for (const last of [false, true]) {
      const { text } = commandNudge({ minutes: 9, last })
      expect(text).toContain('9 minutes')
      expect(text).toMatch(/only what failed or what (a|the) fix touches/)
      expect(text).toMatch(/run (them )?once/)
    }
  })
})
