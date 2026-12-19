import { readNote } from '@manor/client-runtime/vault-notes'
import { useMemo, type ComponentProps } from 'react'
import { StyleSheet, View } from 'react-native'

import { Markdown, type MarkdownLinks, type NoteLinks } from '@/components/Markdown'
import { Text } from '@/components/Text'
import { colors, fonts, radius, spacing, squircle } from '@/theme'

/** For a note read outside its vault: nothing resolves, so every `[[wikilink]]` is its label. */
export const UNRESOLVED_NOTES: NoteLinks = { resolve: () => null, open: () => undefined }

/**
 * A markdown file as a note reads: its own title, its frontmatter's type, status, date and
 * tags as quiet chips, then the prose. `path` names the file, and only a `.md` one has
 * frontmatter. The header above already shows the file's name, so it is not repeated here.
 */
export function NoteText({ path, text, links, ...markdown }: ComponentProps<typeof Markdown> & { path: string; links: MarkdownLinks & { notes: NoteLinks } }) {
  const { heading, chips, body } = useMemo(() => readNote(path, text), [path, text])
  return (
    <View style={styles.note}>
      {heading === null ? null : <Markdown {...markdown} links={links} text={`# ${heading}`} />}
      {chips.length === 0 ? null : (
        <View style={styles.chips}>
          {chips.map((chip) => <View key={chip.key} style={styles.chip}><Text style={styles.chipText}>{chip.label}</Text></View>)}
        </View>
      )}
      {body.trim() === '' ? null : <Markdown {...markdown} links={links} text={body} />}
    </View>
  )
}

const styles = StyleSheet.create({
  note: { gap: spacing.md },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { backgroundColor: colors.surface2, borderRadius: radius.sm, ...squircle, maxWidth: '100%', paddingHorizontal: spacing.sm, paddingVertical: 3 },
  chipText: { color: colors.muted, fontFamily: fonts.sans, fontSize: 12, lineHeight: 17 },
})
