import { renderToStaticMarkup } from 'react-dom/server'
import { act, create } from 'react-test-renderer'
import { describe, expect, it } from 'vitest'
import { REMOTE_FAVICON_PATH, REMOTE_IMAGE_PATH } from '@manor/contracts'
import { Markdown } from '../src/components/Markdown'

const PHOTO = 'https://example.com/bed bug.jpg'
const PROXIED = `${REMOTE_IMAGE_PATH}?url=${encodeURIComponent(new URL(PHOTO).href)}`
const PIXEL = 'data:image/png;base64,iVBORw0KGgo='

describe('markdown images', () => {
  it('loads a remote picture through Manor, holding its space while it loads', () => {
    const html = renderToStaticMarkup(<Markdown text={`![Volwassen bedwants](<${PHOTO}>)`} />)
    expect(html).toContain(`src="${PROXIED.replace(/&/g, '&amp;')}"`)
    expect(html).toContain('alt="Volwassen bedwants"')
    expect(html).toContain('h-[320px]')
    expect(html).not.toContain('!')
  })

  it('shows the picture in a reply that is still streaming', () => {
    const html = renderToStaticMarkup(<Markdown reveal text={'Kijk:\n\n![Volwassen bedwants](https://example.com/bug.jpg)\n\nDit is een'} />)
    expect(html).toContain(`src="${REMOTE_IMAGE_PATH}?url=${encodeURIComponent('https://example.com/bug.jpg')}"`)
    expect(html).toContain('aria-label="Enlarge Volwassen bedwants"')
  })

  it('falls back to a link with the alt text when the picture fails', () => {
    let tree: ReturnType<typeof create>
    act(() => { tree = create(<Markdown text={`![Volwassen bedwants](${'https://example.com/bug.jpg'})`} />) })
    act(() => tree.root.findByType('img').props.onError())
    expect(tree!.root.findAllByType('img')).toHaveLength(0)
    const link = tree!.root.findByType('a')
    expect(link.props.href).toBe('https://example.com/bug.jpg')
    expect(JSON.stringify(tree!.toJSON())).toContain('Volwassen bedwants')
    expect(JSON.stringify(tree!.toJSON())).not.toContain('!')
  })

  it('leaves the click to the link a picture sits inside', () => {
    const html = renderToStaticMarkup(<Markdown text={'[![logo](https://example.com/logo.png)](https://example.com)'} />)
    expect(html).toContain('<img')
    expect(html).not.toContain('<button')
  })

  it('shows a raster data URL as itself, and only the alt text for one that cannot load', () => {
    expect(renderToStaticMarkup(<Markdown text={`![dot](${PIXEL})`} />)).toContain(`src="${PIXEL}"`)
    const svg = renderToStaticMarkup(<Markdown text="![drawing](data:image/svg+xml;base64,PHN2Zz4=)" />)
    expect(svg).not.toContain('<img')
    expect(svg).toContain('drawing')
  })

  it('never loads a Composio sign-in link as an image, and still shows other images', () => {
    const html = renderToStaticMarkup(<Markdown text="![sign in](https://connect.composio.dev/link/lk_single_use)" />)
    expect(html).not.toContain('composio.dev')
    expect(html).not.toContain('<img')
    expect(renderToStaticMarkup(<Markdown text="![chart](https://example.com/chart.png)" />)).toContain(encodeURIComponent('https://example.com/chart.png'))
  })
})

describe('markdown tildes', () => {
  it('leaves single tildes in a path as text and still strikes a double pair', () => {
    const path = renderToStaticMarkup(<Markdown text="Saved to ~/Library/Mobile Documents/com~apple~CloudDocs/notes" />)
    expect(path).not.toContain('<del')
    expect(path).toContain('com~apple~CloudDocs')
    expect(renderToStaticMarkup(<Markdown text="~~gone~~" />)).toMatch(/<del[^>]*>gone<\/del>/)
  })
})

const CHECKLIST = [
  '1. Inbox',
  '',
  '- Wissel tussen Projects en Inbox.',
  '',
  '2. Projectkiezer',
  '',
  '- Open en zoek op projectnaam.',
  '',
  '3. Regressies',
  '',
  '- Project-hovercard openen.',
].join('\n')

