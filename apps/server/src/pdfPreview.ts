import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setLru } from './setLru.js'

/** A JPEG of a PDF's first page, or undefined where it cannot be drawn. */
export type PdfPreviewer = (id: string, bytes: Uint8Array) => Promise<Uint8Array | undefined>

/** macOS's own image tool, which draws a PDF's first page; no other platform has it. */
const SIPS = '/usr/bin/sips'
/** The long edge in pixels: an A4 page comes out about 990 wide, sharp on a phone card at 3x. */
const LONG_EDGE = 1_400
const TIMEOUT_MS = 15_000
/** About 100 KB each, so a few megabytes at most. */
const MAX_KEPT = 48

const isJpeg = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
/** The header may sit anywhere in the first 1024 bytes. */
const isPdf = (bytes: Uint8Array) => Buffer.from(bytes.subarray(0, 1_024)).includes('%PDF-')

async function drawWithSips(bytes: Uint8Array): Promise<Uint8Array | undefined> {
  if (process.platform !== 'darwin') return undefined
  const folder = await mkdtemp(path.join(tmpdir(), 'manor-pdf-'))
  try {
    const source = path.join(folder, 'page.pdf')
    const target = path.join(folder, 'page.jpg')
    await writeFile(source, bytes)
    await new Promise<void>((resolve, reject) => {
      execFile(SIPS, ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', String(LONG_EDGE), source, '--out', target], { timeout: TIMEOUT_MS }, (error) =>
        (error === null ? resolve() : reject(error)))
    })
    return await readFile(target)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/**
 * Draws the first page of a delivered PDF for the card both clients show, so neither
 * loads the document for a thumbnail. One page is drawn at a time, so a chat that opens
 * on many PDFs does not start a process per file, and each result is kept by file id: a
 * stored file never changes. A file that cannot be drawn answers undefined and its card
 * shows the type glyph. That answer is kept too when it cannot change (not a PDF, no tool
 * on this platform), but not when the draw itself failed: a timeout on a busy Mac may
 * pass the next time the card asks.
 */
export function createPdfPreviewer(draw: (bytes: Uint8Array) => Promise<Uint8Array | undefined> = drawWithSips): PdfPreviewer {
  const kept = new Map<string, Promise<Uint8Array | undefined>>()
  let last: Promise<unknown> = Promise.resolve()
  return (id, bytes) => {
    const known = kept.get(id)
    if (known !== undefined) {
      setLru(kept, id, known, MAX_KEPT)
      return known
    }
    const drawn: Promise<Uint8Array | undefined> = last.then(async () => {
      if (!isPdf(bytes)) return undefined
      try {
        const picture = await draw(bytes)
        return picture !== undefined && isJpeg(picture) ? picture : undefined
      } catch {
        if (kept.get(id) === drawn) kept.delete(id)
        return undefined
      }
    })
    last = drawn
    setLru(kept, id, drawn, MAX_KEPT)
    return drawn
  }
}
