import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(import.meta.dirname, '../src')

/**
 * Taking a map's first key is how a bounded cache drops its oldest entry. `setLru` has
 * done that since 2026-12-11, and four days later a new cache evicted by hand again.
 * The sites listed here differ from it on purpose and are counted, never added to.
 */
const ALLOWED: Record<string, number> = {
  'setLru.ts': 1, // the helper itself
  'workCompletion.ts': 1, // makes room before the write, after an await: a second miss on one key evicts again
  'semanticMemory.ts': 1, // same shape as workCompletion.ts
  'drivers/codexRollout.ts': 1, // its loop also trims what the unbounded second writer added
  'stores/sqliteTranscript.ts': 1, // bounded by bytes as well as count, and a read refreshes the entry
}
const OLDEST_KEY = /\.keys\(\)\.next\(\)/g

const evictions = (text: string): number => text.match(OLDEST_KEY)?.length ?? 0

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sources(full)
    return entry.name.endsWith('.ts') ? [full] : []
  })
}

describe('bounded caches', () => {
  it('adds no new cache that evicts by hand', () => {
    const added = sources(SRC).flatMap((full) => {
      const file = path.relative(SRC, full)
      const count = evictions(readFileSync(full, 'utf8'))
      return count > (ALLOWED[file] ?? 0) ? [`src/${file} takes a map's oldest key ${count}x (allowed ${ALLOWED[file] ?? 0})`] : []
    })
    expect(added, `${added.join('\n')}\nWrite a bounded cache with setLru(map, key, value, limit) from src/setLru.ts, or list the file in ALLOWED with why it differs.`).toEqual([])
  })

  it('recognises the eviction it replaced', () => {
    // replyPredictions.ts, added 2026-12-15.
    expect(evictions('    if (this.answers.size > 128) this.answers.delete(this.answers.keys().next().value!)\n')).toBe(1)
    expect(evictions('    const oldest = map.keys().next().value\n    if (oldest !== undefined) map.delete(oldest)\n')).toBe(1)
    expect(evictions("    setLru(this.answers, key, result, 128)\n")).toBe(0)
  })
})
