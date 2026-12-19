/**
 * What a vault note is on top of markdown, shared by the Mac and the phone: how a
 * `[[wikilink]]` finds its note by Obsidian's own rules and what it reads as, and the
 * YAML frontmatter at the head. A link has to open the same note on both screens, and a
 * rule that lived in one app would drift the day the other guessed.
 */

/**
 * Every way a note can be named, pointing at the note it means.
 *
 * Obsidian resolves `[[Some note]]` against the shortest unique path, so a link
 * written from anywhere in the vault finds it; the same link written as
 * `[[folder/Some note]]` has to work too. Both are entries here, lowercased,
 * because links are typed by hand and their case drifts.
 */
export function buildNoteIndex(paths: readonly string[]): Map<string, string> {
  const index = new Map<string, string>()
  for (const path of paths) {
    const segments = path.split('/')
    for (let start = segments.length - 1; start >= 0; start -= 1) {
      const suffix = segments.slice(start).join('/')
      claim(index, suffix, path)
      claim(index, suffix.replace(/\.md$/i, ''), path)
    }
  }
  return index
}

/**
 * Two notes can answer to one name. Obsidian picks the shallower one, so this does
 * too, and settles a genuine tie alphabetically rather than on listing order — a
 * link that changes where it points when the tree is re-read is worse than one that
 * points somewhere arguable.
 */
function claim(index: Map<string, string>, key: string, path: string) {
  const lower = key.toLowerCase()
  const held = index.get(lower)
  if (held === undefined || depth(path) < depth(held) || (depth(path) === depth(held) && path < held)) {
    index.set(lower, path)
  }
}

const depth = (path: string) => path.split('/').length

