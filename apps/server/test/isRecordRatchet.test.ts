import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(import.meta.dirname, '../src')
const SHARED = 'isRecord.ts'

/**
 * The server had 21 private copies of this guard by 2026-12-18, 13 that let an array
 * pass and 8 that did not, all under the same name. A file that picks the wrong one
 * changes what a payload check accepts, so both meanings live in `src/isRecord.ts`
 * under their own names and no file defines its own.
 */
const NAMED = /\b(?:const|function) isRecord\b/
/** A type guard whose whole body is the object check, whatever it is called. */
const SAME_BODY =
  /\(\s*(\w+): unknown\s*\): \1 is [\w<>, ]+?\s*(?:=>|\{\s*return)\s*typeof \1 === 'object' && \1 !== null(?:\s*&& !Array\.isArray\(\1\))?(?!\s*(?:&&|\|\|))/

const copies = (text: string): boolean => NAMED.test(text) || SAME_BODY.test(text)

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sources(full)
    return entry.name.endsWith('.ts') ? [full] : []
  })
}

describe('record guards', () => {
  it('defines the record guards in one file only', () => {
    const found = sources(SRC)
      .map((file) => path.relative(SRC, file))
      .filter((file) => file !== SHARED && copies(readFileSync(path.join(SRC, file), 'utf8')))
      .map((file) => `src/${file}`)
    expect(found, `${found.join('\n')}\nImport isRecord (an array passes) or isNonArrayRecord (an array fails) from src/isRecord.ts instead of defining the guard again.`).toEqual([])
  })

  it('recognises the copies it replaced', () => {
    // mailWatch.ts, added 2026-12-15 while mcp/stdio.ts already exported the same guard.
    expect(copies("const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null\n")).toBe(true)
    // effectCapability.ts: the same guard under another name.
    expect(copies("const record = (value: unknown): value is Record<string, unknown> =>\n  typeof value === 'object' && value !== null && !Array.isArray(value)\n")).toBe(true)
    expect(copies("function isRecord(value: unknown): value is Record<string, unknown> {\n  return typeof value === 'object' && value !== null\n}\n")).toBe(true)
  })

  it('leaves a guard that checks more than the object alone', () => {
    expect(copies("const isState = (value: unknown): value is State =>\n  typeof value === 'object' && value !== null && 'tracked' in value\n")).toBe(false)
    expect(copies("import { isRecord } from './isRecord.js'\nif (isRecord(body)) use(body)\n")).toBe(false)
  })
})
