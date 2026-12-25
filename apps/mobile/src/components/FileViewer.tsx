import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon'
import Download04Icon from '@hugeicons/core-free-icons/Download04Icon'
import File01Icon from '@hugeicons/core-free-icons/File01Icon'
import Image01Icon from '@hugeicons/core-free-icons/Image01Icon'
import Pdf01Icon from '@hugeicons/core-free-icons/Pdf01Icon'
import SquareArrowUpRightIcon from '@hugeicons/core-free-icons/SquareArrowUpRightIcon'
import Video01Icon from '@hugeicons/core-free-icons/Video01Icon'
import { HugeiconsIcon } from '@hugeicons/react-native'
import type { AgentConfig, DeliveredViewport, DmFile, DmFileKind } from '@manor/contracts'
import { describeBytes } from '@manor/client-runtime/attachments'
import { deliveredPageUrl, deliveredPageWidth, PAGE_LINK_GAP_MS } from '@manor/client-runtime/delivered-page'
import { dmFileReadsAs, dmFileTypeLabel } from '@manor/client-runtime/dm-files'
import { Image } from 'expo-image'
import * as WebBrowser from 'expo-web-browser'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, Linking, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type StyleProp, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Animated, { FadeIn, useAnimatedStyle, useReducedMotion, withTiming } from 'react-native-reanimated'

import { EdgeScrim, SCRIM_REACH } from '@/components/EdgeScrim'
import { GlassIconButton } from '@/components/GlassIconButton'
import { GlassPressable, MELT_MS } from '@/components/GlassPressable'
import { NoteText, UNRESOLVED_NOTES } from '@/components/NoteText'
import { PageWebView } from '@/components/PageWebView'
import { Text } from '@/components/Text'
import { ViewerModal } from '@/components/ViewerModal'
import { TAP_MS, TAP_SLOP, usePageZoom, ZoomableImage } from '@/components/ZoomableImage'
import { useGlassSettle } from '@/components/useGlassSettle'
import { serverMediaUri } from '@/lib/connection'
import { FILE_GONE, fileFailure, saveToShareSheet } from '@/lib/fileSave'
import { pictureSource } from '@/lib/pictureSource'
import { colors, fonts, radius, spacing, squircle, useScheme } from '@/theme'
import { useScreenReader } from '@/lib/useScreenReader'
import { useKeepPage } from '@/lib/viewerOrientation'

const GLYPHS = { image: Image01Icon, video: Video01Icon, pdf: Pdf01Icon, file: File01Icon } as const
/** The glyph a file of this kind wears where there is no picture to show. */
export const dmFileGlyph = (kind: DmFileKind) => GLYPHS[kind]

/** Hands a copy of the file to the share sheet. Throws on failure, and for a file whose bytes are gone. */
export async function saveDmFile(file: DmFile): Promise<void> {
  const uri = file.src === undefined ? undefined : serverMediaUri(file.src)
  if (uri === undefined) throw new Error(FILE_GONE)
  await saveToShareSheet(uri, file.id, file.name)
}

/** A delivered page is drawn by the server's sandboxed wrapper, asked for with `view=1`. */
const browserUri = (file: DmFile, uri: string) =>
  file.page === true ? `${uri}${uri.includes('?') ? '&' : '?'}view=1` : uri

const THUMB = 52
const STRIP_GAP = spacing.sm
/** The caption and strip above their own bottom margin, with room for the fade over them. */
const FOOTER_REACH = 130
/** Where a page's own content starts, clear of the floating header and its fade. */
const contentTop = (inset: number) => Math.max(inset, spacing.lg) + 76

/** As low as the strip can sit: just over the home indicator, which takes less than its inset. */
const footerBottom = (inset: number) => Math.max(inset - spacing.md, spacing.sm)

/**
 * Full-screen viewer for a DM's files. Swiping pages through `files` (the library's
 * current filter, or one message's pictures); the strip at the bottom jumps to one. Pictures
 * show in place, markdown and text are read into the page, a delivered HTML page is drawn
 * live, anything else is a card with Open and Download. Pictures and pages pinch to zoom,
 * and the viewer turns with the phone while open. A tap on a picture or a text hides
 * everything drawn over it, and the next brings it back. `viewports` names the mockups
 * among the pages by file id, which a `DmFile` does not carry.
 */
