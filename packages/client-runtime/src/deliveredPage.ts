import type { DeliveredFile, DeliveredViewport } from '@manor/contracts'

/**
 * The contract between a client and a delivered HTML page drawn live from the server's
 * sandboxed `?view=1` wrapper: its address, the reports its injected scripts post, and the
 * guard that sizes a frame to them. Shared, so the desktop chat and the phone draw one page
 * the same way.
 */

export type PageTheme = 'light' | 'dark'
export interface PageSize { height: number; width: number; viewport: number }

/** The widths a mockup is laid out at before it is scaled to the column. */
export const DESKTOP_PAGE_WIDTH = 1280
export const PHONE_PAGE_WIDTH = 390
/** Held until the page reports its own height, so the row does not start at nothing. */
export const PAGE_PLACEHOLDER_HEIGHT = 240
/** A bound against a runaway page only; any real page is drawn at its full height. */
export const MAX_DRAWN_PAGE_HEIGHT = 20_000
/** The least time between two links one page opens. */
export const PAGE_LINK_GAP_MS = 1000

/**
 * After this many growths in a row, each filling the frame just set, the frame holds
 * still for `GROWTH_PROBE_MS`: a page that keeps growing anyway is real content, one that
 * stops was growing with its frame (100vh plus a margin) and grows no further.
 */
const GROWTH_LIMIT = 6
const GROWTH_PROBE_MS = 400

/** An HTML file a chat draws live from the server's sandboxed `?view=1` page. */
export function isDeliveredPage(file: Pick<DeliveredFile, 'mime' | 'src'>): boolean {
  return file.mime === 'text/html' && file.src !== undefined
}

/** The width a mockup is laid out at; undefined for a visual answer, which fits the column. */
export function deliveredPageWidth(viewport: DeliveredViewport | undefined): number | undefined {
  return viewport === 'phone' ? PHONE_PAGE_WIDTH : viewport === 'desktop' ? DESKTOP_PAGE_WIDTH : undefined
}

const withParam = (src: string, param: string) => `${src}${src.includes('?') ? '&' : '?'}${param}`

/** `src` plus `view=1&theme=<theme>` and, with `embed`, `&embed=1` (transparent wrapper). Keeps an existing query string. */
export function deliveredPageUrl(src: string, theme: PageTheme, options: { embed?: boolean } = {}): string {
  const page = withParam(src, `view=1&theme=${theme}`)
  // A visual answer's wrapper stays clear so the page sits on the chat's own background.
  return options.embed === true ? withParam(page, 'embed=1') : page
}

/** The page's own report from the server's size script; anything else it posts is ignored. */
export function readPageSize(data: unknown): PageSize | undefined {
  if (data === null || typeof data !== 'object') return undefined
  const { type, height, width, viewport } = data as Record<string, unknown>
  if (type !== 'manor:size') return undefined
  const valid = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max
  if (!valid(height, 50_000) || !valid(width, 20_000) || !valid(viewport, 20_000)) return undefined
  return { height: Math.ceil(height), width: Math.ceil(width), viewport: Math.ceil(viewport) }
}

/**
 * The address of a link the server's link script posts as `manor:open`. The page is
 * untrusted, so only an absolute http, https or mailto address counts; who sent it and
 * whether the user asked for it is the client's own check.
 */
export function readPageLink(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null || !('type' in data) || data.type !== 'manor:open' || !('url' in data) || typeof data.url !== 'string') return undefined
  let url: URL
  try { url = new URL(data.url) } catch { return undefined }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:') return undefined
  return url.href
}

export interface PageSizer {
  /** One report from the page. `frameHeight` is the layout height the frame has right now, in page pixels. */
  receive(next: PageSize, frameHeight: number): void
  /** A new page load: forget the shown size's growth state (counter, probe, frozen). */
  reset(): void
  /** Stops a pending probe timer. */
  dispose(): void
}

/**
 * Decides which reported size a frame shows. A page sized to its frame (100vh plus a
 * margin) grows each time the frame does; past `GROWTH_LIMIT` such growths the size is
 * held for a probe, and a page that stops growing is frozen at its height. `apply`
 * receives each size to show.
 */
export function createPageSizer(apply: (size: PageSize) => void): PageSizer {
  let shown: PageSize | undefined
  let growth = 0
  let probe: { trigger: number; timer: ReturnType<typeof setTimeout> } | undefined
  let frozen = false
  const show = (value: PageSize) => {
    shown = value
    apply(value)
  }
  const stopProbe = () => {
    if (probe !== undefined) clearTimeout(probe.timer)
    probe = undefined
  }
  return {
    receive(next, frameHeight) {
      const current = shown
      if (current === undefined || next.height <= current.height) {
        stopProbe()
        growth = 0
        show(next)
        return
      }
      if (frozen) return show({ ...next, height: current.height })
      if (probe !== undefined) {
        if (next.height <= probe.trigger) return
        stopProbe()
        growth = 0
        return show(next)
      }
      growth = Math.abs(current.height - frameHeight) <= 1 ? growth + 1 : 0
      if (growth <= GROWTH_LIMIT) return show(next)
      probe = {
        trigger: next.height,
        // The last step is still shown: harmless for a loop, and real content keeps its end.
        timer: setTimeout(() => {
          probe = undefined
          frozen = true
          show(next)
        }, GROWTH_PROBE_MS),
      }
    },
    // A new page loads and reports afresh; the shown size stays until it does.
    reset() {
      stopProbe()
      frozen = false
      growth = 0
    },
    dispose: stopProbe,
  }
}
