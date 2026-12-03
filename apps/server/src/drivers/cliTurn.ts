import { spawn } from 'node:child_process'
import type { AgentConfig, RuntimeEvent, TurnInput } from '@manor/contracts'
import type { AsyncQueue } from '../asyncQueue.js'
import { catchUpStyle, composeCatchUp } from '../composer.js'
import { cliShutdownStarted } from './childTermination.js'
import { redactToolActivity } from './toolActivity.js'

// The spawned-process shapes every CLI driver uses, and the turn plumbing shared by
// the one-process-per-turn CLI drivers (Grok, Cursor).

/** The bits of a spawned process this driver touches; narrow so tests can fake it. */
export interface ChildLike {
  readonly pid?: number
  readonly stdout: NodeJS.ReadableStream | null
  readonly stderr: NodeJS.ReadableStream | null
  readonly stdin: NodeJS.WritableStream | null
  kill(signal?: NodeJS.Signals): boolean
  on(event: 'close', listener: (code: number | null) => void): void
  on(event: 'error', listener: (error: Error) => void): void
}

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => ChildLike

/** Own process group so TERM/KILL can reach background shells after the CLI exits. */
export const spawnDetached: SpawnFn = (command, args, options) =>
  spawn(command, [...args], { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true })

/** The turn's prompt on stdin: the catch-up, with the resent persona block when there is one. */
export function turnCatchUp(input: TurnInput, agents: () => readonly AgentConfig[], contextBlock: string | undefined): string {
  return composeCatchUp({
    events: input.catchUp,
    ...(input.catchUpSummary === undefined ? {} : { summary: input.catchUpSummary }),
    agents: agents(),
    isFullCatchUp: input.isFullCatchUp,
    ...catchUpStyle(input),
    repoPaths: input.repoPaths,
    ...(input.repoAccess === undefined ? {} : { repoAccess: input.repoAccess }),
    ...(contextBlock === undefined ? {} : { contextBlock }),
    imagePaths: input.imagePaths ?? [],
  })
}

/** The event with every granted secret value the CLI echoed taken out. */
export const redactEvent = (event: RuntimeEvent, redact: (message: string) => string): RuntimeEvent =>
  event.type === 'error'
    ? { ...event, message: redact(event.message) }
    : event.type === 'tool_use' || event.type === 'tool_result'
      ? redactToolActivity(event, redact)
      : event

interface TurnChildPlumbing {
  command: string
  spawn(): ChildLike
  prompt: string
  queue: AsyncQueue<RuntimeEvent>
  fail(message: string): void
  /** The driver tracks the child here; runs before any of its output is read. */
  started(child: ChildLike): void
  consume(line: string): void
  stderr(text: string): void
  /** Runs after the last stdout line was consumed. */
  closed(code: number | null): Promise<void>
}

/**
 * Starts the turn's CLI unless the server is shutting down, feeds its stdout to
 * `consume` line by line and its stderr to `stderr`, then writes the prompt to stdin.
 */
export function startTurnChild(turn: TurnChildPlumbing): void {
  if (cliShutdownStarted()) {
    turn.fail('server is shutting down')
    return
  }
  let spawned: ChildLike
  try {
    spawned = turn.spawn()
  } catch (error: unknown) {
    turn.fail(`could not start ${turn.command}: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  turn.started(spawned)

  let buffer = ''
  spawned.stdout?.setEncoding?.('utf8')
  // A slow consumer pauses this stdout instead of buffering without limit.
  turn.queue.throttle(spawned.stdout)
  spawned.stdout?.on('data', (chunk: string | Buffer) => {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (line.trim().length > 0) turn.consume(line)
    }
  })

  spawned.stderr?.setEncoding?.('utf8')
  spawned.stderr?.on('data', (chunk: string | Buffer) => {
    turn.stderr(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
  })

  spawned.on('error', (error: Error) => turn.fail(`could not start ${turn.command}: ${error.message}`))
  spawned.stdin?.on('error', (error: Error) => turn.fail(`could not write to ${turn.command} stdin: ${error.message}`))
  spawned.on('close', (code: number | null) => {
    void (async () => {
      if (buffer.trim().length > 0) {
        turn.consume(buffer)
        buffer = ''
      }
      await turn.closed(code)
    })()
  })

  spawned.stdin?.end(turn.prompt)
}