export function FileViewer(props: {
  files: readonly DmFile[]
  initialId: string
  agents: readonly AgentConfig[]
  viewports?: Readonly<Record<string, DeliveredViewport>>
  onClose: () => void
}) {
  return (
    <ViewerModal onClose={props.onClose}>
      <FilePager {...props} />
    </ViewerModal>
  )
}

function FilePager({ files, initialId, agents, viewports, onClose }: {
  files: readonly DmFile[]
  initialId: string
  agents: readonly AgentConfig[]
  viewports?: Readonly<Record<string, DeliveredViewport>> | undefined
  onClose: () => void
}) {
  const { width, height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const start = Math.max(0, files.findIndex((file) => file.id === initialId))
  const [current, setCurrent] = useState(start)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // Kept while paging, so a hidden strip stays hidden on the next picture or text.
  const [hidden, setHidden] = useState(false)
  // Files that show a card or an error in place of their content, which keep the controls.
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set())
  const [footerHeight, setFooterHeight] = useState(0)
  const screenReader = useScreenReader()
  const pager = useRef<FlatList<DmFile>>(null)
  const strip = useRef<FlatList<DmFile>>(null)
  const file = files[current]
  const { locked: zoomed, report: reportZoom } = usePageZoom(file?.id ?? '', width)
  useKeepPage(pager, width, current)
  const shown = !hidden || screenReader || file === undefined || !tapsToHide(file) || unread.has(file.id)
  const fade = useAnimatedStyle(() => ({ opacity: withTiming(shown ? 1 : 0, { duration: MELT_MS }) }))
  const toggle = useCallback(() => setHidden((now) => !now), [])
  const reportUnread = useCallback((id: string, failed: boolean) => {
    setUnread((now) => {
      if (now.has(id) === failed) return now
      const next = new Set(now)
      if (failed) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const goTo = (index: number, animated: boolean) => {
    setCurrent(index)
    setError(null)
    pager.current?.scrollToIndex({ index, animated })
    strip.current?.scrollToIndex({ index, animated, viewPosition: 0.5 })
  }
  const settle = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const index = Math.round(event.nativeEvent.contentOffset.x / width)
    if (index === current) return
    setCurrent(index)
    setError(null)
    strip.current?.scrollToIndex({ index, animated: true, viewPosition: 0.5 })
  }

  const download = async () => {
    if (file === undefined || saving) return
    setSaving(true)
    setError(null)
    try {
      await saveDmFile(file)
    } catch (failure: unknown) {
      setError(fileFailure(failure))
      setHidden(false)
    }
    setSaving(false)
  }

  return (
    <View style={styles.viewer}>
      <FlatList
        data={files}
        getItemLayout={(_, index) => ({ index, length: width, offset: width * index })}
        horizontal
        initialNumToRender={1}
        initialScrollIndex={start}
        keyExtractor={(item) => item.id}
        onMomentumScrollEnd={settle}
        pagingEnabled
        ref={pager}
        renderItem={({ item, index }) => (
          <Page active={index === current} agents={agents} file={item} height={height} onTap={toggle} onUnread={reportUnread} onZoomedChange={reportZoom} viewport={viewports?.[item.id]} width={width} />
        )}
        scrollEnabled={!zoomed}
        showsHorizontalScrollIndicator={false}
        style={styles.pager}
        windowSize={3}
      />
      {/* A text file scrolls under the header and the strip; every control on them carries its
          own surface, so the fade behind stays open and the words on them stay readable. */}
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, fade]}>
        <EdgeScrim edge="top" height={Math.max(insets.top, spacing.lg) + 44 + SCRIM_REACH} />
        <EdgeScrim edge="bottom" height={footerHeight + SCRIM_REACH} />
      </Animated.View>
      <View {...chromeProps(shown)} style={[styles.header, { left: spacing.lg + insets.left, right: spacing.lg + insets.right, paddingTop: Math.max(insets.top, spacing.lg) }]}>
        {/* Room for one more round button, which belongs here once it exists. */}
        <View style={styles.headerSide} />
        <Animated.View style={[styles.titlePill, fade]}>
          <Text numberOfLines={1} style={styles.titleText}>{file?.name ?? ''}</Text>
        </Animated.View>
        {/* Outside the fade: glass under an opacity renders flat, so these melt instead. */}
        <View style={[styles.headerSide, styles.headerRight]}>
          {file?.src === undefined ? null : (
            <GlassIconButton accessibilityLabel="Download" accessibilityState={{ busy: saving }} icon={Download04Icon} melted={!shown} onPress={() => void download()} />
          )}
          <GlassIconButton accessibilityLabel="Close" icon={Cancel01Icon} melted={!shown} onPress={onClose} />
        </View>
      </View>
      <Animated.View
        {...chromeProps(shown)}
        onLayout={(event: LayoutChangeEvent) => setFooterHeight(event.nativeEvent.layout.height)}
        style={[styles.footer, { left: insets.left, right: insets.right, paddingBottom: footerBottom(insets.bottom) }, fade]}
      >
        {error === null ? null : <View style={styles.caption}><Text accessibilityRole="alert" style={styles.error}>{error}</Text></View>}
        {file === undefined ? null : (
          <View style={styles.caption}>
            <Text numberOfLines={1} style={styles.captionName}>{file.name}</Text>
            <Text style={styles.captionPlace}>{`${current + 1} / ${files.length}`}</Text>
          </View>
        )}
        <FlatList
          contentContainerStyle={styles.stripContent}
          data={files}
          getItemLayout={(_, index) => ({ index, length: THUMB + STRIP_GAP, offset: (THUMB + STRIP_GAP) * index })}
          horizontal
          initialScrollIndex={start}
          keyExtractor={(item) => item.id}
          ref={strip}
          renderItem={({ item, index }) => <StripThumb file={item} onPress={() => goTo(index, false)} selected={index === current} />}
          showsHorizontalScrollIndicator={false}
          style={styles.strip}
        />
      </Animated.View>
    </View>
  )
}

/**
 * Whether a tap on this file may hide the controls. Not a delivered page, which uses every
 * touch itself, so nothing here could tell a tap meant for it from one meant for the viewer;
 * and not a card, whose buttons are all it shows.
 */
const tapsToHide = (file: DmFile) => file.src !== undefined && (file.kind === 'image' || dmFileReadsAs(file) !== null)

/** Hidden controls take no touches and are not read out; a screen reader keeps them shown. */
const chromeProps = (shown: boolean) => ({
  accessibilityElementsHidden: !shown,
  importantForAccessibility: shown ? 'auto' : 'no-hide-descendants',
  pointerEvents: shown ? 'box-none' : 'none',
} as const)

function StripThumb({ file, selected, onPress }: { file: DmFile; selected: boolean; onPress: () => void }) {
  const uri = file.kind === 'image' && file.src !== undefined ? serverMediaUri(file.src) : undefined
  return (
    <Pressable
      accessibilityLabel={file.name}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.thumb, selected && styles.thumbSelected]}
    >
      {uri === undefined ? (
        <HugeiconsIcon color={colors.muted} icon={dmFileGlyph(file.kind)} size={22} strokeWidth={1.7} />
      ) : (
        <Image accessibilityIgnoresInvertColors contentFit="cover" source={pictureSource(uri)} style={StyleSheet.absoluteFill} />
      )}
    </Pressable>
  )
}

