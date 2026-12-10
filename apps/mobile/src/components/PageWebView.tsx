import type { PageSize } from '@manor/client-runtime/delivered-page'
import { useRef } from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import type { ShouldStartLoadRequest, WebViewScrollEvent } from 'react-native-webview/lib/WebViewTypes'

import { allowsPageNavigation, PAGE_BRIDGE_SCRIPT, readPageMessage } from '@/lib/deliveredPage'

/**
 * One delivered page from the server's sandboxed `?view=1` wrapper, the only place the
 * app holds a WebView. It lays the page out `layoutWidth` by `layoutHeight` and scales
 * it by `scale` from its top left corner, so a mockup keeps its screen width in any box.
 *
 * Closed down, since the page is untrusted: the WebView goes nowhere but the wrapper and
 * its `srcdoc` frame, opens no windows, previews no links, detects no data, reads no
 * files, swipes no history and does not bounce. Every origin passes the library's own
 * whitelist so nothing it refuses is handed to the system to open; the check here is the
 * only one. What the page posts arrives through `PAGE_BRIDGE_SCRIPT` and is parsed as
 * untrusted. Its background stays clear, so the chat shows through an embedded page.
 */
export function PageWebView({ url, layoutWidth, layoutHeight, scale, interactive, onSize, onLink, onLoad, onFail, onZoomed, style }: {
  url: string
  layoutWidth: number
  layoutHeight: number
  scale: number
  /** False: no touch reaches the page and it does not scroll. */
  interactive: boolean
  onSize?: (size: PageSize) => void
  onLink?: (url: string) => void
  onLoad?: () => void
  /** The page could not be shown: a failed load, an HTTP error, or a content process lost twice. */
  onFail: () => void
  /** Whether the user pinched the page in past its own size. */
  onZoomed?: (zoomed: boolean) => void
  style?: StyleProp<ViewStyle>
}) {
  const webView = useRef<WebView>(null)
  const reloaded = useRef(false)
  const zoomed = useRef(false)

  const receive = (event: WebViewMessageEvent) => {
    const message = readPageMessage(event.nativeEvent.data)
    if (message?.kind === 'size') onSize?.(message.size)
    else if (message?.kind === 'link') onLink?.(message.url)
  }
  const allow = (request: ShouldStartLoadRequest) => allowsPageNavigation(request, url)
  // WebKit drops a content process under memory pressure; one reload brings it back.
  const terminated = () => {
    if (reloaded.current) return onFail()
    reloaded.current = true
    webView.current?.reload()
  }
  const scrolled = (event: WebViewScrollEvent) => {
    const next = (event.nativeEvent.zoomScale ?? 1) > 1.01
    if (next === zoomed.current) return
    zoomed.current = next
    onZoomed?.(next)
  }

  return (
    <View
      pointerEvents={interactive ? 'auto' : 'none'}
      style={[styles.box, { width: layoutWidth * scale, height: layoutHeight * scale }, style]}
    >
      <WebView
        ref={webView}
        source={{ uri: url }}
        originWhitelist={ALL_ORIGINS}
        onShouldStartLoadWithRequest={allow}
        injectedJavaScriptBeforeContentLoaded={PAGE_BRIDGE_SCRIPT}
        injectedJavaScriptBeforeContentLoadedForMainFrameOnly
        onMessage={receive}
        onLoad={onLoad}
        onError={onFail}
        onHttpError={onFail}
        onContentProcessDidTerminate={terminated}
        onRenderProcessGone={onFail}
        // Handled, so a window the page asks for is refused rather than loaded in place.
        onOpenWindow={refuseWindow}
        javaScriptCanOpenWindowsAutomatically={false}
        setSupportMultipleWindows={false}
        allowsLinkPreview={false}
        allowsBackForwardNavigationGestures={false}
        dataDetectorTypes="none"
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        allowsAirPlayForMediaPlayback={false}
        allowsPictureInPictureMediaPlayback={false}
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction
        bounces={false}
        overScrollMode="never"
        scrollEnabled={interactive}
        textInteractionEnabled={interactive}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        {...(onZoomed === undefined ? {} : { onScroll: scrolled })}
        containerStyle={[styles.frame, { width: layoutWidth, height: layoutHeight, transform: [{ scale }] }]}
        style={styles.page}
      />
    </View>
  )
}

const ALL_ORIGINS = ['*']
const refuseWindow = () => {}

const styles = StyleSheet.create({
  box: { overflow: 'hidden' },
  frame: { flex: 0, left: 0, position: 'absolute', top: 0, transformOrigin: 'top left' },
  // A clear background turns the WebView's opaque drawing off.
  page: { backgroundColor: 'transparent' },
})
