import { HugeiconsIcon } from '@hugeicons/react-native'
import { dmFileKind, type DeliveredFile } from '@manor/contracts'
import { dmFileTypeLabel } from '@manor/client-runtime/dm-files'
import {
  createPreviewCache,
  filePreviewKind,
  pdfPreviewUrl,
  TEXT_PREVIEW_RANGE,
  textPreviewLines,
  type PreviewLine,
} from '@manor/client-runtime/file-preview'
import { isUnlinked } from '@manor/client-runtime/unlinked-media'
import { Image } from 'expo-image'
import * as WebBrowser from 'expo-web-browser'
import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'

import { BUBBLE_MAX_WIDTH } from '@/components/bubbleShape'
import { dmFileGlyph } from '@/components/FileViewer'
import { useRowInView } from '@/components/RowInView'
import { Text } from '@/components/Text'
import { serverMediaUri } from '@/lib/connection'
import { FILE_GONE, FILE_UNREACHABLE, fileFailure } from '@/lib/fileSave'
import { pictureSource } from '@/lib/pictureSource'
import { colors, fonts, radius, spacing, squircle } from '@/theme'

/**
 * One delivered file as a card, the same in a DM, a project thread and a Session: a
 * preview of the file on top, then its type and name. It is as wide as an agent's DM
 * bubble may grow and starts where the bubbles start. The whole card is one button:
 * Markdown and text open in the file viewer (`onRead`), which holds Download; anything
 * else opens in the in-app browser, which previews PDFs, Office files and images and
 * has the share sheet. The card itself carries no size and no actions.
 */