function Page({ file, active, width, height, agents, viewport, onTap, onUnread, onZoomedChange }: {
  file: DmFile
  active: boolean
  width: number
  height: number
  agents: readonly AgentConfig[]
  viewport: DeliveredViewport | undefined
  onTap: () => void
  onUnread: (id: string, failed: boolean) => void
  onZoomedChange: (page: string, zoomed: boolean) => void
}) {
  const uri = file.src === undefined ? undefined : serverMediaUri(file.src)
  const reads = dmFileReadsAs(file)
  let body = <FileCard file={file} uri={uri} {...(uri === undefined ? { note: FILE_GONE } : {})} />
  if (uri !== undefined && file.kind === 'image') body = <PictureBody active={active} file={file} height={height} onTap={onTap} onUnread={onUnread} onZoomedChange={onZoomedChange} uri={uri} width={width} />
  else if (uri !== undefined && file.page === true) body = <PageBody file={file} onZoomedChange={onZoomedChange} uri={uri} viewport={viewport} />
  else if (uri !== undefined && reads !== null) body = <TextBody agents={agents} file={file} onTap={onTap} onUnread={onUnread} reads={reads} uri={uri} />
  return <View style={[styles.page, { width }]}>{body}</View>
}

function PictureBody({ file, uri, active, width, height, onTap, onUnread, onZoomedChange }: {
  file: DmFile
  uri: string
  active: boolean
  width: number
  height: number
  onTap: () => void
  onUnread: (id: string, failed: boolean) => void
  onZoomedChange: (page: string, zoomed: boolean) => void
}) {
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading')
  if (state === 'failed') return <Text style={styles.status}>The image could not be loaded.</Text>
  return (
    <ZoomableImage
      active={active}
      height={height}
      name={file.name}
      onError={() => { setState('failed'); onUnread(file.id, true) }}
      onLoad={() => { setState('loaded'); onUnread(file.id, false) }}
      onTap={onTap}
      onZoomedChange={onZoomedChange}
      page={file.id}
      uri={uri}
      width={width}
    >
      {state === 'loading' ? <ActivityIndicator color={colors.muted} /> : null}
    </ZoomableImage>
  )
}

