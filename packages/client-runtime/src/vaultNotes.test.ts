import { describe, expect, it } from 'vitest'

import { bodyOffset, buildNoteIndex, parseNote, readNote, readProperties, readWikilink, resolveNote } from './vaultNotes'

describe('the note index', () => {
  const paths = [
    'meetings/2026-05-28-design-team-block.md',
    'people/robin.md',
    'research/wiki/context-engineering.md',
    'archive/people/robin.md',
  ]
  const index = buildNoteIndex(paths)

  it('resolves a bare name, whatever its case', () => {
    expect(resolveNote(index, 'context-engineering')).toBe('research/wiki/context-engineering.md')
    expect(resolveNote(index, 'Context-Engineering')).toBe('research/wiki/context-engineering.md')
  })

  it('resolves a path prefix and an explicit extension', () => {
    expect(resolveNote(index, 'wiki/context-engineering')).toBe('research/wiki/context-engineering.md')
    expect(resolveNote(index, 'people/robin.md')).toBe('people/robin.md')
  })

  it('gives an ambiguous name to the shallower note, the way Obsidian does', () => {
    expect(resolveNote(index, 'robin')).toBe('people/robin.md')
    expect(resolveNote(index, 'archive/people/robin')).toBe('archive/people/robin.md')
  })

  it('opens the note a heading link points into, and refuses a name it has never seen', () => {
    expect(resolveNote(index, 'robin#Role')).toBe('people/robin.md')
    expect(resolveNote(index, 'no-such-note')).toBeNull()
  })
})

describe('who may build an index', () => {
  /**
   * The index takes paths, not notes, so it will happily make a source file
   * reachable. That is why only a surface that knows it is standing in a vault may
   * build one; a repo listing handed to it turns every filename into a link target.
   */
  it('indexes whatever it is handed, which is why a repo listing may not be', () => {
    const repo = buildNoteIndex(['apps/server/src/main.ts', 'docs/decisions/INDEX.md'])
    expect(resolveNote(repo, 'main.ts')).toBe('apps/server/src/main.ts')
  })

  it('resolves nothing at all without a listing', () => {
    expect(resolveNote(buildNoteIndex([]), 'robin')).toBeNull()
  })
})

describe('readWikilink', () => {
  it('reads a bare link as its own label', () => {
    expect(readWikilink('context-engineering')).toEqual({
      target: 'context-engineering',
      label: 'context-engineering',
    })
  })

  it('keeps the alias as the label and trims both halves', () => {
    expect(readWikilink(' people/robin | Robin ')).toEqual({ target: 'people/robin', label: 'Robin' })
  })

  it('reads a link without a label as the last part of its path', () => {
    expect(readWikilink('people/robin-example')).toEqual({ target: 'people/robin-example', label: 'robin-example' })
    expect(readWikilink('people/robin-example.md')?.label).toBe('robin-example')
    expect(readWikilink('plans/garden#Beds/Herbs')?.label).toBe('garden#Beds/Herbs')
    expect(readWikilink('#Beds')?.label).toBe('Beds')
  })

  it('takes the escaped pipe a link needs inside a table', () => {
    expect(readWikilink('people/robin-example\\|Robin')).toEqual({ target: 'people/robin-example', label: 'Robin' })
  })

  it('never reads an embed\'s stored size as its label', () => {
    expect(readWikilink('files/plan.png|400', true)?.label).toBe('plan.png')
    expect(readWikilink('files/plan.png|The beds|400x300', true)?.label).toBe('The beds')
    expect(readWikilink('years/2026|2026')?.label).toBe('2026')
  })

  it('refuses a pair of brackets with an empty half, which is not a link', () => {
    expect(readWikilink('robin|')).toBeNull()
    expect(readWikilink('|Robin')).toBeNull()
    expect(readWikilink('   ')).toBeNull()
  })
})

const frontmatter = [
  '---',
  'type: meeting',
  'status: done',
  'tags:',
  '  - client/acme',
  '  - topic/ai',
  'date: 2026-05-28',
  'source: https://example.com/d/abc',
  '---',
  '',
  '# Design team block',
  '',
  'We agreed on the split.',
].join('\n')

