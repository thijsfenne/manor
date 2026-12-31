/**
 * What the renderer itself is allowed to ask Chromium for. The shell denies by
 * default: camera, geolocation and the page's own `Notification` all go through
 * here, and done notices ship through the host bridge instead precisely because
 * this says no.
 *
 * Writing to the clipboard is the one exception. Chromium routes every
 * `navigator.clipboard.writeText` through this handler, so a blanket deny turns each
 * copy button in Manor into a control that rejects silently — which is exactly what
 * happened to the note header's "copy path" between the vault landing and the in-app
 * browser's arrival. Sanitized write is a user-gesture-only, same-app capability with
 * no read side, so granting it hands out nothing the page could not already do with a
 * hidden textarea and `execCommand`.
 *
 * Fullscreen is the other: a video in the shared browser goes fullscreen through the
 * `<webview>` element that holds it, which is Manor's own page asking.
 */
const ALLOWED = new Set(['clipboard-sanitized-write', 'fullscreen'])

/**
 * The microphone is the one media grant: dictation in the composer and in the quick ask
 * window records audio from Manor's own page. A request that also wants the camera or the
 * screen, that comes from a frame inside the page, or that comes from any other contents
 * stays denied. `details` is Electron's request details plus `fromManorWindow`, which the
 * caller sets when the request comes from one of those two windows while it shows Manor's
 * own page.
 */
export function allowsRendererPermission(
  permission: string,
  details?: { isMainFrame?: boolean; mediaTypes?: readonly string[]; fromManorWindow?: boolean },
): boolean {
  if (permission === 'media') {
    return (
      details?.fromManorWindow === true &&
      details.isMainFrame === true &&
      details.mediaTypes?.length === 1 &&
      details.mediaTypes[0] === 'audio'
    )
  }
  return ALLOWED.has(permission)
}

/**
 * What a page in the shared browser may ask Chromium for: fullscreen, and nothing
 * else. A video's own fullscreen button is a user gesture Chromium already gates,
 * and it hands the page no more than the screen it was already drawing on. Every
 * other request (camera, location, notifications) stays a silent no.
 */
export function allowsBrowserPagePermission(permission: string): boolean {
  return permission === 'fullscreen'
}