/** The note a `[[target]]` means, or null when the vault has no such note. */
export function resolveNote(index: Map<string, string>, target: string): string | null {
  // `#heading` and `^block` point inside a note; the note is all this can open.
  const name = target.split(/[#^]/)[0]?.trim().replace(/^\.\//, '') ?? ''
  if (name === '') return null
  return index.get(name.toLowerCase()) ?? null
}

/** One `[[target|label]]`, as the two things a renderer needs from it. */
export interface Wikilink {
  target: string
  label: string
}

/** A picture embed's stored size, such as `![[plan.png|400]]`: not words to read. */
const EMBED_SIZE = /(?:^|\|)\s*\d+(?:x\d+)?$/

/**
 * What is inside one pair of brackets, split into where it points and what it reads
 * as; null when either half is empty, which is a pair of brackets and not a link.
 * Without a label it reads as the last part of its path. The pipe may be written `\|`,
 * which is how a link stands in a table. `embed` is for `![[...]]`, whose label may be a
 * size. Shared because the two renderers meet the syntax differently — the Mac walks an
 * mdast tree, the phone walks its own inline matches — and must not disagree about
 * what `[[a|]]` means.
 */
export function readWikilink(inner: string, embed = false): Wikilink | null {
  const pipe = /\\?\|/.exec(inner)
  const target = (pipe === null ? inner : inner.slice(0, pipe.index)).trim()
  const written = pipe === null ? undefined : inner.slice(pipe.index + pipe[0].length).trim()
  if (target === '' || written === '') return null
  const label = embed ? written?.replace(EMBED_SIZE, '').trim() : written
  return { target, label: label === undefined || label === '' ? targetName(target) : label }
}

/** The last part of a link's path, keeping a `#heading` that names a place in the note. */
const targetName = (target: string): string =>
  target.replace(/^[^#^]*\//, '').replace(/\.md(?=$|[#^])/i, '').replace(/^[#^]+/, '') || target

// ---------------------------------------------------------------------------
// Frontmatter
// ---------------------------------------------------------------------------

/** The four frontmatter fields worth showing. Everything else stays out of the render. */
export interface NoteFrontmatter {
  tags: string[]
  type: string | null
  status: string | null
  date: string | null
}

export interface ParsedNote {
  /** Absent when the note has no frontmatter block; 7 of the user's 370 are like that. */
  frontmatter: NoteFrontmatter | null
  /**
   * What the header calls this note. The body's own opening H1 when it has one,
   * because `# Jane Example` beats `jane`; the filename otherwise. Either way
   * the breadcrumb above it still names the real file, so the two never disagree
   * about which note is open.
   */
  title: string
  /**
   * What the renderer sees: no frontmatter, and no opening H1 when that H1 became
   * the title. Two titles stacked is the defect this avoids.
   */
  body: string
}

const FRONTMATTER_OPEN = /^---[ \t]*\r?\n/
const FRONTMATTER_CLOSE = /^(?:---|\.\.\.)[ \t]*$/
const FIELD = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/
const LIST_ITEM = /^[ \t]*-[ \t]+(.*)$/
const HEADING_1 = /^#[ \t]+(.+?)[ \t]*$/

/** Everything a note view needs, in one pass over the file the server handed back. */
export function parseNote(path: string, text: string): ParsedNote {
  const { fields, body } = splitFrontmatter(text)
  const opening = takeOpeningHeading(body)
  return {
    frontmatter: fields === null ? null : readFields(fields),
    title: opening?.title ?? fileTitle(path),
    body: opening?.rest ?? body,
  }
}

/** The note's name with its extension off, which is also what the tree shows. */
export const fileTitle = (path: string): string => (path.split('/').at(-1) ?? path).replace(/\.md$/i, '')

/**
 * Splits the leading `---` block off, without a YAML parser. Four scalar fields and
 * a tag list is the whole surface here, and a real parser would be a dependency
 * whose extra 95% is never read.
 */
function splitFrontmatter(text: string): { fields: string[] | null; body: string } {
  if (!FRONTMATTER_OPEN.test(text)) return { fields: null, body: text }
  const lines = text.split(/\r?\n/)
  const end = lines.findIndex((line, index) => index > 0 && FRONTMATTER_CLOSE.test(line))
  // An unterminated block is not frontmatter, it is a note that opens with a rule.
  if (end === -1) return { fields: null, body: text }
  return { fields: lines.slice(1, end), body: lines.slice(end + 1).join('\n').replace(/^\r?\n/, '') }
}

/** One frontmatter key with everything under it, however it was written. */
export interface NoteProperty {
  key: string
  /** Index of the key within the frontmatter lines, excluding the opening fence. */
  line: number
  values: string[]
}

/**
 * Every frontmatter key, in the order the file wrote them. This is what a properties
 * panel shows; `readFields` is the same data narrowed to the four the chips use.
 */
export function readProperties(lines: string[]): NoteProperty[] {
  const properties: NoteProperty[] = []
  for (const [index, line] of lines.entries()) {
    const field = FIELD.exec(line)
    if (field === null) continue
    const value = scalar(field[2] ?? '')
    // Three shapes are all in this vault: a bare scalar, `[a, b]` on one line, and a
    // block list on the lines below.
    const values =
      value === '' ? blockList(lines, index) : value.startsWith('[') ? inlineList(value) : [value]
    properties.push({ key: field[1] as string, line: index, values })
  }
  return properties
}

/**
 * Where the prose starts, as a character offset. The editor opens its caret here
 * rather than at zero: a note is opened to write in, and landing inside the
 * frontmatter would greet every ⌘E with raw YAML instead of the properties panel.
 */
export function bodyOffset(text: string): number {
  if (!FRONTMATTER_OPEN.test(text)) return 0
  const lines = text.split(/\r?\n/)
  let offset = 0
  for (const [index, line] of lines.entries()) {
    offset += line.length + 1
    if (index > 0 && FRONTMATTER_CLOSE.test(line)) return Math.min(offset, text.length)
  }
  return 0
}

function readFields(lines: string[]): NoteFrontmatter {
  const front: NoteFrontmatter = { tags: [], type: null, status: null, date: null }
  const only = (values: string[]) => values[0] ?? null
  for (const property of readProperties(lines)) {
    if (property.key === 'tags') front.tags = property.values
    else if (property.key === 'type') front.type = only(property.values)
    else if (property.key === 'status') front.status = only(property.values)
    else if (property.key === 'date') front.date = only(property.values)
  }
  return front
}

/** The `- item` lines directly under a key, stopping at the next key. */
function blockList(lines: string[], from: number): string[] {
  const items: string[] = []
  for (const line of lines.slice(from + 1)) {
    const item = LIST_ITEM.exec(line)
    if (item === null) break
    const value = scalar(item[1] ?? '')
    if (value !== '') items.push(value)
  }
  return items
}

const inlineList = (value: string): string[] =>
  value
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map(scalar)
    .filter((entry) => entry !== '')

const scalar = (value: string): string => value.trim().replace(/^['"]|['"]$/g, '').trim()

/** The opening `# Title`, and what is left once it has been lifted out. */
function takeOpeningHeading(body: string): { title: string; rest: string } | null {
  const lines = body.split(/\r?\n/)
  const first = lines.findIndex((line) => line.trim() !== '')
  if (first === -1) return null
  const heading = HEADING_1.exec(lines[first] ?? '')
  if (heading === null) return null
  return { title: heading[1] as string, rest: lines.slice(first + 1).join('\n').replace(/^\r?\n/, '') }
}

/** One quiet chip under a note's title. */
export interface NoteChip {
  key: string
  label: string
}

/** The chips a note's frontmatter shows, in their fixed order. */
export function noteChips(front: NoteFrontmatter): NoteChip[] {
  return [
    ...(front.type === null ? [] : [{ key: `type:${front.type}`, label: front.type }]),
    ...(front.status === null ? [] : [{ key: `status:${front.status}`, label: front.status }]),
    ...(front.date === null ? [] : [{ key: `date:${front.date}`, label: front.date }]),
    ...front.tags.map((tag) => ({ key: `tag:${tag}`, label: tag })),
  ]
}

/** A markdown file as a reader sees it under a header that already names the file. */
export interface NoteReading {
  /** The note's own opening H1, shown above the chips; null when it has none to lift out. */
  heading: string | null
  chips: NoteChip[]
  body: string
}

/**
 * Splits a `.md` file into its title, its chips and its prose. A file without
 * frontmatter, and any other kind of file, is its whole text as the body.
 */
export function readNote(path: string, text: string): NoteReading {
  const { fields, body } = /\.md$/i.test(path) ? splitFrontmatter(text) : { fields: null, body: text }
  if (fields === null) return { heading: null, chips: [], body: text }
  const opening = takeOpeningHeading(body)
  return { heading: opening?.title ?? null, chips: noteChips(readFields(fields)), body: opening?.rest ?? body }
}