export function DeliveredFileCard({ file, onRead }: { file: DeliveredFile; onRead: (() => void) | undefined }) {
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A Manor path, which loads only once the Mac it names is in front of it.
  const src = file.src === undefined ? undefined : serverMediaUri(file.src)
  const type = dmFileTypeLabel(dmFileKind(file.mime))

  const open = async () => {
    if (src === undefined || opening) return
    setError(null)
    if (onRead !== undefined) return onRead()
    setOpening(true)
    try {
      // A cheap probe first: the in-app browser would otherwise show a bare 404 page.
      const probe = await fetch(src, { method: 'HEAD' }).catch(() => undefined)
      if (probe === undefined) setError(FILE_UNREACHABLE)
      else if (!probe.ok) setError(probe.status === 404 ? FILE_GONE : `Manor could not fetch the file (HTTP ${probe.status}).`)
      else await WebBrowser.openBrowserAsync(src)
    } catch (failure: unknown) {
      setError(fileFailure(failure))
    }
    setOpening(false)
  }

  return (
    <View style={styles.column}>
      <Pressable
        accessibilityLabel={`Open ${file.name}`}
        accessibilityRole="button"
        accessibilityState={{ busy: opening, disabled: src === undefined }}
        disabled={src === undefined || opening}
        onPress={() => void open()}
        style={({ pressed }) => [styles.card, (pressed || opening) && styles.pressed]}
      >
        <FilePreview file={file} uri={src} />
        <View style={styles.body}>
          <Text style={styles.meta}>{src === undefined && !isUnlinked(file.src) ? `${type}, unavailable` : type}</Text>
          <Text numberOfLines={2} style={styles.name}>{file.name}</Text>
        </View>
      </Pressable>
      {error === null ? null : <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    </View>
  )
}

/** The preview's height by type alone, so nothing moves once it loads or fails: a preview, or only the glyph. */
const PREVIEW_HEIGHT = 112
const GLYPH_HEIGHT = 72
/** As many lines as fit the preview whole: its top inset, then lines of 16pt. */
const TEXT_LINES = 6
const textPreviews = createPreviewCache<PreviewLine[]>()

/**
 * The preview area: the picture, a PDF's first page as the Mac draws it, or a text file's
 * first lines; the type glyph for every other file and for a preview that does not load.
 * Nothing is asked for until the card's row has been on screen: the list keeps far rows
 * mounted, and opening a long chat must not read its files.
 */
function FilePreview({ file, uri }: { file: DeliveredFile; uri: string | undefined }) {
  const kind = filePreviewKind(file)
  const inView = useRowInView()
  const [seen, setSeen] = useState(inView)
  const [failed, setFailed] = useState(false)
  const [lines, setLines] = useState(() => (uri === undefined ? undefined : textPreviews.get(uri)))
  if (inView && !seen) setSeen(true)
  const reads = kind === 'markdown' || kind === 'text' ? kind : null
  const { name, size } = file

  useEffect(() => {
    if (!seen || reads === null || uri === undefined || lines !== undefined) return
    const controller = new AbortController()
    const read = async () => {
      const response = await fetch(uri, { headers: { Range: TEXT_PREVIEW_RANGE }, signal: controller.signal })
      if (!response.ok) throw new Error(`The file answered ${response.status}.`)
      const found = textPreviewLines({ name, size }, await response.text(), reads)
      textPreviews.set(uri, found)
      setLines(found)
    }
    read().catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    })
    return () => controller.abort()
  }, [seen, reads, uri, name, size, lines])

  const height = kind === null ? GLYPH_HEIGHT : PREVIEW_HEIGHT
  // Nothing readable in the first lines: the glyph says more than an empty sheet.
  if (kind === null || uri === undefined || failed || lines?.length === 0) {
    return (
      <View style={[styles.preview, styles.glyph, { height }]}>
        <HugeiconsIcon color={colors.muted} icon={dmFileGlyph(dmFileKind(file.mime))} size={24} strokeWidth={1.6} />
      </View>
    )
  }
  if (reads !== null) {
    return (
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.preview, styles.text, { height }]}>
        {lines?.slice(0, TEXT_LINES).map((line, at) => (
          <Text key={at} numberOfLines={1} style={line.heading ? styles.heading : styles.line}>{line.text}</Text>
        ))}
      </View>
    )
  }
  return (
    <View style={[styles.preview, kind === 'pdf' && styles.sheet, { height }]}>
      {seen ? (
        <Image
          accessibilityIgnoresInvertColors
          contentFit="cover"
          contentPosition="top"
          onError={() => setFailed(true)}
          source={pictureSource(kind === 'pdf' ? pdfPreviewUrl(uri) : uri)}
          style={StyleSheet.absoluteFill}
          transition={150}
        />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  // On an iPad's wide reading column the bubble's share would make the preview a banner.
  column: { alignSelf: 'flex-start', gap: spacing.xs, maxWidth: 400, width: BUBBLE_MAX_WIDTH },
  card: { backgroundColor: colors.bubble, borderColor: colors.line, borderRadius: radius.lg, ...squircle, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  pressed: { opacity: 0.7 },
  preview: { backgroundColor: colors.fill, overflow: 'hidden' },
  glyph: { alignItems: 'center', justifyContent: 'center' },
  // A PDF page is paper in both colour modes.
  sheet: { backgroundColor: colors.lightControl },
  text: { paddingHorizontal: spacing.md + 2, paddingTop: spacing.md },
  line: { color: colors.muted, fontFamily: fonts.sans, fontSize: 12, lineHeight: 16 },
  heading: { color: colors.text, fontFamily: fonts.sans, fontSize: 12, fontWeight: '500', lineHeight: 16 },
  body: { gap: 2, paddingBottom: spacing.md, paddingHorizontal: spacing.md + 2, paddingTop: spacing.sm + 2 },
  meta: { color: colors.dim, fontFamily: fonts.sans, fontSize: 12 },
  name: { color: colors.text, fontFamily: fonts.sans, fontSize: 15, fontWeight: '500', lineHeight: 20 },
  error: { color: colors.warning, fontFamily: fonts.sans, fontSize: 12, paddingHorizontal: spacing.sm },
})
