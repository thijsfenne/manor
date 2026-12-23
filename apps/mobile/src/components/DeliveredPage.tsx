import type { DeliveredFile } from '@manor/contracts'
import {
  createPageSizer,
  deliveredPageUrl,
  deliveredPageWidth,
  MAX_DRAWN_PAGE_HEIGHT,
  PAGE_PLACEHOLDER_HEIGHT,
  type PageSize,
  type PageTheme,
} from '@manor/client-runtime/delivered-page'
import { isUnlinked } from '@manor/client-runtime/unlinked-media'
import { LinearGradient } from 'expo-linear-gradient'
import { useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native'
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated'

import { PageWebView } from '@/components/PageWebView'
import { serverMediaUri } from '@/lib/connection'
import { useRowInView } from '@/components/RowInView'
import { keepPageSize, keptPageSize, pageBudget, pageSizeKey, type PageSeat } from '@/lib/deliveredPage'
import { colors, radius, scrims, squircle, useScheme } from '@/theme'

/** How tall a page may draw in the thread, in window heights; below that it fades out. */
const MAX_WINDOWS = 1.5
const CAP_FADE = 72
const FADE_IN_MS = 240
const FRAME_BORDER = StyleSheet.hairlineWidth

/**
 * The column width the last page measured. Every page sits in the same transcript
 * column, so a new row starts at it and finds its kept size without waiting a layout.
 */
let lastColumn = 0

/**
 * A delivered HTML page drawn into the thread across the transcript column. A visual
 * answer lays out at the column width on the chat's own background; one that insists on
 * a wider layout keeps that width and is scaled down, never scrolled sideways. A mockup
 * (`viewport` desktop or phone) lays out at that screen width, scaled to the column, as a
 * framed screen. The preview takes no touches of its own: a tap opens the full-screen
 * viewer, which holds Download. `onFail` tells the caller the page cannot be shown. One
 * from a stored copy keeps its place until its link comes.
 */
export function DeliveredPage({ file, onOpen, onFail }: { file: DeliveredFile; onOpen: () => void; onFail: () => void }) {
  const theme = useScheme()
  const [column, setColumn] = useState(lastColumn)
  const uri = file.src === undefined ? undefined : serverMediaUri(file.src)
  if (uri === undefined && !isUnlinked(file.src)) return null

  const measure = (event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width
    lastColumn = width
    setColumn((current) => (Math.abs(current - width) < 0.5 ? current : width))
  }
  return (
    <View onLayout={measure} style={styles.column}>
      {column === 0 ? (
        <View style={{ height: PAGE_PLACEHOLDER_HEIGHT }} />
      ) : (
        // A new column width or theme is a new layout, which starts from its own kept size.
        <FittedPage
          column={column}
          file={file}
          key={pageSizeKey(file.id, column, theme)}
          onFail={onFail}
          onOpen={onOpen}
          theme={theme}
          uri={uri}
        />
      )}
    </View>
  )
}

/** Whether this page holds one of the shared live WebView slots; see `createPageBudget`. */
function usePageSlot(): boolean {
  const inView = useRowInView()
  const [live, setLive] = useState(false)
  const seat = useRef<PageSeat | undefined>(undefined)
  useEffect(() => {
    const joined = pageBudget.join(setLive)
    seat.current = joined
    return joined.leave
  }, [])
  // After the join above, also on mount.
  useEffect(() => seat.current?.setInView(inView), [inView])
  return live
}

function FittedPage({ file, uri, theme, column, onOpen, onFail }: {
  file: DeliveredFile
  uri: string | undefined
  theme: PageTheme
  column: number
  onOpen: () => void
  onFail: () => void
}) {
  const still = useReducedMotion()
  const { height: windowHeight } = useWindowDimensions()
  const live = usePageSlot()
  const sizeKey = pageSizeKey(file.id, column, theme)
  const [kept] = useState(() => keptPageSize(sizeKey))
  const [size, setSize] = useState<PageSize>()
  // Sticky: a page with a min-width would otherwise flip between both layouts forever.
  const [fixedWidth, setFixedWidth] = useState(kept?.fixedWidth)
  const [loaded, setLoaded] = useState(false)
  const [sizer] = useState(() => createPageSizer(setSize))
  const frameHeightRef = useRef(0)
  const opacity = useSharedValue(0)

  const pageWidth = deliveredPageWidth(file.viewport)
  const framed = pageWidth !== undefined
  const border = framed ? FRAME_BORDER * 2 : 0
  const available = Math.max(1, column - border)
  const layoutWidth = pageWidth ?? fixedWidth ?? available
  const scale = Math.min(1, available / layoutWidth)
  const drawn = size === undefined
    ? kept?.height ?? PAGE_PLACEHOLDER_HEIGHT
    : Math.min(MAX_DRAWN_PAGE_HEIGHT, Math.max(1, size.height * scale))
  const cap = windowHeight * MAX_WINDOWS
  const boxHeight = Math.min(drawn, cap)
  const capped = drawn > cap + 0.5
  const frameHeight = boxHeight / scale

  useEffect(() => { frameHeightRef.current = frameHeight }, [frameHeight])
  useEffect(() => () => sizer.dispose(), [sizer])

  // A page that lost its slot loads afresh when it gets one back, from the size it kept.
  const [wasLive, setWasLive] = useState(live)
  if (wasLive !== live) {
    setWasLive(live)
    if (!live) setLoaded(false)
  }
  useEffect(() => {
    if (live) sizer.reset()
  }, [live, sizer])

  useEffect(() => {
    if (size === undefined) return
    keepPageSize(sizeKey, { height: drawn, ...(fixedWidth === undefined ? {} : { fixedWidth }) })
  }, [size, drawn, fixedWidth, sizeKey])

  useEffect(() => {
    opacity.set(!loaded ? 0 : still ? 1 : withTiming(1, { duration: FADE_IN_MS }))
  }, [loaded, still, opacity])
  const fade = useAnimatedStyle(() => ({ opacity: opacity.get() }))

  const receiveSize = (next: PageSize) => {
    if (pageWidth === undefined && next.width > next.viewport + 1) setFixedWidth((current) => Math.max(current ?? 0, next.width))
    sizer.receive(next, frameHeightRef.current)
  }

  return (
    <Pressable
      accessibilityLabel={`Preview of ${file.name}`}
      accessibilityRole="button"
      disabled={uri === undefined}
      onPress={onOpen}
      style={({ pressed }) => [
        styles.frame,
        framed && styles.framed,
        { width: layoutWidth * scale + border, height: boxHeight + border },
        pressed && styles.pressed,
      ]}
    >
      {live && uri !== undefined ? (
        <Animated.View style={fade}>
          <PageWebView
            interactive={false}
            layoutHeight={frameHeight}
            layoutWidth={layoutWidth}
            onFail={onFail}
            onLoad={() => setLoaded(true)}
            onSize={receiveSize}
            scale={scale}
            url={deliveredPageUrl(uri, theme, { embed: !framed })}
          />
        </Animated.View>
      ) : (
        <View style={[styles.waiting, framed ? null : styles.waitingLoose]} />
      )}
      {capped ? <CapFade theme={theme} /> : null}
    </Pressable>
  )
}

/** The bottom of a page taller than the thread allows, fading into the chat behind it. */
function CapFade({ theme }: { theme: PageTheme }) {
  // A gradient is a native view that takes literal colours, as the scrims are.
  const tone = scrims[theme]
  return (
    <LinearGradient
      colors={[tone.clear, tone.mid, tone.edge]}
      locations={[0, 0.6, 1]}
      pointerEvents="none"
      style={styles.capFade}
    />
  )
}

const styles = StyleSheet.create({
  column: { alignSelf: 'stretch' },
  frame: { alignSelf: 'center', overflow: 'hidden' },
  framed: { borderColor: colors.line, borderRadius: radius.md, ...squircle, borderWidth: FRAME_BORDER },
  pressed: { opacity: 0.85 },
  waiting: { ...StyleSheet.absoluteFill, backgroundColor: colors.chip },
  waitingLoose: { borderRadius: radius.md, ...squircle },
  capFade: { bottom: 0, height: CAP_FADE, left: 0, position: 'absolute', right: 0 },
})
