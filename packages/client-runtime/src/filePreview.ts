import { PDF_MIME, type DeliveredFile } from '@manor/contracts'
import { fileTextKind, PICTURE_MIMES } from './dmFiles'
import { plainNotificationText } from './plainPreview'
import { readNote } from './vaultNotes'

/**
 * What the card of a delivered file shows of the file itself, the same on the Mac and the
 * phone: the picture, the first page of a PDF as a picture the server draws, or the first
 * lines of a text file. Null is the type glyph: a type nothing here can draw, an HTML page
 * (which is drawn into the chat instead; its source is not a preview), a picture too
 * large to load for a thumbnail and a file whose bytes are gone.
 */
export type FilePreviewKind = 'picture' | 'pdf' | 'markdown' | 'text'

/** A picture is its own preview, so a larger one shows the glyph instead of loading whole for a thumbnail. */
export const PICTURE_PREVIEW_BYTES = 2 * 1_024 * 1_024

export function filePreviewKind(file: Pick<DeliveredFile, 'name' | 'mime' | 'size' | 'src'>): FilePreviewKind | null {
  if (file.src === undefined || file.mime === 'text/html') return null
  if (PICTURE_MIMES.has(file.mime) || file.mime === 'image/svg+xml') return file.size <= PICTURE_PREVIEW_BYTES ? 'picture' : null
  if (file.mime === PDF_MIME) return 'pdf'
  return fileTextKind(file)
}

/** The picture of a delivered PDF's first page, which the media route draws for `preview=1`. */
export const pdfPreviewUrl = (src: string): string => `${src}${src.includes('?') ? '&' : '?'}preview=1`

/** How much of a text file a card asks for: its first bytes as a range, never the whole file. */
export const TEXT_PREVIEW_BYTES = 2_048
export const TEXT_PREVIEW_RANGE = `bytes=0-${TEXT_PREVIEW_BYTES - 1}`

const MAX_LINES = 12
const MAX_LINE_CHARS = 90
const HEADING = /^[ \t]{0,3}#{1,6}\s+\S/
/** A table's `|---|:--:|` line, which says nothing once the pipes are gone. */
const TABLE_RULE = /^[\s|:-]*-[\s|:-]*$/

export interface PreviewLine {
  text: string
  /** A Markdown heading, drawn a step stronger. */
  heading: boolean
}

/**
 * The first lines of a text file as a card shows them: blank lines out, long lines cut,
 * and for Markdown the frontmatter gone and the syntax flattened to its words. `text` is
 * what the range answered. Of a file longer than the range it stops mid-file, so its last
 * line may be half a line (or half a character) and is left out. Empty when nothing
 * readable is left, which the card shows as the type glyph.
 */
export function textPreviewLines(file: Pick<DeliveredFile, 'name' | 'size'>, text: string, kind: 'markdown' | 'text'): PreviewLine[] {
  const cut = text.slice(0, TEXT_PREVIEW_BYTES).replace(/\r\n?/g, '\n')
  const lastBreak = cut.lastIndexOf('\n')
  const partial = file.size > TEXT_PREVIEW_BYTES || text.length > TEXT_PREVIEW_BYTES
  const complete = partial && lastBreak !== -1 ? cut.slice(0, lastBreak) : cut
  if (kind === 'text') return shape(complete.split('\n').map((line) => ({ text: line, heading: false })))
  const note = readNote(file.name, complete)
  const lines = note.body.split('\n').filter((line) => !TABLE_RULE.test(line)).map((line) => ({
    // A table row reads as its cells; the flattening takes the rest of the syntax.
    text: plainNotificationText(line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').replace(/\s*\|\s*/g, '   ')),
    heading: HEADING.test(line),
  }))
  return shape(note.heading === null ? lines : [{ text: note.heading, heading: true }, ...lines])
}

const shape = (lines: PreviewLine[]): PreviewLine[] =>
  lines
    .map((line) => ({ ...line, text: line.text.trim().slice(0, MAX_LINE_CHARS) }))
    .filter((line) => line.text !== '')
    .slice(0, MAX_LINES)

/**
 * Previews a client already read, by the file's link, so a card that mounts again (its
 * row scrolled back, its chat opened again) shows its lines at once and asks nothing.
 * In memory only: a link is signed for one server process.
 */
export function createPreviewCache<T>(limit = 200) {
  const kept = new Map<string, T>()
  return {
    get: (key: string): T | undefined => kept.get(key),
    set(key: string, value: T): void {
      kept.delete(key)
      kept.set(key, value)
      if (kept.size > limit) kept.delete(kept.keys().next().value as string)
    },
  }
}