describe('markdown lists', () => {
  it('keeps the numbering of steps split apart by their own bullets', () => {
    const html = renderToStaticMarkup(<Markdown text={CHECKLIST} />)
    expect(html).toContain('<ol start="2"')
    expect(html).toContain('<ol start="3"')
    expect(html.match(/<ol\b/g)).toHaveLength(3)
  })

  it('indents a bullet list that continues the numbered item above it', () => {
    const html = renderToStaticMarkup(<Markdown text={CHECKLIST} />)
    expect(html).toContain('[&amp;&gt;ol+ul]:ml-5')
  })

  it('leaves a properly nested list alone', () => {
    const html = renderToStaticMarkup(<Markdown text={'1. One\n   - nested\n2. Two'} />)
    expect(html.match(/<ol\b/g)).toHaveLength(1)
    expect(html).not.toContain('<ol start=')
  })
})

describe('web links in a reply', () => {
  const icon = (site: string) => `${REMOTE_FAVICON_PATH}?site=${encodeURIComponent(site)}`.replace(/&/g, '&amp;')
  const render = (text: string, variant?: 'chat' | 'document') => renderToStaticMarkup(<Markdown text={text} variant={variant} />)

  it('draws a link inside a sentence as a pill with its site icon', () => {
    const html = render('Vooral E. coli ([Columbia-studie](https://www.cuimc.columbia.edu/news/x), [Healio](https://healio.com/a)).')
    expect(html).toContain(`src="${icon('https://www.cuimc.columbia.edu')}"`)
    expect(html).toContain(`src="${icon('https://healio.com')}"`)
    expect(html.match(/rounded-full/g)).toHaveLength(2)
  })

  it('gives a Sources list icons for bullets and plain links, while keeping mixed and numbered lists intact', () => {
    const sources = render('Sources:\n\n- [Healio, IBD flares](https://healio.com/a)\n- https://pubmed.ncbi.nlm.nih.gov/123/\n')
    expect(sources.match(/<li class="relative list-none/g)).toHaveLength(2)
    expect(sources).toContain(`src="${icon('https://pubmed.ncbi.nlm.nih.gov')}"`)
    expect(sources).not.toContain('rounded-full')

    const mixed = render('- [Healio](https://healio.com/a), over flares\n- plain item')
    expect(mixed).not.toContain('relative list-none')
    expect(mixed.match(/rounded-full/g)).toHaveLength(1)

    const numbered = render('1. [Healio](https://healio.com/a)\n2. [PMC](https://pmc.ncbi.nlm.nih.gov/x)')
    expect(numbered).not.toContain('relative list-none')
    expect(numbered.match(/rounded-full/g)).toHaveLength(2)
  })

  it('leaves mail, local, picture, document and user links plain, and falls back to a globe on icon error', () => {
    for (const text of [
      '[mail](mailto:a@b.nl)', '[dev](http://localhost:5173/x)', '[file](file:///Users/x/a.md)',
      '[![logo](https://example.com/logo.png)](https://example.com)',
    ]) expect(render(text), text).not.toContain(REMOTE_FAVICON_PATH)
    expect(render('Zie [Healio](https://healio.com/a)', 'document')).not.toContain(REMOTE_FAVICON_PATH)
    const userHtml = renderToStaticMarkup(<Markdown text={'Zie [Healio](https://healio.com/a)\n\n- [PMC](https://pmc.ncbi.nlm.nih.gov/x)'} sources={false} />)
    expect(userHtml).not.toContain(REMOTE_FAVICON_PATH)
    expect(userHtml).toContain('list-disc')

    let tree: ReturnType<typeof create>
    act(() => { tree = create(<Markdown text="Zie [Healio](https://healio.com/a)." />) })
    act(() => tree.root.findByType('img').props.onError())
    expect(tree!.root.findAllByType('img')).toHaveLength(0)
    expect(tree!.root.findAllByType('svg')).toHaveLength(1)
    expect(tree!.root.findByType('a').props.href).toBe('https://healio.com/a')
  })
})
