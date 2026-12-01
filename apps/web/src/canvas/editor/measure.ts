import type { ParentLayout } from './editorModel'
import { readLetterSpacing, readRotate } from './inspectorModel'

export type Box = { left: number; top: number; width: number; height: number }

/** A drawn node's box on screen; a text node is measured through a range. */
export function screenBox(node: Node | undefined): Box | null {
  if (node instanceof Element) return node.getBoundingClientRect()
  if (node instanceof Text) {
    const range = document.createRange()
    range.selectNodeContents(node)
    return range.getBoundingClientRect()
  }
  return null
}

/** A box on screen in the viewport's own coordinates. */
export const inViewport = (box: Box, viewport: Box): Box => ({ left: box.left - viewport.left, top: box.top - viewport.top, width: box.width, height: box.height })

const px = (value: string) => Number.parseFloat(value) || 0

/** What the inspector shows for one element, read from the style the browser computed. */
export type LayerMetrics = {
  /** Its border box in frame pixels, before any rotation. */
  width: number
  height: number
  absolute: boolean
  left: number
  top: number
  flex: boolean
  direction: 'row' | 'column'
  /** A reversed flex direction, which puts `flex-start` at the far end. */
  reverse: boolean
  justify: string
  align: string
  gap: number
  /** Lays its layers out in more than one line when they do not fit. */
  wrap: boolean
  /** Left and top padding, which the two field padding shows for both sides of its axis. */
  paddingX: number
  paddingY: number
  paddingRight: number
  paddingBottom: number
  radius: number
  background: string
  backgroundImage: boolean
  borderWidth: number
  borderColor: string
  opacity: number
  /** The computed `rotate` in degrees, 0 when there is none. */
  rotate: number
  /** Clips what overflows its box. */
  clip: boolean
  /** The computed `font-family` stack, as the browser serialises it. */
  fontFamily: string
  fontSize: number
  fontWeight: number
  lineHeight: number | null
  /** The computed `letter-spacing` in pixels, 0 for `normal`. */
  letterSpacing: number
  color: string
  textAlign: string
  /** The computed `text-transform`, `text-decoration-line` and `white-space`. */
  textTransform: string
  decoration: string
  whiteSpace: string
  parent: ParentLayout
  /** Lays out as a block, so it fills a parent that is not flex. */
  block: boolean
  /** What `width` and `height` in CSS add to the content box, for a size given as the border box. */
  extraX: number
  extraY: number
}

const NO_PARENT: ParentLayout = { flex: false, direction: 'column', alignItems: 'normal' }

export function parentLayout(element: Element | null): ParentLayout {
  if (element === null) return NO_PARENT
  const style = getComputedStyle(element)
  const flex = style.display === 'flex' || style.display === 'inline-flex'
  return { flex, direction: style.flexDirection.startsWith('row') ? 'row' : 'column', alignItems: style.alignItems }
}

export function isAbsolute(element: Element) {
  const position = getComputedStyle(element).position
  return position === 'absolute' || position === 'fixed'
}

/** `scale` is how many screen pixels one frame pixel takes. */
export function readMetrics(element: Element, scale: number): LayerMetrics {
  const style = getComputedStyle(element)
  const box = element.getBoundingClientRect()
  const contentBox = style.boxSizing !== 'border-box'
  const lineHeight = style.lineHeight === 'normal' ? null : px(style.lineHeight)
  const rotate = readRotate(style.rotate)
  // A turned layer's box on screen is the turned outline; its own size is what W and H set.
  const turned = rotate !== 0 && element instanceof HTMLElement
  return {
    width: turned ? element.offsetWidth : box.width / scale,
    height: turned ? element.offsetHeight : box.height / scale,
    absolute: style.position === 'absolute' || style.position === 'fixed',
    left: px(style.left),
    top: px(style.top),
    flex: style.display === 'flex' || style.display === 'inline-flex',
    direction: style.flexDirection.startsWith('row') ? 'row' : 'column',
    reverse: style.flexDirection.endsWith('-reverse'),
    justify: style.justifyContent,
    align: style.alignItems,
    gap: px(style.rowGap === 'normal' ? style.columnGap : style.rowGap),
    wrap: style.flexWrap.startsWith('wrap'),
    paddingX: px(style.paddingLeft),
    paddingY: px(style.paddingTop),
    paddingRight: px(style.paddingRight),
    paddingBottom: px(style.paddingBottom),
    radius: px(style.borderTopLeftRadius),
    background: style.backgroundColor,
    backgroundImage: style.backgroundImage !== 'none',
    borderWidth: style.borderTopStyle === 'none' ? 0 : px(style.borderTopWidth),
    borderColor: style.borderTopColor,
    opacity: Number.parseFloat(style.opacity),
    rotate,
    clip: style.overflowX === 'hidden' || style.overflowX === 'clip',
    fontFamily: style.fontFamily,
    fontSize: px(style.fontSize),
    fontWeight: Number.parseFloat(style.fontWeight) || 400,
    lineHeight,
    letterSpacing: readLetterSpacing(style.letterSpacing),
    color: style.color,
    textAlign: style.textAlign,
    textTransform: style.textTransform,
    decoration: style.textDecorationLine,
    whiteSpace: style.whiteSpace,
    parent: parentLayout(element.parentElement),
    block: !style.display.startsWith('inline'),
    extraX: contentBox ? px(style.paddingLeft) + px(style.paddingRight) + px(style.borderLeftWidth) + px(style.borderRightWidth) : 0,
    extraY: contentBox ? px(style.paddingTop) + px(style.paddingBottom) + px(style.borderTopWidth) + px(style.borderBottomWidth) : 0,
  }
}
