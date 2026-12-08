/**
 * The glow behind the new-session stage: soft light from the top edge, drawn as a field
 * of dots. Where the light is stronger more dots are on, chosen against an 8×8 Bayer
 * matrix, so it reads as a gradient without ever being one.
 *
 * Drawn on a software-backed 2D canvas rather than WebGL: opening a WebGL context
 * initializes ANGLE/Metal shader pipelines and Retina IOSurface swapchains (~70–150 MB
 * GPU footprint that persists after unmount). Sampling the smooth light field on a
 * coarse grid, capping internal width to 1280 px, and stamping packed 32-bit RGBA pixels
 * keeps each 15 fps frame well under a 60 Hz budget (~2–3 ms) even on ultrawide displays,
 * with ~2–3 MB of CPU memory that frees immediately on dispose.
 */

export interface DitherGlow {
  /** Draws the field as it stands at `seconds`, at the canvas's present size. */
  draw(seconds: number): void
  /** Releases the backing bitmap; the canvas cannot be drawn on again. */
  dispose(): void
}

const CELL = 2
/** Coarse grid stride in backing pixels for the smooth light + noise field. */
const GRID = 8
/** Caps backing width so ultrawide/5K displays stay within a 1–2 ms JS frame budget. */
const MAX_BACKING_WIDTH = 1280

/** Detects host byte order once so packed Uint32 writes match ImageData's RGBA bytes. */
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1

/** Precomputed 8×8 Bayer threshold matrix, matching the recursive bayer8() formula. */
const BAYER8 = new Float32Array(64)
for (let y = 0; y < 8; y += 1) {
  for (let x = 0; x < 8; x += 1) {
    const b2 = (px: number, py: number) => {
      const fx = Math.floor(px)
      const fy = Math.floor(py)
      const v = fx * 0.5 + fy * fy * 0.75
      return v - Math.floor(v)
    }
    const b4 = (px: number, py: number) => b2(px * 0.5, py * 0.5) * 0.25 + b2(px, py)
    BAYER8[y * 8 + x] = b4(x * 0.5, y * 0.5) * 0.25 + b2(x, y) + 1 / 128
  }
}

const fract = (x: number) => x - Math.floor(x)

function hash2(px: number, py: number): number {
  let qx = fract(px * 0.1031)
  let qy = fract(py * 0.1031)
  let qz = qx
  const d = qx * (qy + 33.33) + qy * (qz + 33.33) + qz * (qx + 33.33)
  qx += d
  qy += d
  qz += d
  return fract((qx + qy) * qz)
}

