import { describe, expect, it } from 'vitest'
import { createPdfPreviewer } from '../src/pdfPreview.js'

const pdf = (text: string) => Buffer.from(`%PDF-1.4\n${text}`)
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9])

/** A one-page PDF a real renderer accepts, for the Mac's own tool. */
function realPdf(): Buffer {
  const content = 'BT /F1 28 Tf 72 720 Td (First page) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const at = out.length
    out += `${index + 1} 0 obj\n${object}\nendobj\n`
    return at
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

describe('the PDF first-page preview', () => {
  it('draws a file once and keeps the picture by file id', async () => {
    let calls = 0
    const preview = createPdfPreviewer(async () => {
      calls += 1
      return jpeg
    })
    const [first, again] = await Promise.all([preview('file-1', pdf('a')), preview('file-1', pdf('a'))])
    expect(first).toEqual(jpeg)
    expect(again).toBe(first)
    expect(await preview('file-1', pdf('a'))).toBe(first)
    expect(calls).toBe(1)
  })

  it('draws one page at a time, in the order asked', async () => {
    const order: string[] = []
    let running = 0
    let most = 0
    const preview = createPdfPreviewer(async (bytes) => {
      running += 1
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      order.push(Buffer.from(bytes).toString().slice(-1))
      running -= 1
      return jpeg
    })
    await Promise.all([preview('a', pdf('a')), preview('b', pdf('b')), preview('c', pdf('c'))])
    expect(order).toEqual(['a', 'b', 'c'])
    expect(most).toBe(1)
  })

  it('answers nothing for what is not a PDF or draws as no picture, and does not try those again', async () => {
    let calls = 0
    const preview = createPdfPreviewer(async () => {
      calls += 1
      return Buffer.from('not a jpeg')
    })
    expect(await preview('text', Buffer.from('just text'))).toBeUndefined()
    expect(calls).toBe(0)
    expect(await preview('odd', pdf('odd'))).toBeUndefined()
    expect(await preview('odd', pdf('odd'))).toBeUndefined()
    expect(calls).toBe(1)
  })

  it('tries a draw that failed again the next time, and goes on to the next file', async () => {
    let busy = true
    const preview = createPdfPreviewer(async () => {
      if (busy) throw new Error('timed out')
      return jpeg
    })
    expect(await preview('slow', pdf('slow'))).toBeUndefined()
    busy = false
    expect(await preview('slow', pdf('slow'))).toEqual(jpeg)
    // A failure does not stop the next file.
    const next = createPdfPreviewer(async (bytes) => {
      if (Buffer.from(bytes).includes('broken')) throw new Error('could not draw')
      return jpeg
    })
    expect(await next('broken', pdf('broken'))).toBeUndefined()
    expect(await next('fine', pdf('fine'))).toEqual(jpeg)
  })

  it.runIf(process.platform === 'darwin')('draws a real PDF with the Mac\'s own tool, and nothing for a damaged one', async () => {
    const preview = createPdfPreviewer()
    const picture = await preview('real', realPdf())
    expect(picture?.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]))
    expect(picture!.byteLength).toBeGreaterThan(2_000)
    expect(await preview('damaged', pdf('nothing a renderer can read'))).toBeUndefined()
  }, 30_000)
})
