import { deflateSync, crc32 } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body) >>> 0, body.length + 4); return out }
export const png = (width, height, colour) => {
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) rows.set(colour(x, y), y * (width * 3 + 1) + 1 + x * 3)
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
mkdirSync('shots', { recursive: true })
const box = (x, y, l, t, w, h) => x >= l && x < l + w && y >= t && y < t + h
for (const [name, left, tone] of [['home-before', 24, [40, 110, 200]], ['home-after', 24, [30, 150, 90]], ['menu-before', 24, [40, 110, 200]], ['menu-after', 60, [40, 110, 200]]]) {
  writeFileSync(`shots/${name}.png`, png(390, 600, (x, y) => box(x, y, 0, 0, 390, 56) ? [235, 235, 235] : box(x, y, left, 120, 200, 48) ? tone : [250, 250, 250]))
}
