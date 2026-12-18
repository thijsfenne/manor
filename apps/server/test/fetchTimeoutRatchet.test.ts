import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(import.meta.dirname, '../src')

/**
 * A `fetch` without a signal waits five minutes on a server that never answers, and
 * holds a queue, a tool call or a screen that long. Each place fixed that by itself as
 * it was hit, the last on 2026-12-15. The calls counted here wait for a person or a
 * helper on purpose; a new one that must outlast five minutes takes `node:http`, as
 * `postUntilAnswered` in `mcp/interactionServer.ts` does.
 */
const ALLOWED: Record<string, number> = {
  'mcp/httpConnector.ts': 1, // authorize: the user's approval card
  'mcp/interactionServer.ts': 2, // message_agent: an approval, then the other agent's reply; subagents: the server answers at 240 s itself
}

/** Each bare `fetch(...)` call with its arguments; a method such as `client.fetch(` is not one. */
function fetchCalls(text: string): string[] {
  return [...text.matchAll(/(?<![.\w])fetch\(/g)].map((match) => {
    let depth = 0
    let end = match.index + match[0].length - 1
    for (; end < text.length; end += 1) {
      if (text[end] === '(') depth += 1
      else if (text[end] === ')' && --depth === 0) break
    }
    return text.slice(match.index, end + 1)
  })
}
const unbounded = (text: string): number => fetchCalls(text).filter((call) => !/\bsignal\b/.test(call)).length

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sources(full)
    return entry.name.endsWith('.ts') ? [full] : []
  })
}

describe('network calls', () => {
  it('adds no fetch without a time limit', () => {
    const added = sources(SRC).flatMap((full) => {
      const file = path.relative(SRC, full)
      const count = unbounded(readFileSync(full, 'utf8'))
      return count > (ALLOWED[file] ?? 0) ? [`src/${file} calls fetch without a signal ${count}x (allowed ${ALLOWED[file] ?? 0})`] : []
    })
    expect(added, `${added.join('\n')}\nPass signal: AbortSignal.timeout(ms), or list the file in ALLOWED with who the call waits for.`).toEqual([])
  })

  it('recognises the call it was written for', () => {
    // mcp/httpConnector.ts before 2026-12-15: a hung upstream held the connector's queue.
    expect(unbounded("  const response = await fetch(upstream.url!, { method: 'POST', headers, body })\n")).toBe(1)
    expect(unbounded("  const response = await fetch(upstream.url!, { method: 'POST', headers, body, signal })\n")).toBe(0)
    expect(unbounded("  for await (const message of client.fetch(range, { envelope: true })) seen.push(message)\n")).toBe(0)
  })
})
