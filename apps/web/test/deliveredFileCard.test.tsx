import type { DeliveredFile } from '@manor/contracts'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeliveredFileCard } from '../src/components/DeliveredFileCard'

vi.mock('../src/components/fileMark', () => ({ FileMark: ({ path }: { path: string }) => <i data-mark={path} /> }))

const delivered = (name: string, mime: string, extra: Partial<DeliveredFile> = {}): DeliveredFile =>
  ({ id: name, name, mime, size: 4_096, src: `/media/c/${name}/f0/sig`, ...extra })
/** The words a node shows, part by part; a glyph or a picture adds none. */
const text = (node: ReactTestInstance): string => node.children.map((child) => typeof child === 'string' ? child : text(child)).filter((part) => part !== '').join(' | ')

let card: ReactTestRenderer
/** Reports the observed preview as near the window. */
let comeNear: (() => void) | undefined
const fetched = vi.fn()
const onOpen = vi.fn()
const show = (file: DeliveredFile) => act(() => {
  card = create(<DeliveredFileCard file={file} onOpen={onOpen} />, { createNodeMock: () => ({}) })
})
const marks = () => card.root.findAll((node) => node.props['data-mark'] !== undefined)

beforeEach(() => {
  comeNear = undefined
  fetched.mockReset()
  onOpen.mockReset()
  fetched.mockResolvedValue({ ok: true, text: async () => '# Trip notes\n\nThe ferry leaves at **07:40**.\n' })
  vi.stubGlobal('fetch', fetched)
  vi.stubGlobal('IntersectionObserver', class {
    constructor(report: (entries: { isIntersecting: boolean }[]) => void) {
      comeNear = () => report([{ isIntersecting: true }])
    }
    observe() {}
    disconnect() {}
  })
})
afterEach(() => {
  act(() => card.unmount())
  vi.unstubAllGlobals()
})

describe('DeliveredFileCard', () => {
  it('is one button with the type and the name, which opens the file', () => {
    show(delivered('site-photos.zip', 'application/zip'))
    const button = card.root.findByType('button')
    expect(button.props['aria-label']).toBe('Open site-photos.zip')
    expect(text(button)).toBe('File | site-photos.zip')
    expect(card.root.findAllByType('button')).toHaveLength(1)
    act(() => button.props.onClick())
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('shows the type glyph for a file without a preview and reads nothing', () => {
    show(delivered('site-photos.zip', 'application/zip'))
    expect(marks()).toHaveLength(1)
    expect(card.root.findAllByType('img')).toHaveLength(0)
    expect(comeNear).toBeUndefined()
    expect(fetched).not.toHaveBeenCalled()
  })

  it('says a file without bytes is unavailable', () => {
    show(delivered('gone.pdf', 'application/pdf', { src: undefined }))
    expect(text(card.root.findByType('button'))).toBe('PDF, unavailable | gone.pdf')
    expect(marks()).toHaveLength(1)
  })

  it('asks the server for a picture of a PDF\'s first page, lazily, and falls back to the glyph', () => {
    show(delivered('plan.pdf', 'application/pdf'))
    const page = card.root.findByType('img')
    expect(page.props.src).toBe('/media/c/plan.pdf/f0/sig?preview=1')
    expect(page.props.loading).toBe('lazy')
    expect(fetched).not.toHaveBeenCalled()
    act(() => page.props.onError())
    expect(card.root.findAllByType('img')).toHaveLength(0)
    expect(marks()).toHaveLength(1)
  })

  it('draws a picture itself, and the glyph when it does not load', () => {
    show(delivered('plan.svg', 'image/svg+xml'))
    const picture = card.root.findByType('img')
    expect(picture.props.src).toBe('/media/c/plan.svg/f0/sig')
    expect(picture.props.loading).toBe('lazy')
    act(() => picture.props.onError())
    expect(card.root.findAllByType('img')).toHaveLength(0)
    expect(marks()).toHaveLength(1)
  })

  it('reads the first bytes of a text file only once it is near the window, and once', async () => {
    const note = delivered('trip-notes.md', 'text/markdown')
    show(note)
    expect(fetched).not.toHaveBeenCalled()
    await act(async () => comeNear?.())
    expect(fetched).toHaveBeenCalledTimes(1)
    expect(fetched.mock.calls[0]?.[0]).toBe(note.src)
    expect(fetched.mock.calls[0]?.[1]).toMatchObject({ headers: { Range: 'bytes=0-2047' } })
    expect(text(card.root.findByType('button'))).toBe('Trip notes | The ferry leaves at 07:40. | File | trip-notes.md')

    act(() => card.unmount())
    show(note)
    expect(text(card.root.findByType('button'))).toContain('Trip notes')
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  it('shows the glyph when the text cannot be read', async () => {
    fetched.mockResolvedValue({ ok: false, status: 404, text: async () => '' })
    show(delivered('lost.txt', 'text/plain'))
    await act(async () => comeNear?.())
    expect(marks()).toHaveLength(1)
  })
})