/** The viewer has no vault index, so a note's `[[wikilinks]]` read as their labels. */
const NOTE_LINKS = { notes: UNRESOLVED_NOTES }

/** A text file read whole into the page: markdown as a note reads, anything else in monospace. */
function TextBody({ file, uri, reads, agents, onTap, onUnread }: {
  file: DmFile
  uri: string
  reads: 'markdown' | 'text'
  agents: readonly AgentConfig[]
  onTap: () => void
  onUnread: (id: string, failed: boolean) => void
}) {
  const still = useReducedMotion()
  const [text, setText] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const insets = useSafeAreaInsets()

  useEffect(() => {
    const abort = new AbortController()
    fetch(uri, { signal: abort.signal })
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error(`HTTP ${response.status}`))))
      .then((read) => { setText(read); onUnread(file.id, false) })
      .catch(() => {
        if (abort.signal.aborted) return
        setFailed(true)
        onUnread(file.id, true)
      })
    return () => abort.abort()
  }, [file.id, onUnread, uri])

  if (failed) return <FileCard file={file} uri={uri} note="The file could not be read here." />
  if (text === null) return <ActivityIndicator color={colors.muted} />
  return (
    <Animated.View entering={still ? undefined : FadeIn.duration(120)} style={styles.textFrame}>
      <ScrollView contentContainerStyle={styles.textContent}>
        <TapArea
          onTap={onTap}
          // Clear of the floating header above and the caption and strip below,
          // also while those are hidden, so the text never moves when they come and go.
          style={[styles.textContent, { paddingTop: contentTop(insets.top), paddingBottom: footerBottom(insets.bottom) + FOOTER_REACH, paddingLeft: spacing.lg + insets.left, paddingRight: spacing.lg + insets.right }]}
        >
          {reads === 'markdown' ? (
            <NoteText agents={agents} links={NOTE_LINKS} path={file.name} text={text} />
          ) : (
            <Text selectable style={styles.mono}>{text}</Text>
          )}
        </TapArea>
      </ScrollView>
    </Animated.View>
  )
}

/**
 * Text that answers a plain tap. A link or a button in it takes its own touch, and a scroll
 * or a page swipe takes the touch away, so neither gets here; a hold (which selects), a drag
 * and a second finger are told apart below.
 */
function TapArea({ onTap, style, children }: { onTap: () => void; style: StyleProp<ViewStyle>; children: ReactNode }) {
  const start = useRef({ x: 0, y: 0, single: true })
  return (
    <Pressable
      accessible={false}
      delayLongPress={TAP_MS}
      onLongPress={() => undefined}
      onPress={({ nativeEvent: { pageX, pageY } }) => {
        const { x, y, single } = start.current
        if (single && Math.hypot(pageX - x, pageY - y) <= TAP_SLOP) onTap()
      }}
      onTouchStart={({ nativeEvent: { pageX, pageY, touches } }) => {
        start.current = touches.length > 1 ? { ...start.current, single: false } : { x: pageX, y: pageY, single: true }
      }}
      style={style}
    >
      {children}
    </Pressable>
  )
}

/** How recent a touch on the page must be for a link it reports to open. */
const LINK_TOUCH_MS = 1000

/**
 * A delivered HTML page drawn live between the floating header and the footer. It
 * scrolls inside its own frame, so the view is padded clear of both rather than the
 * content. A mockup lays out at its screen width scaled to the screen; a visual answer
 * at the screen width less a gutter (it carries no padding of its own), on the viewer's
 * own background. A link the page reports opens the
 * way a chat link does, only right after a touch on the page and at most one per
 * `PAGE_LINK_GAP_MS`, so the page alone cannot open anything. When the page cannot be
 * shown it falls back to the file's card.
 */
