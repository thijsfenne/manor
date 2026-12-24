// Bakes the two surface textures into src/textures.ts: the coat of the fluffy finish and the
// worked surface of the clay one, both also at half the side for faces on a list. Each is a square picture over a whole face whose pixels hold
// one of sixteen heights, from the deepest shade to the brightest light. The palette is left
// blank here, and the renderer writes it in the head's own colours (see src/tint.ts).
// Seeded and drawn in plain arithmetic, so every run on every machine writes the same file.
// usage: node scripts/bake-textures.mjs
import { writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'

const out = new URL('../src/textures.ts', import.meta.url)

let seed = 0
const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
const clamp = (v, low, high) => Math.max(low, Math.min(high, v))

/** Smooth noise from -1 to 1 over a lattice of `cells` across the face, read in viewBox units. */
const noise = (cells) => {
  const n = cells + 2
  const grid = Array.from({ length: n ** 2 }, () => rnd() * 2 - 1)
  const ease = (t) => t * t * (3 - 2 * t)
  return (x, y) => {
    const u = clamp(x / 100, 0, 0.9999) * cells
    const v = clamp(y / 100, 0, 0.9999) * cells
    const [i, j] = [Math.floor(u), Math.floor(v)]
    const [a, b] = [ease(u - i), ease(v - j)]
    const row = (at) => grid[at * n + i] * (1 - a) + grid[at * n + i + 1] * a
    return row(j) * (1 - b) + row(j + 1) * b
  }
}

/** Averages a picture drawn `by` times too large down to `px`. */
const shrink = (big, px, by) => {
  const small = new Float32Array(px * px)
  for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) {
    let sum = 0
    for (let j = 0; j < by; j++) for (let i = 0; i < by; i++) sum += big[(y * by + j) * px * by + x * by + i]
    small[y * px + x] = sum / by / by
  }
  return small
}

const chunk = (type, body) => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.length)
  const typed = Buffer.concat([Buffer.from(type), body])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(typed))
  return Buffer.concat([length, typed, crc])
}

/**
 * The picture around its palette, as base64: the 33 bytes before the palette and what follows
 * it. The palette and its alphas take 88 bytes and the next two are the zeros a data length
 * under 64 KB starts with, so all three pieces end on a whole group of base64.
 *
 * Sixteen colours would fit in half a byte, but iOS applies the transparency of such a
 * palette twice, which draws the texture too dark. A whole byte is right everywhere and
 * packs to nearly the same size.
 */
const pieces = (heights, px) => {
  const stride = px + 1
  const rows = Buffer.alloc(px * stride)
  const step = (i) => clamp(Math.round((heights[i] + 1) * 7.5), 0, 15)
  for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) rows[y * stride + 1 + x] = step(y * px + x)
  const header = Buffer.alloc(13)
  header.writeUInt32BE(px, 0)
  header.writeUInt32BE(px, 4)
  header[8] = 8 // bits per pixel
  header[9] = 3 // indexed colour
  const before = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header)])
  const after = Buffer.concat([chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
  if (before.length !== 33 || after[0] !== 0 || after[1] !== 0) throw new Error('the picture no longer splits on whole groups of base64')
  return { before: before.toString('base64'), after: after.subarray(2).toString('base64') }
}

/** Long soft strands that fall away from the crown in locks, each over the ones beneath. */
function coat() {
  seed = 48271
  const COAT = { px: 288, strands: 8500, length: [3.4, 6.2], width: [0.42, 0.72], stray: 1.1, lock: 1.3, curl: 2, crown: [50, 14] }
  const by = 3
  const side = COAT.px * by
  const unit = side / 100
  const heights = new Float32Array(side * side).fill(-0.5)
  const [sway, swirl, tone, fleck] = [noise(6), noise(13), noise(9), noise(22)]
  const dab = (x, y, radius, value, cover) => {
    const reach = Math.ceil(radius + 1)
    for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) {
      const [cx, cy] = [Math.floor(x) + i, Math.floor(y) + j]
      if (cx < 0 || cy < 0 || cx >= side || cy >= side) continue
      const weight = cover * clamp(radius - Math.hypot(cx + 0.5 - x, cy + 0.5 - y) + 0.5, 0, 1)
      if (weight > 0) heights[cy * side + cx] += (value - heights[cy * side + cx]) * weight
    }
  }
  const [crownX, crownY] = COAT.crown
  const roots = Array.from({ length: COAT.strands }, () => ({ x: rnd() * 104 - 2, y: rnd() * 104 - 2 }))
  // The far rows first, so the coat overlaps outward from the crown, with plenty of disorder.
  const away = ({ x, y }) => Math.hypot(x - crownX, y - crownY)
  roots.sort((a, b) => away(b) - away(a) + (rnd() - 0.5) * 26)
  for (const root of roots) {
    const dx = (root.x - crownX) * 1.25
    const dy = root.y - crownY + swirl(root.y, root.x) * 9
    const far = Math.hypot(dx, dy) + 14
    let angle = Math.atan2(dy / far + 0.22, dx / far) + sway(root.x, root.y) * 1.25 + swirl(root.x, root.y) * COAT.lock + (rnd() - 0.5) * COAT.stray
    const length = (COAT.length[0] + rnd() * (COAT.length[1] - COAT.length[0])) * unit
    const half = ((COAT.width[0] + rnd() * (COAT.width[1] - COAT.width[0])) * unit) / 2
    const bend = (rnd() - 0.5) * COAT.curl
    const lit = 0.5 + 0.5 * rnd() + tone(root.x, root.y) * 0.22 + fleck(root.x, root.y) * 0.16
    const steps = Math.ceil(length / 1.1)
    const points = []
    let [x, y] = [root.x * unit, root.y * unit]
    for (let i = 0; i <= steps; i++) {
      points.push([x, y, i / steps])
      x += (Math.cos(angle) * length) / steps
      y += (Math.sin(angle) * length) / steps
      angle += bend / steps
    }
    // The shade it drops on the coat below, then the strand from a dark root to a lit tip.
    for (const [px, py, u] of points) if (u > 0.25) dab(px + half * 1.1, py + half * 1.3, half * (1.25 - 0.7 * u), -0.95, 0.5)
    for (const [px, py, u] of points) dab(px, py, half * (u < 0.15 ? 0.7 : 1.1 - 0.75 * u * u), -0.55 + (0.45 + lit) * u ** 0.75, 0.9)
  }
  // Centred on its own middle, so the coat neither darkens nor pales the head as a whole.
  const small = shrink(heights, COAT.px, by)
  const middle = small.reduce((sum, v) => sum + v, 0) / small.length
  const spread = Math.sqrt(small.reduce((sum, v) => sum + (v - middle) ** 2, 0) / small.length)
  return { px: COAT.px, heights: small.map((v) => clamp(((v - middle) / spread) * 0.42, -1, 1)) }
}

