import { describe, expect, it } from 'vitest'
import type { DeliveredFile } from '@manor/contracts'
import { createPreviewCache, filePreviewKind, pdfPreviewUrl, PICTURE_PREVIEW_BYTES, TEXT_PREVIEW_BYTES, textPreviewLines } from './filePreview'

const delivered = (name: string, mime: string, more: Partial<DeliveredFile> = {}): DeliveredFile =>
  ({ id: name, name, mime, size: 10, src: `/media/c/${name}/f0/sig`, ...more })

describe('what a delivered file card previews', () => {
  it('draws pictures, PDFs and text, and leaves the rest to the type glyph', () => {
    expect(filePreviewKind(delivered('logo.svg', 'image/svg+xml'))).toBe('picture')
    expect(filePreviewKind(delivered('shot.png', 'image/png'))).toBe('picture')
    expect(filePreviewKind(delivered('plan.pdf', 'application/pdf'))).toBe('pdf')
    expect(filePreviewKind(delivered('notes.md', 'text/markdown'))).toBe('markdown')
    expect(filePreviewKind(delivered('data.csv', 'text/csv'))).toBe('text')
    expect(filePreviewKind(delivered('book.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))).toBeNull()
    expect(filePreviewKind(delivered('scan.tiff', 'image/tiff'))).toBeNull()
  })

  it('previews a large text file too, since only its first bytes are asked for', () => {
    expect(filePreviewKind(delivered('log.txt', 'text/plain', { size: 20 * 1_024 * 1_024 }))).toBe('text')
  })

  it('shows the glyph for a page that could not be drawn and for a file whose bytes are gone', () => {
    expect(filePreviewKind(delivered('page.html', 'text/html'))).toBeNull()
    expect(filePreviewKind({ name: 'plan.pdf', mime: 'application/pdf', size: 10 })).toBeNull()
  })

  it('never loads a large picture whole for its preview', () => {
    expect(filePreviewKind(delivered('map.svg', 'image/svg+xml', { size: PICTURE_PREVIEW_BYTES }))).toBe('picture')
    expect(filePreviewKind(delivered('map.svg', 'image/svg+xml', { size: PICTURE_PREVIEW_BYTES + 1 }))).toBeNull()
  })

  it('asks the signed link itself for the PDF picture', () => {
    expect(pdfPreviewUrl('/media/c/e/f0/sig')).toBe('/media/c/e/f0/sig?preview=1')
    expect(pdfPreviewUrl('http://mac:43179/media/c/e/f0/sig?x=1')).toBe('http://mac:43179/media/c/e/f0/sig?x=1&preview=1')
  })
})

describe('the first lines of a text file', () => {
  const note = { name: 'trip.md', size: 200 }

  it('flattens Markdown to its words and marks headings', () => {
    const text = '# Trip notes\r\n\r\nPack the **blue** bag and read [the guide](https://example.com/guide).\n\n- [ ] Tickets\n## Day one\n```ts\nconst a = 1\n```\n'
    expect(textPreviewLines(note, text, 'markdown')).toEqual([
      { text: 'Trip notes', heading: true },
      { text: 'Pack the blue bag and read the guide.', heading: false },
      { text: '[ ] Tickets', heading: false },
      { text: 'Day one', heading: true },
      { text: 'const a = 1', heading: false },
    ])
  })

  it('leaves frontmatter out and keeps the title it lifts', () => {
    const text = '---\ntype: note\ntags: [travel]\n---\n\n# Trip notes\n\nFirst line.\n'
    expect(textPreviewLines(note, text, 'markdown')).toEqual([
      { text: 'Trip notes', heading: true },
      { text: 'First line.', heading: false },
    ])
  })

  it('reads a table as its cells, without the rule line', () => {
    const text = '| Day | Plan |\n|-----|:----:|\n| Mon | Rest |\n'
    expect(textPreviewLines(note, text, 'markdown').map((line) => line.text)).toEqual(['Day   Plan', 'Mon   Rest'])
  })

  it('shows plain text as written, without blank lines', () => {
    expect(textPreviewLines({ name: 'data.csv', size: 30 }, 'day,plan\n\nmon,# rest\n', 'text')).toEqual([
      { text: 'day,plan', heading: false },
      { text: 'mon,# rest', heading: false },
    ])
  })

  it('drops the half line a range ends on, and keeps the whole of a short file', () => {
    const partial = { name: 'log.txt', size: 50_000 }
    expect(textPreviewLines(partial, 'first line\nsecond li', 'text').map((line) => line.text)).toEqual(['first line'])
    expect(textPreviewLines({ name: 'log.txt', size: 20 }, 'first line\nsecond li', 'text').map((line) => line.text)).toEqual(['first line', 'second li'])
    // A server that ignored the range sent everything: still only the first lines.
    const long = Array.from({ length: 400 }, (_, at) => `row ${at} of the export`).join('\n')
    expect(long.length).toBeGreaterThan(TEXT_PREVIEW_BYTES)
    const lines = textPreviewLines({ name: 'export.txt', size: long.length }, long, 'text')
    expect(lines).toHaveLength(12)
    expect(lines[0]?.text).toBe('row 0 of the export')
  })

  it('cuts one endless line short rather than showing nothing', () => {
    const lines = textPreviewLines({ name: 'min.json', size: 90_000 }, `{"a":"${'x'.repeat(3_000)}"}`, 'text')
    expect(lines).toHaveLength(1)
    expect(lines[0]?.text).toHaveLength(90)
  })

  it('is empty for a file with nothing to read', () => {
    expect(textPreviewLines(note, '\n\n  \n', 'markdown')).toEqual([])
  })
})

describe('the preview cache', () => {
  it('keeps the most recently used entries', () => {
    const cache = createPreviewCache<number>(2)
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('a', 3)
    cache.set('c', 4)
    expect([cache.get('a'), cache.get('b'), cache.get('c')]).toEqual([3, undefined, 4])
  })
})