function noise2(px: number, py: number): number {
  const ix = Math.floor(px)
  const iy = Math.floor(py)
  const fx0 = px - ix
  const fy0 = py - iy
  const fx = fx0 * fx0 * (3 - 2 * fx0)
  const fy = fy0 * fy0 * (3 - 2 * fy0)
  const a = hash2(ix, iy)
  const b = hash2(ix + 1, iy)
  const c = hash2(ix, iy + 1)
  const d = hash2(ix + 1, iy + 1)
  const top = a + (b - a) * fx
  const bot = c + (d - c) * fx
  return top + (bot - top) * fy
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

function channels(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

function buildRgbaLut(r: number, g: number, b: number): Uint32Array {
  const lut = new Uint32Array(256)
  for (let a = 0; a < 256; a += 1) {
    lut[a] = LITTLE_ENDIAN
      ? ((a << 24) | (b << 16) | (g << 8) | r) >>> 0
      : ((r << 24) | (g << 16) | (b << 8) | a) >>> 0
  }
  return lut
}

/** Null where 2D canvas is unavailable, which leaves the stage its plain background. */
export function createDitherGlow(canvas: HTMLCanvasElement, tint: string, strength: number): DitherGlow | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (ctx === null) return null
  const [r, g, b] = channels(tint)
  const rgbaLut = buildRgbaLut(r, g, b)
  let imageData: ImageData | null = null
  let pixels32: Uint32Array | null = null
  let field = new Float32Array(0)
  let fieldCols = 0
  let fieldRows = 0
  let disposed = false

  return {
    draw(seconds) {
      if (disposed) return
      const cssWidth = Math.round(canvas.clientWidth)
      const cssHeight = Math.round(canvas.clientHeight)
      if (cssWidth <= 0 || cssHeight <= 0) return
      const scale = cssWidth > MAX_BACKING_WIDTH ? MAX_BACKING_WIDTH / cssWidth : 1
      const width = Math.max(1, Math.round(cssWidth * scale))
      const height = Math.max(1, Math.round(cssHeight * scale))
      if (canvas.width !== width || canvas.height !== height || imageData === null || pixels32 === null) {
        canvas.width = width
        canvas.height = height
        imageData = ctx.createImageData(width, height)
        pixels32 = new Uint32Array(imageData.data.buffer)
        fieldCols = Math.ceil(width / GRID) + 2
        fieldRows = Math.ceil(height / GRID) + 2
        field = new Float32Array(fieldCols * fieldRows)
      }

      const diag = Math.hypot(width, height)
      const invR1 = 1 / (0.3 * diag)
      const invR2 = 1 / (0.25 * diag)
      const invR3 = 1 / (0.28 * diag)
      const invR1Sq = invR1 * invR1
      const invR2Sq = invR2 * invR2
      const invR3Sq = invR3 * invR3
      const bx1 = 0.16 * width
      const by1 = -0.05 * height
      const bx2 = 0.52 * width
      const by2 = -0.1 * height
      const bx3 = 0.86 * width
      const by3 = 0
      const t1x = seconds * 0.04
      const t1y = seconds * -0.025
      const t2x = seconds * -0.07
      const t2y = seconds * 0.035

      // Evaluate smooth light + noise on the coarse grid.
      for (let gy = 0; gy < fieldRows; gy += 1) {
        const py = gy * GRID
        const ay = py / height
        const fadeY = 1 - smoothstep(0, 1, ay)
        const dy1 = py - by1
        const dy2 = py - by2
        const dy3 = py - by3
        const dy1Sq = dy1 * dy1
        const dy2Sq = dy2 * dy2
        const dy3Sq = dy3 * dy3
        const rowOff = gy * fieldCols
        for (let gx = 0; gx < fieldCols; gx += 1) {
          const px = gx * GRID
          const dx1 = px - bx1
          const dx2 = px - bx2
          const dx3 = px - bx3
          const glow =
            0.75 * Math.exp(-(dx1 * dx1 + dy1Sq) * invR1Sq) +
            0.3 * Math.exp(-(dx2 * dx2 + dy2Sq) * invR2Sq) +
            Math.exp(-(dx3 * dx3 + dy3Sq) * invR3Sq)
          const qx = 0.825 * px - 0.565 * py
          const qy = 0.565 * px + 0.825 * py
          const cloud =
            0.65 * noise2(qx / 240 + t1x, qy / 240 + t1y) +
            0.35 * noise2(qx / 95 + t2x, qy / 95 + t2y)
          const mod = 0.15 + 0.85 * smoothstep(0.22, 0.8, cloud)
          field[rowOff + gx] = Math.min(glow, 1) * mod * fadeY
        }
      }

      const cellsX = Math.ceil(width / CELL)
      const cellsY = Math.ceil(height / CELL)
      const invGrid = 1 / GRID
      const strength255 = strength * 255

      for (let cy = 0; cy < cellsY; cy += 1) {
        const py = cy * CELL + 1
        const fy = py * invGrid
        const gy = Math.floor(fy)
        const ty = fy - gy
        const row0 = gy * fieldCols
        const row1 = row0 + fieldCols
        const bayerRow = (cy & 7) * 8
        const y0 = cy * CELL
        const hasY1 = y0 + 1 < height
        const pixRow0 = y0 * width
        const pixRow1 = pixRow0 + width

        for (let cx = 0; cx < cellsX; cx += 1) {
          const px = cx * CELL + 1
          const fx = px * invGrid
          const gx = Math.floor(fx)
          const tx = fx - gx
          const v00 = field[row0 + gx]!
          const v10 = field[row0 + gx + 1]!
          const v01 = field[row1 + gx]!
          const v11 = field[row1 + gx + 1]!
          const top = v00 + (v10 - v00) * tx
          const bot = v01 + (v11 - v01) * tx
          const level = top + (bot - top) * ty

          const threshold = BAYER8[bayerRow + (cx & 7)]!
          const wash = level * 0.14 + (threshold - 0.5) / 255
          let spot = 0
          if (level * 0.65 >= threshold) {
            const t = level < 0.75 ? level / 0.75 : 1
            spot = t * t * (3 - 2 * t) * 0.8
          }
          const alphaNorm = spot > wash ? spot : wash
          const a = alphaNorm <= 0 ? 0 : alphaNorm >= 1 ? (strength255 + 0.5) | 0 : (alphaNorm * strength255 + 0.5) | 0
          const corePixel = rgbaLut[a]!
          let edgePixel = corePixel
          if (spot > wash) {
            const edgeNorm = spot * 0.62 > wash ? spot * 0.62 : wash
            const ea = edgeNorm <= 0 ? 0 : edgeNorm >= 1 ? (strength255 + 0.5) | 0 : (edgeNorm * strength255 + 0.5) | 0
            edgePixel = rgbaLut[ea]!
          }

          const x0 = cx * CELL
          const hasX1 = x0 + 1 < width
          const p00 = pixRow0 + x0
          pixels32[p00] = corePixel
          if (hasX1) pixels32[p00 + 1] = edgePixel
          if (hasY1) {
            const p01 = pixRow1 + x0
            pixels32[p01] = edgePixel
            if (hasX1) pixels32[p01 + 1] = edgePixel
          }
        }
      }

      ctx.putImageData(imageData, 0, 0)
    },
    dispose() {
      disposed = true
      imageData = null
      pixels32 = null
      field = new Float32Array(0)
      canvas.width = 0
      canvas.height = 0
    },
  }
}