function PageBody({ file, uri, viewport, onZoomedChange }: {
  file: DmFile
  uri: string
  viewport: DeliveredViewport | undefined
  onZoomedChange: (page: string, zoomed: boolean) => void
}) {
  const still = useReducedMotion()
  const theme = useScheme()
  const insets = useSafeAreaInsets()
  const [area, setArea] = useState<{ width: number; height: number } | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const lastTouch = useRef(-Infinity)
  const lastOpen = useRef(-Infinity)

  if (failed) return <FileCard file={file} uri={uri} note="The page could not be shown here." />

  const measure = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout
    setArea((current) => (current?.width === width && current.height === height ? current : { width, height }))
  }
  // Touches still reach the page; this only notes when one landed on it.
  const touched = () => { lastTouch.current = Date.now() }
  const openLink = (url: string) => {
    const now = Date.now()
    if (now - lastTouch.current > LINK_TOUCH_MS || now - lastOpen.current < PAGE_LINK_GAP_MS) return
    lastOpen.current = now
    void Linking.openURL(url)
  }

  const gutter = viewport === undefined ? spacing.lg : 0
  const layoutWidth = deliveredPageWidth(viewport) ?? area?.width ?? 0
  const scale = area === null || layoutWidth === 0 ? 1 : Math.min(1, area.width / layoutWidth)
  return (
    <Animated.View
      entering={still ? undefined : FadeIn.duration(120)}
      style={[styles.textFrame, { paddingTop: contentTop(insets.top), paddingBottom: footerBottom(insets.bottom) + FOOTER_REACH, paddingLeft: insets.left + gutter, paddingRight: insets.right + gutter }]}
    >
      <View onLayout={measure} onTouchEnd={touched} onTouchStart={touched} style={styles.pageArea}>
        {area === null || area.width === 0 || area.height === 0 ? null : (
          <PageWebView
            interactive
            layoutHeight={area.height / scale}
            layoutWidth={layoutWidth}
            onFail={() => setFailed(true)}
            onLink={openLink}
            onLoad={() => setLoaded(true)}
            onZoomed={(zoomed) => onZoomedChange(file.id, zoomed)}
            scale={scale}
            url={deliveredPageUrl(uri, theme, { embed: true })}
          />
        )}
        {loaded ? null : <ActivityIndicator color={colors.muted} style={styles.pageLoading} />}
      </View>
    </Animated.View>
  )
}

/** What a file the phone cannot draw shows: its glyph, what it is, Open and Download. */
function FileCard({ file, uri, note }: { file: DmFile; uri: string | undefined; note?: string }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'open' | 'save' | null>(null)

  const run = async (action: 'open' | 'save') => {
    if (uri === undefined || busy !== null) return
    setBusy(action)
    setError(null)
    try {
      if (action === 'open') await WebBrowser.openBrowserAsync(browserUri(file, uri))
      else await saveDmFile(file)
    } catch (failure: unknown) {
      setError(fileFailure(failure))
    }
    setBusy(null)
  }

  return (
    <View style={styles.card}>
      <View style={styles.cardGlyph}>
        <HugeiconsIcon color={colors.muted} icon={dmFileGlyph(file.kind)} size={32} strokeWidth={1.6} />
      </View>
      <Text numberOfLines={2} style={styles.cardName}>{file.name}</Text>
      <View style={styles.cardFacts}>
        <Text style={styles.cardMeta}>{dmFileTypeLabel(file.kind)}</Text>
        {/* A message's picture has no known size. */}
        {file.size > 0 ? <Text style={styles.cardMeta}>{describeBytes(file.size)}</Text> : null}
      </View>
      {note === undefined ? null : <Text style={styles.cardMeta}>{note}</Text>}
      <View style={styles.cardActions}>
        <CardButton busy={busy === 'open'} disabled={uri === undefined || busy !== null} icon={SquareArrowUpRightIcon} label="Open" onPress={() => void run('open')} />
        <CardButton busy={busy === 'save'} disabled={uri === undefined || busy !== null} icon={Download04Icon} label="Download" onPress={() => void run('save')} />
      </View>
      {error === null ? null : <Text accessibilityRole="alert" style={styles.cardError}>{error}</Text>}
    </View>
  )
}

