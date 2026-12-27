import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { setLru } from './setLru.js'
import { materialisedImageStem } from './scratch.js'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { PDF_MIME, type DeliveredFile, type EventDocument, type EventImage, type GoalEvidence, type ServerMessage, type ThreadEvent, type WorkHandoff } from '@manor/contracts'
import { HTML_VIEW_CSP, htmlViewPage, type ViewTheme } from './deliveredPageView.js'
import { createPdfPreviewer, type PdfPreviewer } from './pdfPreview.js'

export { injectManorPrelude, type ViewTheme } from './deliveredPageView.js'

export const CHAT_MEDIA_PREFIX = '/media/'

/**
 * The unsigned path of one stored file: its chat, its event and its slot there. A slot is
 * a picture's index, `d` plus a document's index, `t` plus a text file's, `f0` for a
 * delivered file, `e` for a result's screenshot or `i` plus a tool call's target index
 * for a picture that call read or wrote, so no two kinds share a link. A delivered PDF's
 * link answers `?preview=1` with a picture of its first page.
 */
export const mediaPath = (chatId: string, eventId: string, slot: string) =>
  `${encodeURIComponent(chatId)}/${encodeURIComponent(eventId)}/${slot}`

/**
 * Delivered files a browser shows itself rather than saving. Everything else, HTML
 * and SVG included, downloads; `?download=1` downloads these too.
 */
const INLINE_FILE_MIMES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/csv'])

/**
 * Pages the chat preview and the Mac's in-app Browser ask for with `?view=1`. Both keep
 * an opaque origin, so a persona's file never acts as Manor. SVG stays script-free.
 */
const VIEW_FILE_MIMES = new Set(['text/html', 'image/svg+xml'])

/** Every delivered file, SVG included, unless it is an HTML page asked for with `?view=1`. */
const FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"

/** A tool target the trace may show as a thumbnail; the bytes still have to say PNG, JPEG or WebP. */
const RASTER_PATH = /\.(png|jpe?g|webp)$/i
/** A screenshot is far below this; anything larger is not worth reading for a thumbnail. */
const MAX_TOOL_IMAGE_BYTES = 25 * 1024 * 1024

/**
 * The stems of the pictures users attached in one chat. `materialiseImages` writes each
 * to the thread's `attachments` folder under that stem, which is the path the bot reads.
 */
function userImageStems(events: readonly ThreadEvent[]): Set<string> {
  const stems = new Set<string>()
  for (const event of events) addUserImages(stems, event)
  return stems
}

function addUserImages(stems: Set<string>, event: ThreadEvent) {
  if (event.type !== 'user_message') return
  for (const index of (event.images ?? []).keys()) stems.add(materialisedImageStem(event.id, index))
}

/**
 * Whether a tool target is a picture the user attached to a message in this chat: a file
 * in an `attachments` folder whose name is the stem of one of that chat's user pictures.
 * The user sees it in their own bubble, so the trace shows no thumbnail for it. Without
 * the chat's stems (`undefined`), every file in an `attachments` folder counts as one.
 */
export function isUserAttachment(target: string, stems: ReadonlySet<string> | undefined): boolean {
  if (path.basename(path.dirname(target)) !== 'attachments') return false
  if (stems === undefined) return true
  const name = path.basename(target)
  return stems.has(name.slice(0, name.lastIndexOf('.')))
}

const isToolImage = (target: string) => path.isAbsolute(target) && RASTER_PATH.test(target)

const DATA_URL = /^data:(image\/(?:png|jpeg|webp|svg\+xml));base64,([A-Za-z0-9+/=]+)$/
/** Enough for any header Manor's own resizers write; a miss falls back to the whole picture. */
const HEADER_CHARS = 256 * 1024
const MAX_SIZES = 4_096
const MAX_USER_IMAGE_CHATS = 256

export interface ChatMedia {
  /** Every event a client receives passes here, so no image bytes ride a snapshot or frame. */
  forClient(message: ServerMessage): ServerMessage
  /** Serves a link from `forClient`; false when the request is not a media request. */
  handle(request: IncomingMessage, response: ServerResponse): boolean
  /**
   * A chat's whole thread, read for a snapshot that holds only part of it. Its user
   * pictures are then known before that snapshot goes out.
   */
  noteThread(chatId: string, events: readonly ThreadEvent[]): void
  /**
   * User image attachment counts by event id, for a partial snapshot read without
   * loading the whole transcript into memory.
   */
  noteUserImageRefs(chatId: string, refs: readonly { eventId: string; count: number }[]): void
}