/** A surface worked by hand: a few broad dents, slow lumps, fine grain and small pits, lit from the top left. */
function worked() {
  seed = 90217
  const px = 256
  const by = 2
  const side = px * by
  const unit = 100 / side
  const [lumps, bumps, grain, dust] = [noise(5), noise(11), noise(30), noise(70)]
  // Centre, radii, turn and depth of each dent.
  const dents = [
    [24, 34, 15, 11, -0.5, 1.6], [74, 68, 16, 12, 0.6, 2], [72, 26, 12, 10, 0.4, 1.4],
    [30, 76, 14, 10, 0.2, 1.8], [54, 84, 12, 8, 0, 1.3], [48, 20, 10, 8, 0.3, 1],
  ]
  const pits = Array.from({ length: 90 }, () => ({ x: rnd() * 100, y: rnd() * 100, r: 0.25 + rnd() ** 3 * 0.8, deep: 0.15 + rnd() * 0.3 }))
  const heights = new Float32Array(side * side)
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
    const [x, y] = [(i + 0.5) * unit, (j + 0.5) * unit]
    let z = lumps(x, y) * 1.5 + bumps(x, y) * 0.63 + grain(x, y) * 0.07 + dust(x, y) * 0.042
    for (const [cx, cy, rx, ry, turn, deep] of dents) {
      const u = ((x - cx) * Math.cos(turn) + (y - cy) * Math.sin(turn)) / rx
      const v = (-(x - cx) * Math.sin(turn) + (y - cy) * Math.cos(turn)) / ry
      const far = u * u + v * v
      // A dent, and the lip it raised around itself.
      if (far <= 4) z += -deep * Math.exp(-far * 1.6) + deep * 0.32 * Math.exp(-((Math.sqrt(far) - 1.15) ** 2) * 9)
    }
    for (const pit of pits) {
      const far = Math.hypot(x - pit.x, y - pit.y) / pit.r
      if (far < 1.8) z -= pit.deep * Math.exp(-far * far * 2)
    }
    heights[j * side + i] = z
  }
  const at = (i, j) => heights[clamp(j, 0, side - 1) * side + clamp(i, 0, side - 1)]
  const light = new Float32Array(side * side)
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
    const across = (at(i + 1, j) - at(i - 1, j)) / (2 * unit)
    const down = (at(i, j + 1) - at(i, j - 1)) / (2 * unit)
    const slope = (across * 0.55 + down * 0.83) * 1.7
    light[j * side + i] = (slope / Math.sqrt(1 + slope * slope)) * 1.05 + (rnd() - 0.5) * 0.3
  }
  return { px, heights: shrink(light, px, by).map((v) => clamp(v, -1, 1)) }
}

const write = (name, note, { before, after }) => `/** ${note} */\nexport const ${name}: Texture = {\n  before: "${before}",\n  after:\n    "${after}",\n};\n`
/** The picture, and the same one for a list, where a face is too small to show more. */
const both = (name, note, { px, heights }) => [
  write(name, note, pieces(heights, px)),
  write(`${name}_LIST`, `The same at half the side, for a face on a list.`, pieces(shrink(heights, px / 2, 2), px / 2)),
]
const text = [
  '// Generated by scripts/bake-textures.mjs. Do not edit; change the script and run it again.\n',
  '/** A picture of one face with its palette left out, as base64 around the gap; see `tint`. */\nexport interface Texture {\n  before: string;\n  after: string;\n}\n',
  ...both('COAT', 'The fluffy finish: long soft strands over a whole face.', coat()),
  ...both('WORKED', 'The clay finish: a surface worked by hand, over a whole face.', worked()),
].join('\n')
writeFileSync(out, text)
console.log(out.pathname, `${Math.round(text.length / 1024)} KB`)
