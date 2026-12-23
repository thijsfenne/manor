import { useCallback, useEffect, useRef, useState } from 'react'
import { dmFileKind, type DeliveredFile } from '@manor/contracts'
import { deliveredViewerFile, dmFileTypeLabel } from '@manor/client-runtime/dm-files'
import {
  createPreviewCache,
  filePreviewKind,
  pdfPreviewUrl,
  TEXT_PREVIEW_RANGE,
  textPreviewLines,
  type PreviewLine,
} from '@manor/client-runtime/file-preview'
import { isUnlinked } from '@manor/client-runtime/unlinked-media'
import { FileThumb } from './agents/FileThumb'

/**
 * Small on purpose: a larger preview outweighs the reply it follows. A turn's cards sit in
 * columns of one width, at least the narrow size, so two still fit side by side in a
 * project thread's half of the window and every row lines up.
 */
const CARD_WIDTH = 224
const NARROW_CARD_WIDTH = 168
/** The columns a turn's cards sit in. */
export const FILE_CARD_COLUMNS = `repeat(auto-fill, minmax(${NARROW_CARD_WIDTH}px, 1fr))`
/** One height for every type, so a card has its final size before anything loaded and a row of cards lines up. */
const PREVIEW_HEIGHT = 80

/**
 * One delivered file as a card, the same in a DM, a project thread and a Session: a
 * preview of the file on top, then its type and name, in the Library hover card's look.
 * The whole card is one button that opens the file viewer, which draws the file or shows
 * its size, and holds Download and Open in default app; the card itself carries neither.
 */
export function DeliveredFileCard({ file, onOpen }: { file: DeliveredFile; onOpen: () => void }) {
  const type = dmFileTypeLabel(dmFileKind(file.mime))
  return (
    <button
      type="button"
      aria-label={`Open ${file.name}`}
      disabled={isUnlinked(file.src)}
      onClick={onOpen}
      style={{ maxWidth: CARD_WIDTH }}
      className="block w-full min-w-0 cursor-pointer overflow-hidden rounded-xl border border-line bg-composer-tray p-0 text-left outline-none [font:inherit] hover:border-muted focus-visible:outline-2 focus-visible:outline-primary"
    >
      <FilePreview file={file} />
      <span className="flex min-w-0 flex-col gap-0.5 px-3 pt-2 pb-2.5">
        <span className="text-meta text-dim">{file.src === undefined ? `${type}, unavailable` : type}</span>
        <span className="line-clamp-2 break-words text-[13px] font-medium text-text">{file.name}</span>
      </span>
    </button>
  )
}

/**
 * The preview area: the picture, a PDF's first page as the server draws it, or a text
 * file's first lines; the type glyph for every other file and for a preview that does
 * not load. Pictures load only near the window, and text asks for its first bytes there,
 * so a long chat opens without reading any file.
 */
function FilePreview({ file }: { file: DeliveredFile }) {
  const kind = filePreviewKind(file)
  const [failed, setFailed] = useState(false)
  const fail = useCallback(() => setFailed(true), [])
  const glyph = <FileThumb file={deliveredViewerFile(file)} glyph={20} mark className="h-full w-full" />
  return (
    <span className="block w-full overflow-hidden bg-surface-2" style={{ height: PREVIEW_HEIGHT }}>
      {kind === null || failed || file.src === undefined || isUnlinked(file.src) ? glyph
        : kind === 'picture' ? <PicturePreview src={file.src} onFail={fail} />
        : kind === 'pdf' ? <PicturePreview src={pdfPreviewUrl(file.src)} sheet onFail={fail} />
        : <TextPreview file={file} src={file.src} kind={kind} onFail={fail} />}
    </span>
  )
}

/** A picture, or a PDF's first page on its white sheet, from the top; it fades in once it is there. */
function PicturePreview({ src, sheet = false, onFail }: { src: string; sheet?: boolean; onFail: () => void }) {
  const [loaded, setLoaded] = useState(false)
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      draggable={false}
      onLoad={() => setLoaded(true)}
      onError={onFail}
      className={`block h-full w-full object-cover object-top motion-safe:transition-opacity duration-150 ${sheet ? 'bg-page' : ''} ${loaded ? 'opacity-100' : 'opacity-0'}`}
    />
  )
}

/** How far outside the window a text file's first lines are asked for. */
const NEAR = '600px 0px'
const textPreviews = createPreviewCache<PreviewLine[]>()

function TextPreview({ file, src, kind, onFail }: { file: DeliveredFile; src: string; kind: 'markdown' | 'text'; onFail: () => void }) {
  const boxRef = useRef<HTMLSpanElement>(null)
  const [lines, setLines] = useState(() => textPreviews.get(src))
  const { name, size } = file

  useEffect(() => {
    const box = boxRef.current
    if (lines !== undefined || box === null) return
    const controller = new AbortController()
    const read = async () => {
      const response = await fetch(src, { headers: { Range: TEXT_PREVIEW_RANGE }, signal: controller.signal })
      if (!response.ok) throw new Error(`The file answered ${response.status}.`)
      const found = textPreviewLines({ name, size }, await response.text(), kind)
      textPreviews.set(src, found)
      setLines(found)
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting !== true) return
      observer.disconnect()
      read().catch(() => {
        if (!controller.signal.aborted) onFail()
      })
    }, { rootMargin: NEAR })
    observer.observe(box)
    return () => {
      observer.disconnect()
      controller.abort()
    }
  }, [src, name, size, kind, lines, onFail])

  // Nothing readable in the first lines: the glyph says more than an empty sheet.
  useEffect(() => {
    if (lines?.length === 0) onFail()
  }, [lines, onFail])

  return (
    <span ref={boxRef} className="block h-full w-full overflow-hidden px-3 pt-2.5 text-meta leading-4 text-muted [mask-image:linear-gradient(to_bottom,black_55%,transparent)]">
      {lines?.map((line, at) => (
        <span key={at} className={`block truncate ${line.heading ? 'font-medium text-text' : ''}`}>{line.text}</span>
      ))}
    </span>
  )
}