/**
 * Stored images leave the transcript as signed links. The key lives for one server
 * process: a restart re-snapshots every open chat, which hands out fresh links, so
 * nothing about a link has to survive on disk. Stored events never change their
 * pictures, which is what lets a browser cache a link for good.
 */
export function createChatMedia(options: {
  loadEvents(chatId: string): Promise<readonly ThreadEvent[]>
  loadEvent?(chatId: string, eventId: string): Promise<ThreadEvent | undefined>
  loadUserImageRefs?(chatId: string): Promise<readonly { eventId: string; count: number }[]>
  loadDocument(chatId: string, documentId: string): Promise<Uint8Array | undefined>
  key?: Buffer
  /** Draws a delivered PDF's first page for `?preview=1`; the Mac's own by default. */
  previewPdf?: PdfPreviewer
}): ChatMedia {
  const key = options.key ?? randomBytes(32)
  const previewPdf = options.previewPdf ?? createPdfPreviewer()
  const sizes = new Map<string, { width: number; height: number } | null>()
  // Per chat, the stems of its user pictures, known once a whole thread went out and kept
  // current by every user message after it. A chat without an entry links no picture from
  // an `attachments` folder; serving checks again from the transcript.
  const userImages = new Map<string, Set<string>>()

  const sign = (path: string) => createHmac('sha256', key).update(path).digest('base64url').slice(0, 32)
  const signed = (path: string) => `${CHAT_MEDIA_PREFIX}${path}/${sign(path)}`

  const sizeOf = (id: string, dataUrl: string) => {
    if (sizes.has(id)) return sizes.get(id) ?? undefined
    const size = imageSize(dataUrl)
    setLru(sizes, id, size ?? null, MAX_SIZES)
    return size
  }

  const linkImage = (chatId: string, eventId: string, index: number, image: EventImage): EventImage => {
    if (image.dataUrl === undefined) return image
    const path = mediaPath(chatId, eventId, String(index))
    const size = sizeOf(path, image.dataUrl)
    return {
      name: image.name,
      src: signed(path),
      ...(size === undefined ? {} : size),
      ...(image.annotation === undefined ? {} : { annotation: image.annotation }),
    }
  }

  const linkDocument = (chatId: string, eventId: string, index: number, document: EventDocument): EventDocument =>
    ({ ...document, src: signed(mediaPath(chatId, eventId, `d${index}`)) })

  // One delivered file per event, so its slot is always `f0`.
  const linkFile = (chatId: string, eventId: string, file: DeliveredFile): DeliveredFile =>
    ({ ...file, src: signed(mediaPath(chatId, eventId, 'f0')) })

  // A snapshot with `after` or `older`, or an older stretch, holds only part of a chat, so
  // it can add to the stems but never start them.
  const noteUserImages = (chatId: string, events: readonly ThreadEvent[], whole: boolean) => {
    const stems = userImages.get(chatId)
    if (whole) setLru(userImages, chatId, userImageStems(events), MAX_USER_IMAGE_CHATS)
    else if (stems !== undefined) {
      for (const event of events) addUserImages(stems, event)
      setLru(userImages, chatId, stems, MAX_USER_IMAGE_CHATS)
    }
  }

  const linkToolImages = (chatId: string, event: Extract<ThreadEvent, { type: 'tool_use' }>): ThreadEvent => {
    const stems = userImages.get(chatId)
    const images = (event.targets ?? []).flatMap((target, index) =>
      isToolImage(target) && !isUserAttachment(target, stems) ? [{ target, src: signed(mediaPath(chatId, event.id, `i${index}`)) }] : [])
    return images.length === 0 ? event : { ...event, images }
  }

  const linkEvent = (chatId: string, event: ThreadEvent): ThreadEvent => {
    if (event.type === 'file_delivery') return { ...event, file: linkFile(chatId, event.id, event.file) }
    if (event.type === 'tool_use') return linkToolImages(chatId, event)
    if (event.type !== 'user_message' && event.type !== 'bot_message') return event
    const documents = event.type === 'user_message' && event.documents !== undefined
      ? event.documents.map((document, index) => linkDocument(chatId, event.id, index, document))
      : undefined
    if (event.images === undefined && documents === undefined) return event
    return {
      ...event,
      ...(event.images === undefined ? {} : { images: event.images.map((image, index) => linkImage(chatId, event.id, index, image)) }),
      ...(documents === undefined ? {} : { documents }),
    }
  }

  // `e` marks a result's screenshot, stored as a document of the Session it came from.
  const linkEvidence = (chatId: string, evidence: GoalEvidence): GoalEvidence =>
    ({ ...evidence, src: signed(mediaPath(chatId, evidence.id, 'e')) })

  const linkHandoff = (handoff: WorkHandoff): WorkHandoff => {
    const evidence = handoff.goalReport?.evidence
    if (evidence === undefined || handoff.workChatId === null || handoff.goalReport === undefined) return handoff
    const chatId = handoff.workChatId
    return { ...handoff, goalReport: { ...handoff.goalReport, evidence: evidence.map((item) => linkEvidence(chatId, item)) } }
  }

  return {
    forClient(message) {
      if (message.type === 'snapshot') {
        noteUserImages(message.chatId, [...message.events, ...(message.replaced ?? [])], message.after === undefined && message.older === undefined)
        const link = (event: ThreadEvent) => linkEvent(message.chatId, event)
        return {
          ...message,
          events: message.events.map(link),
          ...(message.replaced === undefined ? {} : { replaced: message.replaced.map(link) }),
        }
      }
      if (message.type === 'older_events') {
        noteUserImages(message.chatId, message.events, false)
        return { ...message, events: message.events.map((event) => linkEvent(message.chatId, event)) }
      }
      if (message.type === 'event') {
        noteUserImages(message.chatId, [message.event], false)
        return { ...message, event: linkEvent(message.chatId, message.event) }
      }
      // A DM's file list names each file by its unsigned path; see `listDmFiles`.
      if (message.type === 'dm_files') {
        return { ...message, files: message.files.map((file) => (file.src === undefined ? file : { ...file, src: signed(file.src) })) }
      }
      if (message.type === 'directory' && message.workHandoffs.some((handoff) => handoff.goalReport?.evidence !== undefined)) {
        return { ...message, workHandoffs: message.workHandoffs.map(linkHandoff) }
      }
      return message
    },
    noteThread(chatId, events) {
      noteUserImages(chatId, events, true)
    },
    noteUserImageRefs(chatId, refs) {
      const stems = new Set<string>()
      for (const { eventId, count } of refs) {
        for (let index = 0; index < count; index += 1) stems.add(materialisedImageStem(eventId, index))
      }
      setLru(userImages, chatId, stems, MAX_USER_IMAGE_CHATS)
    },
    handle(request, response) {
      if (request.url?.startsWith(CHAT_MEDIA_PREFIX) !== true) return false
      void serve(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500, { 'cache-control': 'no-store' })
        response.end()
      })
      return true
    },
  }

  async function serve(request: IncomingMessage, response: ServerResponse) {
    const missing = () => {
      response.writeHead(404, { 'cache-control': 'no-store' })
      response.end()
    }
    const url = new URL(request.url ?? '/', 'http://manor')
    const parts = url.pathname.slice(CHAT_MEDIA_PREFIX.length).split('/')
    const head = request.method === 'HEAD'
    if ((request.method !== 'GET' && !head) || parts.length !== 4) return missing()
    const [chatPart, eventPart, indexPart, signature] = parts as [string, string, string, string]
    const path = `${chatPart}/${eventPart}/${indexPart}`
    const expected = Buffer.from(sign(path))
    const provided = Buffer.from(signature)
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return missing()

    const chatId = decodeURIComponent(chatPart)
    const eventId = decodeURIComponent(eventPart)
    // A result's screenshot is a document of its own, so it needs no transcript read.
    if (indexPart === 'e') {
      const bytes = head ? undefined : await options.loadDocument(chatId, eventId)
      const mime = bytes === undefined ? undefined : rasterMime(bytes)
      if (bytes === undefined || mime === undefined) return missing()
      response.writeHead(200, {
        'content-type': mime,
        'content-length': String(bytes.byteLength),
        'cache-control': 'private, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      })
      response.end(bytes)
      return
    }
    let event: ThreadEvent | undefined
    let allEvents: readonly ThreadEvent[] | undefined
    if (options.loadEvent !== undefined) {
      event = await options.loadEvent(chatId, eventId)
    } else {
      allEvents = await options.loadEvents(chatId)
      event = allEvents.find((candidate) => candidate.id === eventId)
    }
    if (indexPart.startsWith('i')) {
      // Only a picture this tool call named, still on disk and still a picture, and never the user's own.
      const target = event?.type === 'tool_use' ? event.targets?.[Number(indexPart.slice(1))] : undefined
      let stems: Set<string>
      if (options.loadUserImageRefs !== undefined) {
        stems = new Set<string>()
        for (const { eventId: refEventId, count } of await options.loadUserImageRefs(chatId)) {
          for (let index = 0; index < count; index += 1) stems.add(materialisedImageStem(refEventId, index))
        }
      } else {
        stems = userImageStems(allEvents ?? await options.loadEvents(chatId))
      }
      if (target === undefined || !isToolImage(target) || isUserAttachment(target, stems)) return missing()
      const info = await stat(target).catch(() => undefined)
      if (info?.isFile() !== true || info.size > MAX_TOOL_IMAGE_BYTES) return missing()
      const bytes = await readFile(target).catch(() => undefined)
      const mime = bytes === undefined ? undefined : rasterMime(bytes)
      if (bytes === undefined || mime === undefined) return missing()
      response.writeHead(200, {
        'content-type': mime,
        'content-length': String(bytes.byteLength),
        // The file can change on disk after the turn, so it is not cached for good.
        'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      })
      response.end(head ? undefined : bytes)
      return
    }
    if (indexPart === 'f0') {
      const file = event?.type === 'file_delivery' ? event.file : undefined
      const bytes = file === undefined ? undefined : await options.loadDocument(chatId, file.id)
      if (file === undefined || bytes === undefined) {
        // Opened straight in a browser tab, so the body says what happened.
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        response.end(head ? undefined : 'This file is no longer available in Manor.\n')
        return
      }
      // The card's picture of a PDF: its first page, drawn here so no client loads the document for it.
      if (url.searchParams.get('preview') === '1') {
        const picture = file.mime === PDF_MIME ? await previewPdf(file.id, bytes) : undefined
        if (picture === undefined) return missing()
        response.writeHead(200, {
          'content-type': 'image/jpeg',
          'content-length': String(picture.byteLength),
          'cache-control': 'private, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
        })
        response.end(head ? undefined : picture)
        return
      }
      const viewed = url.searchParams.get('download') !== '1' && url.searchParams.get('view') === '1' && VIEW_FILE_MIMES.has(file.mime)
      const inline = viewed || (url.searchParams.get('download') !== '1' && INLINE_FILE_MIMES.has(file.mime))
      const page = viewed && file.mime === 'text/html'
      // `theme` is the chat's colour mode (anything but `light` is dark); `embed=1` marks the
      // chat's own frame, which draws the page on the chat background.
      const theme: ViewTheme = url.searchParams.get('theme') === 'light' ? 'light' : 'dark'
      const embedded = url.searchParams.get('embed') === '1'
      const whole = page ? htmlViewPage(file.name, bytes, theme, embedded) : bytes
      // A video player asks for the part it plays or seeks to; anything else gets the whole file.
      const range = page ? undefined : byteRange(request.headers.range, whole.byteLength)
      const body = range === undefined ? whole : whole.subarray(range.start, range.end + 1)
      response.writeHead(range === undefined ? 200 : 206, {
        'content-type': page ? 'text/html; charset=utf-8' : file.mime,
        'content-length': String(body.byteLength),
        ...(page ? {} : { 'accept-ranges': 'bytes' }),
        ...(range === undefined ? {} : { 'content-range': `bytes ${range.start}-${range.end}/${whole.byteLength}` }),
        'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        'cache-control': 'private, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        // Whatever a persona wrote, it never runs as a page on Manor's origin.
        'content-security-policy': page ? HTML_VIEW_CSP : FILE_CSP,
      })
      response.end(head ? undefined : body)
      return
    }
    if (head) return missing()
    if (indexPart.startsWith('t')) {
      const file = event?.type === 'user_message' ? event.files?.[Number(indexPart.slice(1))] : undefined
      if (file === undefined) return missing()
      const body = Buffer.from(file.content)
      response.writeHead(200, {
        // Always plain text, whatever the file claims to be: it is read, never run.
        'content-type': 'text/plain; charset=utf-8',
        'content-length': String(body.byteLength),
        'content-disposition': `${url.searchParams.get('download') === '1' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        'cache-control': 'private, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'content-security-policy': FILE_CSP,
      })
      response.end(body)
      return
    }
    if (indexPart.startsWith('d')) {
      const document = event?.type === 'user_message' ? event.documents?.[Number(indexPart.slice(1))] : undefined
      const bytes = document === undefined ? undefined : await options.loadDocument(chatId, document.id)
      if (document === undefined || bytes === undefined) return missing()
      const pdf = document.mime === PDF_MIME
      response.writeHead(200, {
        'content-type': document.mime,
        'content-length': String(bytes.byteLength),
        // A PDF opens in the viewer; a Word file has no viewer here and downloads.
        'content-disposition': `${pdf ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(document.name)}`,
        'cache-control': 'private, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      })
      response.end(bytes)
      return
    }
    const images = event?.type === 'user_message' || event?.type === 'bot_message' ? event.images : undefined
    const match = DATA_URL.exec(images?.[Number(indexPart)]?.dataUrl ?? '')
    if (match === null) return missing()
    const bytes = Buffer.from(match[2]!, 'base64')
    response.writeHead(200, {
      'content-type': match[1]!,
      'content-length': String(bytes.byteLength),
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      // An SVG opened on its own must not run as a page on Manor's origin.
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    })
    response.end(bytes)
  }
}

/** One satisfiable `bytes=start-end` or `bytes=start-` range; undefined for anything else, which gets the whole file. */
function byteRange(header: string | undefined, length: number): { start: number; end: number } | undefined {
  const match = /^bytes=(\d+)-(\d*)$/.exec(header ?? '')
  if (match === null) return undefined
  const start = Number(match[1])
  const end = match[2] === '' ? length - 1 : Math.min(Number(match[2]), length - 1)
  return start <= end ? { start, end } : undefined
}

/**
 * The type a screenshot's own bytes declare; only the three a result card shows. One
 * check for both ends: `goal_reached` refuses what serving would not show.
 */
export function rasterMime(bytes: Uint8Array): string | undefined {
  const at = (offset: number, ...expected: number[]) => expected.every((value, index) => bytes[offset + index] === value)
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp'
  return undefined
}

/** Pixel size from the file header of a PNG, JPEG or WebP data URL; undefined otherwise. */
export function imageSize(dataUrl: string): { width: number; height: number } | undefined {
  const match = DATA_URL.exec(dataUrl)
  if (match === null || match[1] === 'image/svg+xml') return undefined
  const base64 = match[2]!
  const head = Buffer.from(base64.slice(0, HEADER_CHARS - (HEADER_CHARS % 4)), 'base64')
  const size = headerSize(head)
  if (size !== undefined || base64.length <= HEADER_CHARS) return size
  return headerSize(Buffer.from(base64, 'base64'))
}

/** Pixel size from a PNG, JPEG or WebP file's own header. */
export const rasterSize = (bytes: Uint8Array) => headerSize(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))

function headerSize(bytes: Buffer): { width: number; height: number } | undefined {
  const valid = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : undefined)
  // PNG: signature, then IHDR with big-endian width and height.
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.toString('ascii', 12, 16) === 'IHDR') {
    return valid(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
  }
  // WebP: RIFF container with one of three bitstream headers.
  if (bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = bytes.toString('ascii', 12, 16)
    if (chunk === 'VP8X') return valid(1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3))
    if (chunk === 'VP8 ') return valid(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff)
    if (chunk === 'VP8L') {
      const bits = bytes.readUInt32LE(21)
      return valid((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
    }
    return undefined
  }
  // JPEG: walk the segments to the first start-of-frame marker.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 <= bytes.length) {
      if (bytes[offset] !== 0xff) return undefined
      const marker = bytes[offset + 1]!
      if (marker === 0xff) {
        offset += 1
        continue
      }
      const length = bytes.readUInt16BE(offset + 2)
      const startOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (startOfFrame) return valid(bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5))
      offset += 2 + length
    }
  }
  return undefined
}
