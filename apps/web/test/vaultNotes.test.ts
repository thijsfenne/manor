import { buildNoteIndex, resolveNote } from '@manor/client-runtime/vault-notes'
import { describe, expect, it } from 'vitest'
import {
  calloutTone,
  MISSING_HREF,
  NOTE_HREF,
  noteTarget,
  remarkCallouts,
  remarkWikilinks,
} from '../src/vaultNotes'

describe('remarkWikilinks', () => {
  const index = buildNoteIndex(['research/wiki/context-engineering.md'])
  const transform = remarkWikilinks((target) => resolveNote(index, target))()

  const paragraph = (value: string) => ({
    type: 'root',
    children: [{ type: 'paragraph', children: [{ type: 'text', value }] }],
  })
  const linksOf = (tree: ReturnType<typeof paragraph>) =>
    (tree.children[0] as { children: { type: string; url?: string; children?: { value?: string }[] }[] }).children

  it('turns a resolved link into a note href carrying the path', () => {
    const tree = paragraph('See [[context-engineering]] for more.')
    transform(tree)
    const [before, link, after] = linksOf(tree)
    expect(before).toMatchObject({ type: 'text', value: 'See ' })
    expect(link?.type).toBe('link')
    expect(noteTarget(link?.url)).toBe('research/wiki/context-engineering.md')
    expect(after).toMatchObject({ type: 'text', value: ' for more.' })
  })

  it('keeps the alias as the label', () => {
    const tree = paragraph('[[context-engineering|the wiki page]]')
    transform(tree)
    expect(linksOf(tree)[0]?.children?.[0]?.value).toBe('the wiki page')
  })

  it('reads a link without a label as the last part of its path', () => {
    const tree = paragraph('[[research/wiki/context-engineering]]')
    transform(tree)
    expect(linksOf(tree)[0]?.children?.[0]?.value).toBe('context-engineering')
  })

  it('is only labels without a resolver, and code still keeps its brackets', () => {
    const tree = {
      type: 'root',
      children: [{ type: 'paragraph', children: [
        { type: 'text', value: 'Ask [[people/robin-example|Robin]] about ![[people/robin-example]].' },
        { type: 'inlineCode', value: '[[people/robin-example|Robin]]' },
      ] }],
    }
    remarkWikilinks()()(tree)
    const nodes = tree.children[0]!.children
    expect(nodes.every((node) => node.type !== 'link')).toBe(true)
    expect(nodes.map((node) => node.value).join('')).toBe('Ask Robin about robin-example.[[people/robin-example|Robin]]')
  })

  it('marks a link to nothing as missing rather than resolving it somewhere', () => {
    const tree = paragraph('[[gone]]')
    transform(tree)
    expect(linksOf(tree)[0]?.url).toBe(MISSING_HREF)
    expect(noteTarget(MISSING_HREF)).toBeNull()
  })

  it('leaves brackets inside code alone', () => {
    const tree = {
      type: 'root',
      children: [{ type: 'inlineCode', value: '[[context-engineering]]' }],
    }
    transform(tree)
    expect(tree.children[0]).toEqual({ type: 'inlineCode', value: '[[context-engineering]]' })
  })

  it('encodes a path so a space in a note name survives the href', () => {
    const spaced = buildNoteIndex(['research/wiki/context engineering.md'])
    const tree = paragraph('[[context engineering]]')
    remarkWikilinks((target) => resolveNote(spaced, target))()(tree)
    const url = linksOf(tree)[0]?.url
    expect(url?.startsWith(NOTE_HREF)).toBe(true)
    expect(noteTarget(url)).toBe('research/wiki/context engineering.md')
  })
})

describe('remarkCallouts', () => {
  const transform = remarkCallouts()()

  /** One blockquote holding one paragraph, the way markdown folds a quote's lines. */
  const quote = (...paragraphLines: string[]) => ({
    type: 'root',
    children: [
      {
        type: 'blockquote',
        children: [{ type: 'paragraph', children: [{ type: 'text', value: paragraphLines.join('\n') }] }],
      },
    ],
  })
  const callout = (tree: ReturnType<typeof quote>) =>
    tree.children[0] as { type: string; data?: Record<string, unknown>; children: unknown[] }

  it('renames the quote and carries its type, so the renderer can style it', () => {
    const tree = quote('[!warning] Let op')
    transform(tree)
    expect(callout(tree).data).toMatchObject({
      hName: 'div',
      hProperties: { className: ['manor-callout'], 'data-callout': 'warning' },
    })
  })

  it('splits the title off the body markdown folded into one paragraph', () => {
    const tree = quote('[!warning] Let op', 'Python blokkeert de tak.')
    transform(tree)
    const [title, body] = callout(tree).children as { children: { value: string }[] }[]
    expect(title?.children[0]?.value).toBe('Let op')
    expect(body?.children[0]?.value).toBe('Python blokkeert de tak.')
  })

  it('names an untitled callout after its own type', () => {
    const tree = quote('[!tip]', 'Breed blijven.')
    transform(tree)
    const [title, body] = callout(tree).children as { children: { value: string }[] }[]
    expect(title?.children[0]?.value).toBe('Tip')
    expect(body?.children[0]?.value).toBe('Breed blijven.')
  })

  it('leaves an ordinary quote entirely alone', () => {
    const tree = quote('Gewoon een citaat.')
    transform(tree)
    expect(callout(tree).type).toBe('blockquote')
    expect(callout(tree).data).toBeUndefined()
  })

  it('reads twenty type words down to four tones, and never invents a red one', () => {
    expect(['tip', 'success', 'done'].map(calloutTone)).toEqual(['good', 'good', 'good'])
    expect(['warning', 'caution', 'faq'].map(calloutTone)).toEqual(['warn', 'warn', 'warn'])
    expect(['danger', 'bug', 'missing'].map(calloutTone)).toEqual(['bad', 'bad', 'bad'])
    expect(['abstract', 'note', 'wat-dan-ook'].map(calloutTone)).toEqual(['neutral', 'neutral', 'neutral'])
  })
})