describe('parseNote', () => {
  it('lifts the four chip fields out of a block-list frontmatter and drops the rest', () => {
    const note = parseNote('meetings/2026-05-28-design-team-block.md', frontmatter)
    expect(note.frontmatter).toEqual({
      type: 'meeting',
      status: 'done',
      date: '2026-05-28',
      tags: ['client/acme', 'topic/ai'],
    })
    expect(note.body).toBe('We agreed on the split.')
  })

  it('reads the inline tag list the vault also uses', () => {
    const note = parseNote('a.md', '---\ntype: note\ntags: [job-application, "topic/ai"]\n---\n\nBody.')
    expect(note.frontmatter?.tags).toEqual(['job-application', 'topic/ai'])
  })

  it('takes the title from the opening heading, and does not render it twice', () => {
    const note = parseNote('people/robin.md', '---\ntype: note\n---\n\n# Robin Example\n\n**Role:** adviseur')
    expect(note.title).toBe('Robin Example')
    expect(note.body).toBe('**Role:** adviseur')
  })

  it('falls back to the filename when the note opens with prose', () => {
    const note = parseNote('life/minor.md', '---\ntype: note\n---\n\nDiafragma en sluitertijd.')
    expect(note.title).toBe('minor')
    expect(note.body).toBe('Diafragma en sluitertijd.')
  })

  it('leaves a note without frontmatter alone', () => {
    const note = parseNote('AGENTS.md', '# Vault context\n\nRead this first.')
    expect(note.frontmatter).toBeNull()
    expect(note.title).toBe('Vault context')
    expect(note.body).toBe('Read this first.')
  })

  it('treats an unterminated block as prose, not as frontmatter', () => {
    const text = '---\ntype: note\n\nStill going.'
    expect(parseNote('a.md', text)).toMatchObject({ frontmatter: null, body: text })
  })
})

describe('readNote', () => {
  it('splits a note into its own title, its chips and its prose', () => {
    const note = readNote('meetings/2026-05-28-design-team-block.md', frontmatter)
    expect(note.heading).toBe('Design team block')
    expect(note.chips.map((chip) => chip.label)).toEqual(['meeting', 'done', '2026-05-28', 'client/acme', 'topic/ai'])
    expect(note.body).toBe('We agreed on the split.')
  })

  it('shows no title of its own when the note opens with prose', () => {
    expect(readNote('minor.md', '---\ntype: note\n---\n\nAperture.')).toEqual({ heading: null, chips: [{ key: 'type:note', label: 'note' }], body: 'Aperture.' })
  })

  it('keeps all the text of a note without frontmatter or with an unterminated block', () => {
    for (const text of ['# Plan\n\nBeans.', '---\ntype: note\n\nStill going.', '---\n']) {
      expect(readNote('plan.md', text)).toEqual({ heading: null, chips: [], body: text })
    }
  })

  it('leaves any file that is not .md as written', () => {
    const text = '---\ntype: note\n---\n\nBeans.'
    expect(readNote('plan.txt', text)).toEqual({ heading: null, chips: [], body: text })
  })
})

describe('frontmatter as properties', () => {
  const block = ['type: meeting', 'tags:', '  - client/acme', '  - topic/ai', 'source: https://example.com/d/abc', 'status:']

  it('keeps every key in file order, not just the four the chips use', () => {
    expect(readProperties(block)).toEqual([
      { key: 'type', line: 0, values: ['meeting'] },
      { key: 'tags', line: 1, values: ['client/acme', 'topic/ai'] },
      { key: 'source', line: 4, values: ['https://example.com/d/abc'] },
      { key: 'status', line: 5, values: [] },
    ])
  })

  it('does not mistake a bracketed scalar for a list, or a URL for one', () => {
    expect(readProperties(['title: [draft] the offer', 'tags: [a, b]'])).toEqual([
      { key: 'title', line: 0, values: ['draft] the offer'] },
      { key: 'tags', line: 1, values: ['a', 'b'] },
    ])
  })

  it('points the editor at the prose, past the frontmatter', () => {
    const note = '---\ntype: note\n---\n\nBody starts here.'
    expect(note.slice(bodyOffset(note))).toBe('\nBody starts here.')
    expect(bodyOffset('# No frontmatter\n')).toBe(0)
    expect(bodyOffset('---\nunterminated\n')).toBe(0)
  })
})
