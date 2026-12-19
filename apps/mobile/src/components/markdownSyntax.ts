import { readWikilink, type Wikilink } from '@manor/client-runtime/vault-notes'

/**
 * The last two alternatives are a picture inside a link and a picture. A plain link may
 * not start with `![`, or it would claim a linked picture's inner brackets as its label.
 * Where a paragraph shows its pictures as blocks (`imageParts`), these only meet a picture
 * in a list, quote or table, and draw it as a link with its alt text, never a bare `!`.
 */
export const INLINE =
  /(\*\*(.+?)\*\*|__(.+?)__|`([^`\n]+)`|\[(?!!\[)([^\]\n]+)\]\(([^)\s]+)\)|~~(.+?)~~|(?<![\p{L}\p{N}*])\*(?!\s)(.+?)(?<!\s)\*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}_])_(?!\s)(.+?)(?<!\s)_(?![\p{L}\p{N}])|(https?:\/\/[^\s<>)]+)|\[\[([^[\]\n]+?)\]\]|\[!\[([^\]\n]*)\]\(((?:[^\s()]|\([^\s()]*\))+)\)\]\(((?:[^\s()]|\([^\s()]*\))+)\)|!\[([^\]\n]*)\]\(((?:[^\s()]|\([^\s()]*\))+)\))/gu

/**
 * The cells of one table row, without the optional outer pipes. An escaped pipe is part of
 * its cell, which is how a labelled `[[note\|label]]` stands in a table. With `notes` the
 * plain pipe of such a link is too; in a chat reply it ends the cell, as on the Mac.
 */
export function splitRow(line: string, notes: boolean): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(notes ? /(?<!\\)\|(?![^[\]|]*\]\])/ : /(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'))
}

/**
 * The wikilink whose brackets open at `at` in a note's `text`. `![[x]]` embeds a note; the
 * phone transcludes nothing, so it reads as a link and `from` takes in its `!`.
 */
export function noteLinkAt(text: string, at: number, inner: string): (Wikilink & { from: number }) | null {
  const embed = text[at - 1] === '!'
  const link = readWikilink(inner, embed)
  return link === null ? null : { ...link, from: embed ? at - 1 : at }
}