/** Liquid Glass like every card button on the phone; a flat fill where glass is missing. */
function CardButton({ label, icon, busy, disabled, onPress }: { label: string; icon: typeof File01Icon; busy: boolean; disabled: boolean; onPress: () => void }) {
  const settled = useGlassSettle()
  return (
    <GlassPressable
      key={settled}
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled }}
      disabled={disabled}
      fallbackColor={colors.fill}
      fallbackStyle={styles.cardButtonFlat}
      onPress={onPress}
    >
      <View style={styles.cardButton}>
        <HugeiconsIcon color={colors.text} icon={icon} size={17} strokeWidth={1.8} />
        <Text style={styles.cardButtonText}>{busy ? '…' : label}</Text>
      </View>
    </GlassPressable>
  )
}

const styles = StyleSheet.create({
  viewer: { flex: 1, backgroundColor: colors.background },
  pager: { flex: 1 },
  page: { alignItems: 'center', flex: 1, justifyContent: 'center' },
  header: { alignItems: 'center', flexDirection: 'row', gap: spacing.sm, left: spacing.lg, position: 'absolute', right: spacing.lg, top: 0 },
  headerSide: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  headerRight: { justifyContent: 'flex-end', gap: spacing.sm },
  titlePill: { maxWidth: '50%', backgroundColor: colors.raised, borderColor: colors.line, borderRadius: radius.round, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  titleText: { color: colors.text, fontFamily: fonts.sans, fontSize: 13, fontWeight: '500' },
  footer: { bottom: 0, gap: spacing.sm, paddingTop: spacing.sm, left: 0, position: 'absolute', right: 0 },
  caption: { alignSelf: 'center', flexDirection: 'row', gap: spacing.sm, maxWidth: '90%', backgroundColor: colors.raised, borderColor: colors.line, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  captionName: { color: colors.muted, flexShrink: 1, fontFamily: fonts.sans, fontSize: 13 },
  captionPlace: { color: colors.dim, fontFamily: fonts.sans, fontSize: 13, fontVariant: ['tabular-nums'] },
  error: { color: colors.warning, fontFamily: fonts.sans, fontSize: 12, textAlign: 'center' },
  strip: { flexGrow: 0 },
  stripContent: { gap: STRIP_GAP, paddingHorizontal: spacing.lg },
  thumb: { alignItems: 'center', backgroundColor: colors.surface2, borderColor: 'transparent', borderRadius: radius.sm, ...squircle, borderWidth: 2, height: THUMB, justifyContent: 'center', overflow: 'hidden', width: THUMB },
  thumbSelected: { borderColor: colors.text },
  status: { color: colors.muted, fontFamily: fonts.sans, fontSize: 15, paddingHorizontal: spacing.xl, textAlign: 'center' },
  textContent: { flexGrow: 1 },
  textFrame: { alignSelf: 'stretch', flex: 1 },
  pageArea: { alignItems: 'center', flex: 1 },
  pageLoading: { ...StyleSheet.absoluteFill },
  mono: { color: colors.text, fontFamily: fonts.mono, fontSize: 13, lineHeight: 19 },
  card: { alignItems: 'center', gap: spacing.sm, maxWidth: 320, paddingHorizontal: spacing.xl },
  cardGlyph: { alignItems: 'center', backgroundColor: colors.surface2, borderRadius: radius.lg, ...squircle, height: 72, justifyContent: 'center', marginBottom: spacing.sm, width: 72 },
  cardName: { color: colors.text, fontFamily: fonts.sans, fontSize: 17, fontWeight: '500', textAlign: 'center' },
  cardMeta: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13, textAlign: 'center' },
  cardFacts: { flexDirection: 'row', gap: spacing.sm, justifyContent: 'center' },
  cardActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md },
  cardButton: { alignItems: 'center', flexDirection: 'row', gap: spacing.xs, minHeight: 44, paddingHorizontal: spacing.lg },
  cardButtonFlat: { borderWidth: 0 },
  cardButtonText: { color: colors.text, fontFamily: fonts.sans, fontSize: 15, fontWeight: '500' },
  cardError: { color: colors.warning, fontFamily: fonts.sans, fontSize: 12, textAlign: 'center' },
})
