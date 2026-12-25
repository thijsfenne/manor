// Draws the page's boxes as a PNG, so a change can be looked at. Usage: node shoot.mjs <name>
import { deflateSync, crc32 } from 'node:zlib'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
const css = readFileSync('site/style.css', 'utf8')
const of = (name, property, otherwise) => new RegExp(`\\.${name}\\s*\\{[^}]*${property}:\\s*([^;]+);`).exec(css)?.[1].trim() ?? otherwise
const colour = (value) => { const hex = /#([0-9a-f]{6})/i.exec(value)?.[1] ?? 'dddddd'; return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)) }
const px = (value) => /^\d+px/.test(value) ? parseInt(value, 10) : 342
const boxes = [[0, 0, 390, px(of('bar', 'height', '56px')), colour(of('bar', 'background', '#eeeeee'))], [24, 120, px(of('order', 'width', '120px')), px(of('order', 'height', '40px')), colour(of('order', 'background', '#3366cc'))], [24, 180, 200, 16, colour(of('note', 'color', '#777777'))], ...(css.includes('.hours') ? [[24, 210, 342, 200, colour(of('hours', 'background', '#f4f4f4'))], ...[0, 1, 2, 3].map((row) => [40, 230 + row * 40, 220, 12, colour(of('hours', 'color', '#222222'))])] : [])]
const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body) >>> 0, body.length + 4); return out }
const [width, height] = [390, 440]
const rows = Buffer.alloc((width * 3 + 1) * height)
for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
  const box = boxes.findLast(([l, t, w, h]) => x >= l && x < l + w && y >= t && y < t + h)
  rows.set(box?.[4] ?? [255, 255, 255], y * (width * 3 + 1) + 1 + x * 3)
}
const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8)
mkdirSync('evidence', { recursive: true })
const file = `evidence/${process.argv[2] ?? 'page'}.png`
writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]))
console.log(file)
