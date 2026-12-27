import { CANVAS_LIMITS } from './model'

/**
 * What a frame may hold. Design content is written by a bot and drawn inside the app's
 * own page, so nothing here may run, load from the network, take the pointer or read the
 * app's theme. The importer applies these rules when HTML comes in and the renderer applies
 * them again on every write, so a stored frame is never trusted on its own. Both passes
 * give the same result: sanitizing a sanitized value changes nothing.
 */

const HTML_TAGS = new Set([
  'a', 'article', 'aside', 'b', 'blockquote', 'br', 'button', 'code', 'div', 'em', 'figcaption',
  'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'i', 'img', 'label', 'li',
  'main', 'nav', 'ol', 'p', 'pre', 's', 'section', 'small', 'span', 'strong', 'sub', 'sup', 'table',
  'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
])

const SVG_TAGS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'])

/** The namespace a tag is drawn in, or null when a frame may not hold it. */
export function layerTagKind(tag: string) {
  if (HTML_TAGS.has(tag)) return 'html' as const
  if (SVG_TAGS.has(tag)) return 'svg' as const
  return null
}

const RASTER_DATA_URL = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/
// The string alternatives come along so a `url(` written inside a quoted string is passed over.
const PICTURE_OR_STRING = /(?<![A-Za-z0-9_-])url\(\s*(["']?)(data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2})\1\s*\)|"[^"]*"|'[^']*'/gi

/** Runs `change` over the data of each inline picture in a CSS value. */
function replacePictures(value: string, change: (picture: string) => string) {
  return value.replace(PICTURE_OR_STRING, (match, _quote, picture: string | undefined) => (picture === undefined ? match : change(picture)))
}

/** The length of a CSS value without its inline pictures, which `CANVAS_LIMITS.styleChars` does not count. */
export const styleLength = (value: string) => replacePictures(value, () => ' ').length

const CSS_FUNCTIONS = new Set([
  'rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix', 'light-dark',
  'calc', 'min', 'max', 'clamp', 'var',
  'linear-gradient', 'radial-gradient', 'conic-gradient',
  'repeating-linear-gradient', 'repeating-radial-gradient', 'repeating-conic-gradient',
  'translate', 'translatex', 'translatey', 'translatez', 'translate3d',
  'rotate', 'rotatex', 'rotatey', 'rotatez', 'rotate3d',
  'scale', 'scalex', 'scaley', 'scalez', 'scale3d', 'skew', 'skewx', 'skewy', 'matrix', 'matrix3d', 'perspective',
  'blur', 'brightness', 'contrast', 'drop-shadow', 'grayscale', 'hue-rotate', 'invert', 'opacity', 'saturate', 'sepia',
  'repeat', 'minmax', 'fit-content', 'inset', 'circle', 'ellipse', 'polygon',
])

/** Properties that would take input from the editor, move with time, or reach outside the frame. */
const BLOCKED_PROPERTIES = new Set([
  'pointer-events', 'cursor', 'user-select', 'user-drag', 'user-modify', 'app-region', 'touch-action', 'resize',
  'behavior', 'binding', 'position-anchor',
])
// `container` is here because the frame is the one container its rewritten viewport units measure.
const BLOCKED_PREFIXES = ['animation', 'transition', 'view-transition', 'view-timeline', 'scroll-timeline', 'timeline-scope', 'anchor-', 'position-try', 'container']

const PROPERTY_NAME = /^(?:--[A-Za-z0-9_-]+|-?[a-z][a-z0-9-]*)$/
const VIEWPORT_UNITS = new Map([['vh', 'cqh'], ['vw', 'cqw'], ['vmin', 'cqmin'], ['vmax', 'cqmax'], ['vi', 'cqi'], ['vb', 'cqb']])

/** Runs `change` over the parts of a CSS value that are not inside a quoted string. */
function outsideStrings(value: string, change: (part: string) => string) {
  return value.replace(/("[^"]*"|'[^']*')|[^"']+/g, (part, quoted: string | undefined) => (quoted === undefined ? change(part) : part))
}

/** Splits on `;` outside quotes and brackets; null when a quote or bracket never closes. */
export function splitDeclarations(style: string) {
  const parts: string[] = []
  let quote = ''
  let depth = 0
  let start = 0
  for (let index = 0; index < style.length; index += 1) {
    const char = style[index]
    if (quote !== '') {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    else if (char === ';' && depth === 0) {
      parts.push(style.slice(start, index))
      start = index + 1
    }
    if (depth < 0) return null
  }
  if (quote !== '' || depth !== 0) return null
  parts.push(style.slice(start))
  return parts
}

/** Why a CSS value may not be kept, or null when it may. */
function cssValueProblem(value: string) {
  // An escape can spell `url(` without those letters, and a comment can hide one.
  if (value.includes('\\') || value.includes('/*')) return 'has an escape or a comment'
  if (/[\u0000-\u001f\u007f{}@]/.test(value)) return 'has a character a declaration cannot hold'
  const withoutImages = replacePictures(value, () => ' ')
  if (withoutImages.length > CANVAS_LIMITS.styleChars) return 'is too long'
  const bare = withoutImages.replace(/"[^"]*"|'[^']*'/g, ' ')
  // The name checks below read plain letters, so a name spelled with others is not judged.
  if (/[^\x20-\x7e]/.test(bare)) return 'has a character outside quotes that is not plain text'
  for (const bracket of bare.matchAll(/\(/g)) {
    const before = bare.slice(Math.max(0, bracket.index - 40), bracket.index)
    // A name needs a letter: the minus in `calc(1px - (2px + 3px))` opens a plain group.
    const name = /[A-Za-z_-]*[A-Za-z][A-Za-z0-9_-]*(?=\s*$)/.exec(before)?.[0].toLowerCase()
    if (name === undefined) continue
    if (name === 'url') return 'loads something that is not an inline picture'
    if (!CSS_FUNCTIONS.has(name)) return `uses ${name}()`
  }
  return null
}

/**
 * A design's own custom properties get a prefix so `var(--accent)` can never read the
 * app's theme, and viewport units become units of the frame.
 */
function scopeValue(value: string) {
  return outsideStrings(value, (part) =>
    part
      .replace(/(?<![A-Za-z0-9_-])--(?!mc-)([A-Za-z0-9_-]+)/g, '--mc-$1')
      .replace(/(\d)(?:[dsl]?)(vmin|vmax|vh|vw|vi|vb)\b/gi, (_, digit: string, unit: string) => `${digit}${VIEWPORT_UNITS.get(unit.toLowerCase()) ?? unit}`),
  )
}

/**
 * The declarations of one `style` attribute that a frame may keep. `dropped` names each
 * property that was left out and why, never its value.
 */
export function sanitizeStyle(style: string) {
  const dropped: string[] = []
  const kept: string[] = []
  const declarations = splitDeclarations(style)
  if (declarations === null) return { style: '', dropped: ['style: a quote or bracket never closes'] }
  for (const declaration of declarations) {
    if (declaration.trim() === '') continue
    const colon = declaration.indexOf(':')
    const rawName = colon === -1 ? declaration.trim() : declaration.slice(0, colon).trim()
    const name = rawName.startsWith('--') ? rawName : rawName.toLowerCase()
    // A long gradient or shadow is often written over several lines.
    const value = colon === -1 ? '' : declaration.slice(colon + 1).replace(/[\t\n\r\f]+/g, ' ').trim()
    if (!PROPERTY_NAME.test(name) || value === '') {
      dropped.push('style: a declaration that is not "property: value"')
      continue
    }
    // A vendor prefix is the same property under another name.
    const plain = name.replace(/^-(?:webkit|moz|ms|o)-/, '')
    if (BLOCKED_PROPERTIES.has(plain) || BLOCKED_PREFIXES.some((prefix) => plain.startsWith(prefix))) {
      dropped.push(`style ${name}: not available in a frame`)
      continue
    }
    // A picture is stored quoted, so the rewrites below leave its data alone. The value is
    // judged in the form that is stored, which keeps a second pass from deciding otherwise.
    const stored = scopeValue(replacePictures(value, (picture) => `url("${picture}")`))
    const problem = cssValueProblem(stored)
    if (problem !== null) {
      dropped.push(`style ${name}: the value ${problem}`)
      continue
    }
    kept.push(`${scopeValue(name)}: ${stored}`)
  }
  return { style: kept.join('; '), dropped }
}

const NUMBER = /^[-+]?(?:\d{1,12}(?:\.\d{0,12})?|\.\d{1,12})(?:e[-+]?\d{1,3})?$/i
const LENGTH = /^[-+]?(?:\d{1,12}(?:\.\d{0,12})?|\.\d{1,12})(?:px|em|rem|%)?$/
const NUMBER_LIST = /^[-+\d.eE\s,]{0,20000}$/
const KEYWORD = /^[a-z-]{1,24}$/
const WHOLE_NUMBER = /^\d{1,4}$/
const PATH_DATA = /^[-+\d.eE\s,MmZzLlHhVvCcSsQqTtAa]{0,100000}$/
const SVG_TRANSFORM = /^\s*(?:(?:translate|scale|rotate|skewX|skewY|matrix)\s*\([-+\d.eE\s,]*\)[\s,]*)*$/

/**
 * A fill or stroke: a colour word, a hex colour or a colour function, never a reference.
 * An attribute is kept or dropped whole, so a custom property, which only a rename makes
 * safe, is not available here. It is in the element's `style`.
 */
const paint = (value: string) => value.length <= 200 && /^[#%\w\s.,()/+-]+$/.test(value) && !value.includes('--') && cssValueProblem(value) === null

type Check = (value: string) => boolean
const matches = (pattern: RegExp): Check => (value) => pattern.test(value)

// Maps, because the name looked up comes from the design: an object would also answer
// for `constructor` and `__proto__`.
const SVG_ATTRIBUTES = new Map<string, Check>([
  ['viewBox', matches(NUMBER_LIST)],
  ['d', matches(PATH_DATA)],
  ['points', matches(NUMBER_LIST)],
  ['transform', (value) => value.length <= 500 && SVG_TRANSFORM.test(value)],
  ['fill', paint],
  ['stroke', paint],
  ['stroke-dasharray', matches(NUMBER_LIST)],
  ...['stroke-linecap', 'stroke-linejoin', 'fill-rule', 'clip-rule'].map((name): [string, Check] => [name, matches(KEYWORD)]),
  ...['opacity', 'fill-opacity', 'stroke-opacity', 'stroke-miterlimit'].map((name): [string, Check] => [name, matches(NUMBER)]),
  ...['stroke-dashoffset', 'stroke-width', 'x', 'y', 'width', 'height', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2']
    .map((name): [string, Check] => [name, matches(LENGTH)]),
])

const label: Check = (value) => value.length <= 500
const span = new Map([['colspan', matches(WHOLE_NUMBER)], ['rowspan', matches(WHOLE_NUMBER)]])
const HTML_ATTRIBUTES = new Map<string, Map<string, Check>>([
  ['img', new Map<string, Check>([
    ['src', (value) => value.length <= CANVAS_LIMITS.sourceBytes && RASTER_DATA_URL.test(value)],
    ['alt', label],
    ['width', matches(WHOLE_NUMBER)],
    ['height', matches(WHOLE_NUMBER)],
  ])],
  ['td', span],
  ['th', span],
])

/** Declared by the SVG parser or by habit; they carry nothing a frame draws. */
const SILENT_ATTRIBUTES = new Set(['xmlns', 'xmlns:xlink', 'version', 'role', 'aria-hidden', 'aria-label'])

/**
 * The attributes of one layer that a frame may keep, with `style` reduced to its allowed
 * declarations. A tag outside the allowlist keeps nothing.
 */
export function sanitizeAttributes(tag: string, attrs: Readonly<Record<string, string>>) {
  const kind = layerTagKind(tag)
  const kept: Record<string, string> = {}
  const dropped: string[] = []
  if (kind === null) return { attrs: kept, dropped: [`<${tag}>: not available in a frame`] }
  for (const [rawName, value] of Object.entries(attrs)) {
    const name = kind === 'html' ? rawName.toLowerCase() : rawName
    if (name === 'style') {
      const result = sanitizeStyle(value)
      if (result.style !== '') kept.style = result.style
      // One at a time: a style can hold more declarations than a call takes arguments.
      for (const reason of result.dropped) dropped.push(`<${tag}> ${reason}`)
    } else if (name === 'data-name') {
      if (label(value)) kept[name] = value
    } else if (SILENT_ATTRIBUTES.has(name)) {
      continue
    } else {
      const allowed = kind === 'svg' ? SVG_ATTRIBUTES.get(name) : HTML_ATTRIBUTES.get(tag)?.get(name)
      if (allowed?.(value)) kept[name] = value
      else dropped.push(`<${tag}> ${name}: ${allowed === undefined ? 'not available in a frame' : 'the value is not allowed'}`)
    }
  }
  return { attrs: kept, dropped }
}
