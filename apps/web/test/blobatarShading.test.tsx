import { renderToStaticMarkup } from 'react-dom/server'
import { crc32, inflateSync } from 'node:zlib'
import { SHEEN, _layout, blobatar, depthOf, edgePath, finishOf, tonesOf, type Edge, type Part, type Shading } from '@manor/blobatar'
import { _parts } from '@manor/blobatar/internal'
import { mad, sad } from '@manor/blobatar/expression'
import { Blobatar } from '@manor/blobatar/react'
import { BLOB_FACE_TRAITS, BLOB_SHAPES } from '@manor/client-runtime/blob-shapes'
import { describe, expect, it } from 'vitest'

const defined = (markup: string) => [...markup.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1])
const referenced = (markup: string) => [...markup.matchAll(/(?:url\(#|href="#)([^)"]+)/g)].map((match) => match[1])
const hexes = (markup: string) => new Set(markup.match(/#[0-9a-f]{6}\b/gi))

/** The optical sizes: a small face, a list face and a large one. */
const SIZES = [20, 36, 96]
const FINISHES: Shading[] = ['clay', 'fluffy', 'glass']
const eyesOf = (markup: string) => [...markup.slice(markup.lastIndexOf('<g fill=')).matchAll(/ d="([^"]+)"/g)].map((match) => match[1]!)
const parts = (markup: string): Part[] => [...(/<clipPath[^>]*>(.*?)<\/clipPath>/.exec(markup)?.[1] ?? '').matchAll(/<(?:path d="([^"]+)"|circle cx="([\d.-]+)" cy="([\d.-]+)" r="([\d.-]+)")/g)]
  .map((match) => match[1] ?? { cx: Number(match[2]), cy: Number(match[3]), r: Number(match[4]) })

describe('every finish', () => {
  it('keeps the flat default output fixed', () => {
    // FNV-1a over fifty default faces, retaken when white, grey, muted and dusk joined the tone bands
    // and moved some seeded tones, when the triangle was redrawn and its eyes sized, when its eyes
    // were seated high in it, when the round head became a true circle, when the eyes became pills,
    // when the name stopped moving the eyes up and down, and when every silhouette was sized to look
    // as big as the others. A change to the layout ranges or to a silhouette moves it; a change to a
    // finish must not.
    let hash = 2166136261
    for (let i = 0; i < 50; i++) for (const c of blobatar(`p${i}`, { size: 24 })) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619) >>> 0
    expect(hash.toString(16)).toBe('4c1e5ceb')
    expect(blobatar('Wren', { shading: undefined, idPrefix: 'x' })).toBe(blobatar('Wren'))
  })

  it('gives every render its own ids, and every reference a target', () => {
    const one = blobatar('Wren', { shading: 'clay' })
    const two = blobatar('Wren', { shading: 'clay' })
    expect(defined(one).length).toBeGreaterThan(0)
    expect(new Set(defined(one)).size).toBe(defined(one).length)
    expect(defined(one).filter((id) => defined(two).includes(id))).toEqual([])
    expect(referenced(one).every((id) => defined(one).includes(id))).toBe(true)
    expect(defined(blobatar('Wren', { shading: 'clay', idPrefix: 'r7' })).every((id) => id?.startsWith('sr7-'))).toBe(true)
  })

  it('keeps ids apart for two faces on one page, and stable across a pose change', () => {
    const page = renderToStaticMarkup(
      <>
        <Blobatar name="Wren" shading="clay" animate="always" />
        <Blobatar name="Wren" shading="clay" animate="always" />
      </>,
    )
    // Inline faces share one document; a still face is an <img>, a document of its own.
    const ids = defined(page)
    expect(ids.length).toBeGreaterThan(0)
    expect(new Set(ids).size).toBe(ids.length)

    // Still faces are <img>s with documents of their own, so identical ones share a URL.
    const still = renderToStaticMarkup(<><Blobatar name="Wren" shading="clay" /><Blobatar name="Wren" shading="clay" /></>)
    const [first, second] = [...still.matchAll(/src="([^"]+)"/g)].map((match) => match[1])
    expect(first).toBe(second)

    // The morph needs `inner` untouched by the expression, shading included.
    const rest = _parts('Wren', { shading: 'clay', idPrefix: 'a', animate: 'always' })
    const hot = _parts('Wren', { shading: 'clay', idPrefix: 'a', animate: 'always', expression: mad })
    expect(hot.inner).toBe(rest.inner)
  })

  it.each(FINISHES)('gives every reference in %s a target, and draws no filter and nothing on the ground', (shading) => {
    for (const size of SIZES) {
      const face = blobatar('Wren', { shading, size, idPrefix: `f${size}` })
      expect(referenced(face).length).toBeGreaterThan(0)
      expect(referenced(face).filter((id) => !defined(face).includes(id))).toEqual([])
      expect(face).not.toMatch(/<filter|<ellipse/)
    }
  })

  it('keeps its defs ahead of a still pose', () => {
    const posed = blobatar('Wren', { shading: 'clay', expression: sad })
    expect(posed).toContain('<defs>')
    expect(posed.indexOf('<defs>')).toBeLessThan(posed.indexOf('<g transform='))
  })

  it.each(FINISHES)('relights %s from the head, so a tint on the head carries the finish with it', (shading) => {
    // A still face is painted from the palette it wears, the tinted one under a tinting pose.
    const flat = blobatar('Wren', { expression: mad })
    const calm = tonesOf(shading, _layout('Wren').palette.head!)
    const tinted = tonesOf(shading, _layout('Wren', { expression: mad }).palette.head!)
    const allowed = new Set([...hexes(flat), ...Object.values(tinted)])
    expect([...hexes(blobatar('Wren', { expression: mad, shading }))].filter((hex) => !allowed.has(hex))).toEqual([])

    // An animated face keeps the colours out of its markup and takes them from the pose.
    const rest = _parts('Wren', { shading, idPrefix: 'a', animate: 'always' })
    const hot = _parts('Wren', { shading, idPrefix: 'a', animate: 'always', expression: mad })
    expect(hot.inner).toBe(rest.inner)
    expect([...hexes(rest.inner)].filter((hex) => !hexes(_parts('Wren', { animate: 'always' }).inner).has(hex) && hex !== '#ffffff')).toEqual([])
    const named = [...rest.inner.matchAll(/var\((--mo-tone-[a-z]+)\)/g)].map((match) => match[1]!)
    expect(named.length).toBeGreaterThan(0)
    for (const name of named) {
      const tone = Object.keys(tinted).find((each) => name === `--mo-tone-${each.toLowerCase()}`)!
      expect([rest.vars?.[name], hot.vars?.[name]], name).toEqual([calm[tone], tinted[tone]])
      expect(calm[tone], name).not.toBe(tinted[tone])
    }
    expect(Object.keys(_parts('Wren', { animate: 'always' }).vars ?? {}).filter((name) => name.startsWith('--mo-tone'))).toEqual([])
  })

  it.each(FINISHES)('draws %s in fewer layers the smaller the face is', (shading) => {
    const head = _layout('Wren').palette.head!
    const [small, list, large] = SIZES.map((size) => {
      const { under, over, socket } = finishOf(shading, tonesOf(shading, head), depthOf(head), size)
      return { over: under.length + over.length, socket: socket.length }
    })
    expect(small!.over).toBeLessThan(list!.over)
    expect(list!.over).toBeLessThan(large!.over)
    expect([small!.socket, list!.socket]).toEqual([0, large!.socket])
  })

  it('grows the eyes of a small face and leaves a larger one its own', () => {
    const width = (d: string) => {
      const xs = [...d.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((pair) => Number(pair[1]))
      return Math.max(...xs) - Math.min(...xs)
    }
    // On the deep swatch, whose dark eyes wear a sheen.
    const deep = { tone: 0.7 }
    const [flat] = eyesOf(blobatar('Wren', deep))
    for (const shading of FINISHES) {
      const small = eyesOf(blobatar('Wren', { ...deep, shading, size: 20 }))
      expect(small).toHaveLength(2)
      expect(width(small[0]!)).toBeGreaterThan(width(flat!) * 1.05)
      // Past the small size each eye is its own again, over the hollow it sits in.
      expect(eyesOf(blobatar('Wren', { ...deep, shading, size: 64 }))).toContain(flat)
    }
  })

  it('gives dark ink a sheen and light ink none', () => {
    const sheen = `stop-opacity="${SHEEN.opacity}"`
    const layers = (tone: number, shading: Shading) => eyesOf(blobatar('Wren', { shading, size: 64, tone })).length
    expect(blobatar('Wren', { shading: 'clay', size: 64, tone: 0.7 })).toContain(sheen)
    expect(depthOf(_layout('Wren', { tone: 0.97 }).palette.head!).dark).toBe(true)
    for (const shading of ['clay', 'fluffy'] as const) expect(layers(0.7, shading) - layers(0.97, shading)).toBe(2)
    expect(layers(0.7, 'glass')).toBe(layers(0.97, 'glass'))
  })
})

describe('the texture', () => {
  it('is a readable picture in the colours of the head', () => {
    const seen = new Set<string>()
    for (const shading of ['clay', 'fluffy'] as const) {
      for (const tone of [0.2, 0.9]) {
        const href = /<image href="data:image\/png;base64,([^"]+)"/.exec(blobatar('Wren', { shading, size: 96, tone }))![1]!
        seen.add(href)
        const file = Buffer.from(href, 'base64')
        const chunks: Record<string, Buffer> = {}
        for (let at = 8; at < file.length;) {
          const length = file.readUInt32BE(at)
          const type = file.toString('latin1', at + 4, at + 8)
          const data = file.subarray(at + 8, at + 8 + length)
          expect(file.readUInt32BE(at + 8 + length), `${type} checksum`).toBe(crc32(file.subarray(at + 4, at + 8 + length)))
          chunks[type] = Buffer.concat([chunks[type] ?? Buffer.alloc(0), data])
          at += length + 12
        }
        expect(Object.keys(chunks)).toEqual(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'])
        const [width, height, depth] = [chunks.IHDR!.readUInt32BE(0), chunks.IHDR!.readUInt32BE(4), chunks.IHDR![8]!]
        // iOS draws a palette of fewer bits too dark, because it applies the alphas twice.
        expect(depth).toBe(8)
        expect(inflateSync(chunks.IDAT!)).toHaveLength(height * (1 + (width * depth) / 8))
      }
    }
    expect(seen.size).toBe(4)
  })
})

describe('what a finish draws along the outline', () => {
  const EDGES: Edge[] = ['line', 'fringe', 'tips', 'fringeMid', 'tipsMid', 'tufts', 'glint', 'glintSmall', 'echo']

  it.each(BLOB_SHAPES.map(({ id }) => id))('stays inside the slot on the %s', (shape) => {
    const head = parts(blobatar('Wren', { shading: 'clay', shape, traits: BLOB_FACE_TRAITS }))
    expect(head.length).toBeGreaterThan(0)
    for (const edge of EDGES) {
      const numbers = [...edgePath(edge, head).matchAll(/-?[\d.]+/g)].map(Number)
      expect(numbers.length, edge).toBeGreaterThan(0)
      expect(Math.min(...numbers), edge).toBeGreaterThanOrEqual(0)
      expect(Math.max(...numbers), edge).toBeLessThanOrEqual(100)
    }
  })

  it('runs through where two parts meet without a corner', () => {
    const droplet = parts(blobatar('Wren', { shading: 'clay', shape: 'droplet', traits: BLOB_FACE_TRAITS }))
    expect(droplet.length).toBeGreaterThan(1)
    for (const edge of ['line', 'glint'] as const) expect(edgePath(edge, droplet).match(/M/g), edge).toHaveLength(1)
  })

  // The sun's rays are placed by the name, and on these some stand out by only a short tip.
  const SHORT_TIPS = ['p20', 'p27', 'p47']

  it.each(BLOB_SHAPES.map(({ id }) => id))('draws the %s in every finish at every size', (shape) => {
    for (const name of ['Wren', ...SHORT_TIPS]) for (const shading of [undefined, ...FINISHES]) for (const size of SIZES) {
      const face = blobatar(name, { shape, shading, size, traits: BLOB_FACE_TRAITS })
      const paths = [...face.matchAll(/ d="([^"]*)"/g)].map((match) => match[1]!)
      expect(paths.length).toBeGreaterThan(0)
      // Glass on a head may hold no streak, so a path can be empty, but never broken.
      for (const d of paths) expect(d, `${name} ${shading} ${size}`).toMatch(/^(M-?[\d.]+[ ,]-?[\d.]+[-MLHVQCZ\d., ]*)?$/)
    }
  })

  it('draws a short tip of the sun whole, not as a loop of its last few points', () => {
    // On Marlow the loop had one point more, so it drew a wrong line rather than throwing.
    for (const name of ['Marlow', ...SHORT_TIPS]) {
      const line = edgePath('line', parts(blobatar(name, { shading: 'clay', shape: 'sun', traits: BLOB_FACE_TRAITS })))
      expect(line, name).not.toBe('')
      expect(line, name).not.toContain('Z')
    }
  })

  it('leaves out the stretch of a part that lies inside another', () => {
    const [left, right] = [{ cx: 40, cy: 50, r: 20 }, { cx: 60, cy: 50, r: 20 }]
    const points = [...edgePath('line', [left, right]).matchAll(/([\d.]+) ([\d.]+)/g)].map((match) => [Number(match[1]), Number(match[2])] as const)
    const within = ({ cx, cy, r }: typeof left) => points.filter(([x, y]) => Math.hypot(x - cx, y - cy) < r - 0.5)
    expect(points.length).toBeGreaterThan(50)
    expect([within(left), within(right)]).toEqual([[], []])
  })
})
