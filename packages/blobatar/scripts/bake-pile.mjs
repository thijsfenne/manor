// Bakes the fur's pile into src/pile.ts: one square texture of short fibres over a whole face.
// White pixels with alpha are lit fibre tips, black pixels with alpha the shade at their roots
// and between locks, so the head's colour underneath tints it. Seeded and drawn here in plain
// arithmetic, so every run on every machine writes the same file.
// usage: node scripts/bake-pile.mjs [px]
import { writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'

const out = new URL('../src/pile.ts', import.meta.url)
const px = +(process.argv[2] ?? 288)
if (!Number.isInteger(px) || px % 2 || px < 64 || px > 1024) throw new Error('px must be an even whole number from 64 to 1024')
// The tile covers 100 viewBox units, a whole face, so it needs no pattern. It also wraps.
const unit = px / 100

let seed = 48271
const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
const wave = (v, n) => Math.sin((v / px) * Math.PI * 2 * n)
const wrap = (v) => ((v % px) + px) % px

// The coat, from -1 (deep between fibres) to 1 (a lit tip). Each fibre is laid over what is
// under it, the way a hair hides the ones beneath, so the last ones drawn stay crisp.
const coat = new Float32Array(px * px)
const dab = (x, y, radius, value, cover) => {
  const reach = Math.ceil(radius * 2)
  for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) {
    const [cx, cy] = [Math.floor(x) + i, Math.floor(y) + j]
    const d2 = (cx + 0.5 - x) ** 2 + (cy + 0.5 - y) ** 2
    const w = cover * Math.exp(-d2 / (radius * radius))
    if (w < 0.01) continue
    const at = wrap(cy) * px + wrap(cx)
    coat[at] += (value - coat[at]) * w
  }
}

// Fibres per square unit, their length and half-width in units, and how far a fibre strays
// from the way the coat is combed. Short and dense: this is plush, not hair.
const FIBRES = { density: 7, length: [0.9, 2.1], width: [0.15, 0.25], stray: 1.7 }
for (let n = 0; n < FIBRES.density * 100 * 100; n++) {
  const [x, y] = [rnd() * px, rnd() * px]
  // Combed down and to the right, and wandering. Whole waves per tile, so it wraps.
  const angle = 1.05 + 0.5 * wave(y, 2) + 0.35 * wave(x + y, 1) + (rnd() - 0.5) * FIBRES.stray
  const length = (FIBRES.length[0] + rnd() * (FIBRES.length[1] - FIBRES.length[0])) * unit
  const radius = (FIBRES.width[0] + rnd() * (FIBRES.width[1] - FIBRES.width[0])) * unit
  const curl = (rnd() - 0.5) * 0.5
  // A fibre runs from a shaded root to a lit tip; some lie in shade from end to end.
  const lift = 0.35 + 0.65 * rnd()
  const sunk = rnd() < 0.22
  const steps = Math.max(2, Math.ceil(length / 0.6))
  for (let s = 0; s <= steps; s++) {
    const u = s / steps
    const turn = angle + curl * u
    const [fx, fy] = [x + Math.cos(turn) * length * u, y + Math.sin(turn) * length * u]
    const value = sunk ? -0.55 * lift : (-0.75 + 1.75 * u) * lift
    // Thinner toward the tip.
    dab(fx, fy, radius * (1 - 0.35 * u), value, 0.85)
  }
}

// Locks: a slow unevenness over the fibres, so the coat is not one even grain. Whole waves again.
const locks = Array.from({ length: 14 }, () => ({
  kx: Math.round((rnd() - 0.5) * 16), ky: Math.round((rnd() - 0.5) * 16), phase: rnd() * Math.PI * 2, gain: 0.5 + rnd(),
}))
const lock = (x, y) => {
  let v = 0
  for (const l of locks) v += l.gain * Math.sin(((l.kx * x + l.ky * y) / px) * Math.PI * 2 + l.phase)
  return v / locks.length
}

// Quantised to a few steps each way, so the picture is a short palette and packs well.
const STEPS = 7
const index = new Uint8Array(px * px)
for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) {
  const v = Math.max(-1, Math.min(1, coat[y * px + x] * 1.15 + lock(x, y) * 0.1))
  // Entry STEPS is clear; below it shade, deepest first, above it light.
  index[y * px + x] = STEPS + Math.round(v * STEPS)
}

const chunk = (type, body) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(body.length)
  const tb = Buffer.concat([Buffer.from(type), body])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(tb))
  return Buffer.concat([len, tb, crc])
}
// Indexed colour: every pixel is black or white at one of fifteen alphas, so two share a byte.
const entries = STEPS * 2 + 1
const plte = Buffer.alloc(entries * 3)
const trns = Buffer.alloc(entries)
// Neither runs to full strength: black over a saturated head greys it and white pales it.
const [SHADE, LIGHT] = [0.7, 0.75]
for (let i = 0; i < entries; i++) {
  plte.fill(i > STEPS ? 255 : 0, i * 3, i * 3 + 3)
  trns[i] = Math.round((Math.abs(i - STEPS) / STEPS) * (i > STEPS ? LIGHT : SHADE) * 255)
}
const stride = px / 2 + 1
const rows = Buffer.alloc(px * stride)
for (let y = 0; y < px; y++) for (let x = 0; x < px; x += 2) rows[y * stride + 1 + x / 2] = (index[y * px + x] << 4) | index[y * px + x + 1]
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(px, 0); ihdr.writeUInt32BE(px, 4); ihdr[8] = 4; ihdr[9] = 3
const buf = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr), chunk('PLTE', plte), chunk('tRNS', trns), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
])
const uri = 'data:image/png;base64,' + buf.toString('base64')
writeFileSync(out, `// Generated by scripts/bake-pile.mjs. Do not edit; change the script and run it again.\n\n/** The fur's pile, see \`FUR.pile\`: white and black fibres with alpha over one face, ${px}px. */\nexport const PILE =\n  "${uri}";\n`)
console.log(out.pathname, px + 'px', buf.length + ' bytes')
