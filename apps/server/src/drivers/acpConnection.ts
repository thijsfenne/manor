import { type JsonRecord } from '../mcp/stdio.js'
import type { ChildLike } from './cliTurn.js'
import { isRecord } from '../isRecord.js'

/** An error the agent answered a request with. */
export class AcpError extends Error {
  constructor(message: string, readonly code: number | undefined, readonly data: unknown) {
    super(message)
  }
}

/** The agent process ended, or could not be started or written to. */
export class AcpClosed extends Error {}

interface AcpHandlers {
  notification(method: string, params: JsonRecord): void
  /** The agent asks the client something; what it resolves to is the answer. */
  request(method: string, params: JsonRecord): Promise<unknown>
  /** Anything arrived on stdout. */
  activity?(): void
  stderr?(text: string): void
}

/** ACP's "method not found", for a client feature Manor does not advertise. */
export const METHOD_NOT_FOUND = -32601

/** An Agent Client Protocol agent on a child's stdin and stdout: one JSON-RPC message per line. */
export class AcpConnection {
  private nextId = 1
  private readonly pending = new Map<number, { resolve(value: JsonRecord): void; reject(error: Error): void }>()
  private ended: AcpClosed | undefined

  constructor(private readonly child: ChildLike, private readonly handlers: AcpHandlers) {
    let buffer = ''
    child.stdout?.setEncoding?.('utf8')
    child.stdout?.on('data', (chunk: string | Buffer) => {
      buffer += chunk.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) if (line.trim().length > 0) this.read(line)
    })
    child.stderr?.setEncoding?.('utf8')
    child.stderr?.on('data', (chunk: string | Buffer) => handlers.stderr?.(chunk.toString()))
    child.stdin?.on('error', (error: Error) => this.end(`could not write to the agent: ${error.message}`))
    child.on('error', (error: Error) => this.end(`could not start the agent: ${error.message}`))
    child.on('close', (code: number | null) => {
      if (buffer.trim().length > 0) this.read(buffer)
      buffer = ''
      this.end(`the agent exited with code ${code ?? 'unknown'}`)
    })
  }

  request(method: string, params: JsonRecord): Promise<JsonRecord> {
    if (this.ended !== undefined) return Promise.reject(this.ended)
    const id = this.nextId
    this.nextId += 1
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.write({ id, method, params })
    })
  }

  notify(method: string, params: JsonRecord): void {
    if (this.ended === undefined) this.write({ method, params })
  }

  private write(message: JsonRecord): void {
    this.child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }

  private end(reason: string): void {
    if (this.ended !== undefined) return
    this.ended = new AcpClosed(reason)
    for (const { reject } of this.pending.values()) reject(this.ended)
    this.pending.clear()
  }

  private read(line: string): void {
    this.handlers.activity?.()
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      // The agent may print a plain line; only its protocol messages count.
      return
    }
    if (!isRecord(message)) return
    const params = isRecord(message['params']) ? message['params'] : {}
    const { method, id } = message
    if (typeof method === 'string') {
      if (id === undefined || id === null) this.handlers.notification(method, params)
      else void this.answer(id, method, params)
      return
    }
    const waiting = typeof id === 'number' ? this.pending.get(id) : undefined
    if (waiting === undefined) return
    this.pending.delete(id as number)
    const { error, result } = message
    if (isRecord(error)) {
      waiting.reject(new AcpError(
        typeof error['message'] === 'string' ? error['message'] : 'the agent refused the request',
        typeof error['code'] === 'number' ? error['code'] : undefined,
        error['data'],
      ))
    } else waiting.resolve(isRecord(result) ? result : {})
  }

  private async answer(id: unknown, method: string, params: JsonRecord): Promise<void> {
    try {
      const result = await this.handlers.request(method, params)
      if (this.ended === undefined) this.write({ id, result })
    } catch (error) {
      if (this.ended !== undefined) return
      this.write({ id, error: { code: error instanceof AcpError ? error.code ?? -32603 : -32603, message: error instanceof Error ? error.message : 'failed' } })
    }
  }
}
