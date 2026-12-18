import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { writePrivateFile } from '../src/privateFile.js'

const SRC = path.resolve(import.meta.dirname, '../src')
const folder = () => mkdtempSync(path.join(os.tmpdir(), 'manor-private-file-'))

/**
 * The OAuth token file was once written in place and made owner-only afterwards, then
 * got its own copy of the Composio key's temporary-file write. A third writer takes
 * `writePrivateFile`; the files listed here keep their own for the reason given.
 */
const OWN_WRITE = new Set([
  'privateFile.ts',
  'drivers/codexInstallation.ts', // its pointer's temporary name is what its own stale-file sweep looks for
])
const writesPrivately = (text: string): boolean => /\bmode: 0o600\b/.test(text) && /\brename\(/.test(text)

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sources(full)
    return entry.name.endsWith('.ts') ? [full] : []
  })
}

describe('writePrivateFile', () => {
  it('writes a new file owner-only and leaves nothing beside it', async () => {
    const dir = folder()
    const file = path.join(dir, 'token.json')
    await writePrivateFile(file, 'secret')
    expect(readFileSync(file, 'utf8')).toBe('secret')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readdirSync(dir)).toEqual(['token.json'])
  })

  it('replaces a file others could read with an owner-only one', async () => {
    const dir = folder()
    const file = path.join(dir, '.env')
    writeFileSync(file, 'old', { mode: 0o644 })
    const replaced = statSync(file).ino
    await writePrivateFile(file, 'new')
    expect(readFileSync(file, 'utf8')).toBe('new')
    // Another file renamed into place, not the old one written over while a reader may hold it.
    expect(statSync(file).ino).not.toBe(replaced)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readdirSync(dir)).toEqual(['.env'])
  })

  it('stays owner-only under a umask that would take the owner bits away', async () => {
    const dir = folder()
    const file = path.join(dir, 'token.json')
    const before = process.umask(0o277)
    try {
      await writePrivateFile(file, 'secret')
    } finally {
      process.umask(before)
    }
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('removes its temporary file and keeps the old one when the replace fails', async () => {
    const dir = folder()
    const file = path.join(dir, 'token.json')
    // A folder with something in it cannot be renamed over, so the replace step fails.
    mkdirSync(file)
    writeFileSync(path.join(file, 'kept'), 'old')
    await expect(writePrivateFile(file, 'new')).rejects.toThrow()
    expect(readdirSync(dir)).toEqual(['token.json'])
    expect(readFileSync(path.join(file, 'kept'), 'utf8')).toBe('old')
  })

  it('is the only temporary-file write of an owner-only file', () => {
    const copies = sources(SRC)
      .map((file) => path.relative(SRC, file))
      .filter((file) => !OWN_WRITE.has(file) && writesPrivately(readFileSync(path.join(SRC, file), 'utf8')))
      .map((file) => `src/${file}`)
    expect(copies, `${copies.join('\n')}\nWrite a file that holds a secret with writePrivateFile from src/privateFile.ts.`).toEqual([])
  })

  it('recognises the copy it replaced', () => {
    // mcp/oauth.ts, 2026-12-15.
    expect(writesPrivately("    await writeFile(temporary, JSON.stringify(tokens), { mode: 0o600, flag: 'wx' })\n    await rename(temporary, file)\n")).toBe(true)
  })
})
