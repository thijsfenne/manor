import { describe, expect, it } from 'vitest'
import { StreamingMarkdown } from './streamingMarkdown'

describe('StreamingMarkdown', () => {
  it('commits completed blocks incrementally and leaves only the tail mutable', () => {
    const sm = new StreamingMarkdown()
    expect(sm.update('# Heading\n\nFirst para')).toEqual(['# Heading\n\n', 'First para'])
    expect(sm.update('# Heading\n\nFirst para\n\nSecond para')).toEqual(['# Heading\n\n', 'First para\n\n', 'Second para'])
  })

  it('falls back to a single document-wide block when a reference definition or footnote arrives mid-stream', () => {
    const sm = new StreamingMarkdown()
    expect(sm.update('First [link][ref]\n\nSecond paragraph\n\n')).toEqual(['First [link][ref]\n\n', 'Second paragraph\n\n'])
    expect(sm.update('First [link][ref]\n\nSecond paragraph\n\n[ref]: https://example.com')).toEqual([
      'First [link][ref]\n\nSecond paragraph\n\n[ref]: https://example.com',
    ])

    const footnote = new StreamingMarkdown()
    expect(footnote.update('Alpha\n\nBeta')).toEqual(['Alpha\n\n', 'Beta'])
    expect(footnote.update('Alpha\n\nBeta[^1]')).toEqual(['Alpha\n\nBeta[^1]'])
  })

  it('keeps the incremental path when [^ only appears inside inline code', () => {
    const sm = new StreamingMarkdown()
    expect(sm.update('Use `[^a-z]` here\n\nNext paragraph')).toEqual(['Use `[^a-z]` here\n\n', 'Next paragraph'])
  })

  it('returns to the incremental path once a code span split across deltas closes', () => {
    const sm = new StreamingMarkdown()
    expect(sm.update('Use `[^a')).toEqual(['Use `[^a'])
    expect(sm.update('Use `[^a-z]` here\n\nNext')).toEqual(['Use `[^a-z]` here\n\n', 'Next'])
  })

  it('resets cleanly on non-append edits', () => {
    const sm = new StreamingMarkdown()
    expect(sm.update('A\n\nB')).toEqual(['A\n\n', 'B'])
    expect(sm.update('X\n\nY')).toEqual(['X\n\n', 'Y'])
  })

  it('fast-paths unclosed fenced code blocks and commits them cleanly once the closing fence lands', () => {
    const sm = new StreamingMarkdown()
    expect(sm.update('Intro\n\n```ts\nconst a = 1\n')).toEqual(['Intro\n\n', '```ts\nconst a = 1\n'])
    expect(sm.nestedTail).toEqual({ kind: 'code', language: 'ts', value: 'const a = 1' })

    expect(sm.update('Intro\n\n```ts\nconst a = 1\nconst b = 2\n')).toEqual(['Intro\n\n', '```ts\nconst a = 1\nconst b = 2\n'])
    expect(sm.nestedTail).toEqual({ kind: 'code', language: 'ts', value: 'const a = 1\nconst b = 2' })

    expect(sm.update('Intro\n\n```ts\nconst a = 1\nconst b = 2\n```\n\nAfter')).toEqual([
      'Intro\n\n',
      '```ts\nconst a = 1\nconst b = 2\n```\n\n',
      'After',
    ])
    expect(sm.nestedTail).toBeUndefined()
  })
})
