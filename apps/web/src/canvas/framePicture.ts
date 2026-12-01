import { parseLayerTree } from '@manor/canvas'
import { CANVAS_PICTURE_MAX_CHARS, type CanvasFrame, type ClientMessage, type ServerMessage } from '@manor/contracts'
import { createFrameRenderer, frameCss } from './frameRenderer'

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml'
/** The longest side of a picture an agent gets; larger frames are drawn smaller, never larger. */
const PICTURE_MAX_SIDE = 1568
/** The most of a failure reason the answer carries, below the wire's own cap. */
const REASON_MAX = 300

type PictureFrame = Pick<CanvasFrame, 'width' | 'height' | 'style' | 'tree'>

/**
 * The SVG a frame's picture is drawn from: the layers drawn exactly as the panel draws them,
 * so the allowlists run, then copied into a `foreignObject` of the frame's size. Throws when
 * the tree does not pass `parseLayerTree`.
 */
export function framePictureMarkup({ width, height, style, tree }: PictureFrame) {
  const checked = parseLayerTree(tree)
  const shadow = document.createElement('div').attachShadow({ mode: 'open' })
  const frameRoot = createFrameRenderer(shadow).render({ style, tree: checked })

  const svg = document.createElementNS(SVG_NAMESPACE, 'svg')
  const object = document.createElementNS(SVG_NAMESPACE, 'foreignObject')
  for (const element of [svg, object]) {
    element.setAttribute('width', String(width))
    element.setAttribute('height', String(height))
  }
  // Stands in for the panel's shadow host, sized like the frame.
  const host = document.createElementNS(XHTML_NAMESPACE, 'div')
  host.setAttribute('style', `width: ${width}px; height: ${height}px;`)
  const sheet = document.createElementNS(XHTML_NAMESPACE, 'style')
  sheet.textContent = frameCss('foreignObject > div')
  host.append(sheet, frameRoot)
  object.append(host)
  svg.append(object)
  return new XMLSerializer().serializeToString(svg)
}

function loadImage(source: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('the frame did not load as an image'))
    image.src = source
  })
}

/** A frame drawn onto a canvas `scale` times its size, over `backdrop` when one is given. */
async function drawFrame(frame: PictureFrame, scale: number, backdrop: string) {
  const markup = framePictureMarkup(frame)
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(frame.width * scale))
  canvas.height = Math.max(1, Math.round(frame.height * scale))
  const context = canvas.getContext('2d')
  if (context === null) throw new Error('the canvas could not be drawn on')
  if (backdrop !== '') {
    context.fillStyle = backdrop
    context.fillRect(0, 0, canvas.width, canvas.height)
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

/**
 * A frame as a PNG data URL for `view_frame`, on the backdrop the panel shows behind a
 * frame. An SVG loaded as an image runs no script and loads nothing. It comes from a data
 * URL, because a blob URL taints the canvas in Chromium.
 */
export async function framePicture(frame: PictureFrame) {
  const scale = Math.min(1, PICTURE_MAX_SIDE / Math.max(frame.width, frame.height))
  const backdrop = getComputedStyle(document.documentElement).getPropertyValue('--color-surface-2').trim()
  const canvas = await drawFrame(frame, scale, backdrop)
  let picture: string
  try {
    picture = canvas.toDataURL('image/png')
  } catch {
    throw new Error('the canvas could not be read')
  }
  // Said here, because the server drops a message over its cap without an answer.
  if (picture.length > CANVAS_PICTURE_MAX_CHARS) throw new Error('the picture is too large to send')
  return { picture, scale }
}

/** Saves a frame as a PNG at 1, 2 or 3 times its size, through the browser's download, named after the frame. */
export async function exportFramePng(frame: PictureFrame & { title: string }, scale: number) {
  const canvas = await drawFrame(frame, scale, '')
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (blob === null) throw new Error('the frame could not be drawn')
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${frame.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Frame'}${scale === 1 ? '' : `@${scale}x`}.png`
  link.click()
  // The download has taken the picture by the next task.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

/** The answer to the server's `canvas_picture_request`; a failure carries its reason. */
export async function canvasPictureAnswer(
  request: Extract<ServerMessage, { type: 'canvas_picture_request' }>,
  draw: (frame: PictureFrame) => Promise<{ picture: string; scale: number }> = framePicture,
): Promise<ClientMessage> {
  try {
    const { picture, scale } = await draw(request.frame)
    return { type: 'canvas_picture', requestId: request.requestId, ok: true, picture, scale }
  } catch (error) {
    const reason = error instanceof Error && error.message !== '' ? error.message : 'the frame could not be drawn'
    return { type: 'canvas_picture', requestId: request.requestId, ok: false, error: reason.slice(0, REASON_MAX) }
  }
}
