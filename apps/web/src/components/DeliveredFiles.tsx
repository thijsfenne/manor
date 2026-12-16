import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import {
  Cancel01Icon,
  CursorAddSelection01Icon,
  Download04Icon,
  Globe02Icon,
  MinusSignIcon,
  PlusSignIcon,
  SquareArrowUpRightIcon,
  ZoomInAreaIcon,
} from '@hugeicons/core-free-icons'
import type { AgentConfig, DeliveredFile } from '@manor/contracts'
import { describeBytes } from '@manor/client-runtime/attachments'
import {
  createPageSizer,
  deliveredPageUrl,
  deliveredPageWidth,
  isDeliveredPage,
  MAX_DRAWN_PAGE_HEIGHT,
  PAGE_LINK_GAP_MS,
  PAGE_PLACEHOLDER_HEIGHT,
  readPageLink,
  readPageSize,
  type PageSize,
  type PageTheme,
} from '@manor/client-runtime/delivered-page'
import { deliveredViewerFile, opensInViewer, splitDeliveredFiles } from '@manor/client-runtime/dm-files'
import { requestPageSelection } from '../browserPageSelection'
import { desktopFiles } from '../desktopBrowser'
import { DISCLOSURE } from '../motion'
import { BROWSER_EXPANDED_KEY, expandPanel } from '../useFilesPanel'
import { AgentBubble } from './Bubbles'
import { useLinkChatId, useOpenWebsite, usePicksPageContext } from './ExternalLink'
import { FileMark } from './fileMark'
import { Icon } from './Icon'
import { Dialog } from './ui/Dialog'
import { IconButton } from './ui/IconButton'
import { MiddleCut } from './MiddleCut'
import { DialogBoundary, retryableLazy } from './RecoveryBoundary'

const FileViewer = retryableLazy(() => import('./agents/FileViewer').then((module) => module.FileViewer))

/**
 * Files a persona handed over, under the answer of the turn that made them; pictures
 * are drawn as pictures instead (see `splitDeliveredFiles`) and never reach this. An HTML
 * page is drawn into the thread itself at the full column width, in a DM too; every
 * other file is a card with Open and Save, which a DM keeps within the reply bubble's
 * width. Open shows what the file viewer can draw (Markdown, text, pictures, video, PDF)
 * in the viewer, stepping through the turn's other such files. Beyond that, the Mac opens
 * SVG in the chat's own Browser panel, other files as a copy in the app macOS picks, and
 * saves through its own dialog; a browser tab opens or downloads the link, where the
 * server itself says when a file is gone.
 */
/** Files a turn delivered before the user last spoke in it, where they landed: pictures drawn, the rest as rows. */
export function DeliveredBlock({ files, color, agents, bubble = false }: {
  files: readonly DeliveredFile[]
  color: string
  agents: readonly AgentConfig[]
  bubble?: boolean
}) {
  const { rows, pictures } = splitDeliveredFiles(files, [])
  return (
    <>
      {pictures.length === 0 ? null : <AgentBubble bubble={bubble} color={color} text="" agents={agents} images={pictures} />}
      <DeliveredFiles files={rows} bubble={bubble} />
    </>
  )
}

export function DeliveredFiles({ files, bubble = false }: { files: readonly DeliveredFile[]; bubble?: boolean }) {
  const [viewing, setViewing] = useState<number | null>(null)
  if (files.length === 0) return null
  const viewable = files.filter(opensInViewer)
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {files.map((file) => {
        if (isDeliveredPage(file)) return <DeliveredPage key={file.id} file={file} />
        const at = viewable.indexOf(file)
        return <DeliveredFileRow key={file.id} file={file} bubble={bubble} onView={at === -1 ? undefined : () => setViewing(at)} />
      })}
      {viewing === null ? null : (
        <DialogBoundary onClose={() => setViewing(null)}>
          <FileViewer files={viewable.map(deliveredViewerFile)} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} />
        </DialogBoundary>
      )}
    </div>
  )
}

const withParam = (src: string, param: string) => `${src}${src.includes('?') ? '&' : '?'}${param}`

function DeliveredFileRow({ file, bubble, onView }: { file: DeliveredFile; bubble: boolean; onView: (() => void) | undefined }) {
  const [busy, setBusy] = useState<'open' | 'save' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const bridge = desktopFiles()
  const openWebsite = useOpenWebsite()
  const src = file.src

  const run = async (action: 'open' | 'save') => {
    if (src === undefined || bridge === undefined || busy !== null) return
    if (action === 'open' && file.mime === 'image/svg+xml' && openWebsite?.(withParam(src, 'view=1')) === true) return
    setBusy(action)
    setError(null)
    try {
      const result = await bridge[action](src, file.name)
      if (!result.ok) setError(result.error)
    } catch {
      setError('Manor could not reach the desktop shell for this file.')
    } finally {
      setBusy(null)
    }
  }

  const button = 'inline-flex flex-none cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-1.5 py-0.5 text-[12px] text-muted no-underline [font:inherit] hover:bg-picked hover:text-text disabled:cursor-default disabled:opacity-50'
  const saveHref = src === undefined ? undefined : withParam(src, 'download=1')
  // An SVG opens as the viewed page, so a browser tab shows it rather than its source.
  const openHref = src === undefined ? undefined : file.mime === 'image/svg+xml' ? withParam(src, 'view=1') : src
  return (
    <div className={`min-w-0 ${bubble ? 'max-w-bubble' : ''}`}>
      <div className="min-w-0 overflow-hidden rounded-xl border border-line bg-composer-tray">
        <div className="flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-[12px]">
          <FileMark path={file.name} size={16} />
          <MiddleCut text={file.name} className="flex-1 text-text" />
          <span className="flex-none text-meta text-dim">{describeBytes(file.size)}</span>
          {onView !== undefined ? (
            <button type="button" className={button} onClick={onView}>
              <Icon icon={SquareArrowUpRightIcon} size={13} />Open
            </button>
          ) : bridge === undefined ? (
            <a className={button} href={openHref} target="_blank" rel="noreferrer" aria-disabled={src === undefined}>
              <Icon icon={SquareArrowUpRightIcon} size={13} />Open
            </a>
          ) : (
            <button type="button" className={button} disabled={src === undefined || busy !== null} onClick={() => void run('open')}>
              <Icon icon={SquareArrowUpRightIcon} size={13} />{busy === 'open' ? 'Opening…' : 'Open'}
            </button>
          )}
          {bridge === undefined ? (
            <a className={button} href={saveHref} download={file.name} aria-disabled={src === undefined}>
              <Icon icon={Download04Icon} size={13} />Save
            </a>
          ) : (
            <button type="button" className={button} disabled={src === undefined || busy !== null} onClick={() => void run('save')}>
              <Icon icon={Download04Icon} size={13} />{busy === 'save' ? 'Saving…' : 'Save'}
            </button>
          )}
        </div>
      </div>
      {error === null ? null : <p role="alert" className="mt-1 mb-0 px-2.5 text-meta text-warn">{error}</p>}
    </div>
  )
}

/** How far outside the window a page stays live; further away it pauses at its size. */
const LIVE_MARGIN = '1200px 0px'
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const

/** The theme the stage shows, which a manual choice can set apart from the OS. */
export function useStageTheme(): PageTheme {
  const read = (): PageTheme => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
  const [theme, setTheme] = useState(read)
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])
  return theme
}

/** The window of the page inside a `?view=1` frame: the only sender whose messages count. */
export function wrappedPage(frame: HTMLIFrameElement | null): Window | null {
  try {
    return frame?.contentWindow?.[0] ?? null
  } catch {
    return null
  }
}

/**
 * How far a page wider than the column shrinks to fit it. Past this its text stops being
 * readable, so the page keeps this scale and the preview scrolls sideways instead.
 */
const MIN_PAGE_SCALE = 0.6

/** The scale a page laid out `layoutWidth` wide is drawn at in `available` pixels of column. */
export function fitScale(available: number, layoutWidth: number): number {
  if (available === 0 || layoutWidth === 0) return 1
  return Math.max(MIN_PAGE_SCALE, Math.min(1, available / layoutWidth))
}

/**
 * Opens a link clicked in the page inside `frame()`, which the server's link script posts
 * as `manor:open` instead of navigating the frame. The page is untrusted and runs
 * scripts, so the address must be http, https or mailto, come from that frame's own
 * page while the frame has focus and this window holds a fresh user activation (a click
 * or key press inside the frame lends it one; browsers without the API skip that check),
 * and at most one opens per `PAGE_LINK_GAP_MS`. A page alone cannot open anything, nor
 * open a run of links off one click. `last` is the time of the latest open.
 */
export function pageLinkOpener(frame: () => HTMLIFrameElement | null, last: { current: number }, open: (url: string) => void) {
  return (event: MessageEvent) => {
    const current = frame()
    if (current === null || event.source === null || event.source !== wrappedPage(current)) return
    const url = readPageLink(event.data)
    if (url === undefined) return
    if (document.activeElement !== current || navigator.userActivation?.isActive === false) return
    if (event.timeStamp - last.current < PAGE_LINK_GAP_MS) return
    last.current = event.timeStamp
    open(url)
  }
}

/** Opens what `pageLinkOpener` lets through the way a chat link opens: Browser on the Mac, a new tab elsewhere. */
function usePageLinks(frameRef: RefObject<HTMLIFrameElement | null>) {
  const openWebsite = useOpenWebsite()
  const lastOpen = useRef(-Infinity)
  useEffect(() => {
    const receive = pageLinkOpener(() => frameRef.current, lastOpen, (url) => {
      if (openWebsite?.(url) !== true) window.open(url, '_blank', 'noopener,noreferrer')
    })
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [frameRef, openWebsite])
}

/**
 * A delivered HTML page drawn into the thread. A visual answer lays out at the column's
 * own width on the chat background and is as tall as its content; a mockup (`viewport`
 * desktop or phone) lays out at that screen width, scaled to fit, as a framed screen.
 * A page that insists on a wider layout than the column falls back to the mockup way.
 * Zoom, Select and Open in browser sit in its corner on hover, focus and touch.
 */
function DeliveredPage({ file }: { file: DeliveredFile }) {
  const theme = useStageTheme()
  const openWebsite = useOpenWebsite()
  const chatId = useLinkChatId()
  const desktop = desktopFiles() !== undefined
  const picks = usePicksPageContext()
  const [zoomed, setZoomed] = useState(false)
  const src = file.src!
  const mockup = file.viewport !== undefined
  const pageWidth = deliveredPageWidth(file.viewport)
  const browserUrl = deliveredPageUrl(src, theme)
  // A visual answer's wrapper stays clear so the page sits on the chat's own background.
  const frameUrl = deliveredPageUrl(src, theme, { embed: !mockup })
  // Select picks inside the chat's own Browser, which only the Mac has.
  const canSelect = desktop && picks && openWebsite !== null && chatId !== undefined

  const openInBrowser = (select: boolean) => {
    setZoomed(false)
    if (openWebsite?.(browserUrl) === true) {
      // Without a Browser panel of its own the page went to the full Browser.
      if (chatId === undefined || !picks) return
      // Picking stays beside the chat, where the picked context lands in the composer;
      // Open in browser gives the page the whole stage.
      if (select) requestPageSelection(chatId, browserUrl)
      else expandPanel(BROWSER_EXPANDED_KEY, chatId)
      return
    }
    window.open(browserUrl, '_blank', 'noopener,noreferrer')
  }

  return (
    <section aria-label={file.name} className="group/page relative min-w-0">
      <FittedFrame url={frameUrl} title={`Preview of ${file.name}`} theme={theme} pageWidth={pageWidth} framed={mockup} />
      <div
        role="group"
        aria-label={`${file.name} controls`}
        className="pointer-events-none absolute top-2 right-2 flex items-center gap-1 rounded-panel border border-line bg-surface/90 p-1 opacity-0 shadow-pill backdrop-blur-md motion-safe:transition-opacity duration-150 group-hover/page:pointer-events-auto group-hover/page:opacity-100 group-focus-within/page:pointer-events-auto group-focus-within/page:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100"
      >
        <IconButton icon={ZoomInAreaIcon} label="Zoom" onClick={() => setZoomed(true)} />
        {canSelect ? <IconButton icon={CursorAddSelection01Icon} label="Select page context" onClick={() => openInBrowser(true)} /> : null}
        <IconButton icon={Globe02Icon} label="Open in browser" onClick={() => openInBrowser(false)} />
      </div>
      {zoomed ? (
        <ZoomedPage
          name={file.name}
          url={browserUrl}
          pageWidth={pageWidth}
          theme={theme}
          canSelect={canSelect}
          onSelect={() => openInBrowser(true)}
          onOpen={() => openInBrowser(false)}
          onClose={() => setZoomed(false)}
        />
      ) : null}
    </section>
  )
}

/**
 * What each page measured last, by address, so a page that mounts again (its chat opened
 * again, its row scrolled back in) takes its place at once instead of growing into it.
 * In memory only: an address is a signed link.
 */
const measuredPages = new Map<string, { size: PageSize; fixedWidth: number | undefined }>()
const MEASURED_PAGES_LIMIT = 200

function rememberPage(url: string, size: PageSize, fixedWidth: number | undefined): void {
  measuredPages.delete(url)
  measuredPages.set(url, { size, fixedWidth })
  if (measuredPages.size > MEASURED_PAGES_LIMIT) measuredPages.delete(measuredPages.keys().next().value!)
}

/** The width the last frame had to draw in. The next one starts its scale from it, before it is measured. */
let lastFrameWidth = 0

/**
 * The live frame, sized from what the page reports through the server's injected size
 * script (`postMessage` to this window; the sandbox and CSP stay closed). Only messages
 * from this frame's own page count, and every number is clamped, because the page is
 * untrusted. Far off screen the frame unmounts and keeps its last size. A page that would
 * shrink below `MIN_PAGE_SCALE` keeps that scale and scrolls sideways in its box.
 */
function FittedFrame({ url, title, theme, pageWidth, framed }: {
  url: string
  title: string
  theme: PageTheme
  pageWidth: number | undefined
  framed: boolean
}) {
  const reduceMotion = useReducedMotion()
  const boxRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)
  usePageLinks(frameRef)
  const [available, setAvailable] = useState(lastFrameWidth)
  // Live from the first frame: a page in view must not wait for the observer's first
  // report, which takes the frames far off screen down again.
  const [near, setNear] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [size, setSize] = useState(() => measuredPages.get(url)?.size)
  // Sticky: a page with a min-width would otherwise flip between both layouts forever.
  const [fixedWidth, setFixedWidth] = useState(() => measuredPages.get(url)?.fixedWidth)
  const layoutHeight = useRef(0)
  // Kept for the frame's life, so a new `pageWidth` keeps the growth state.
  const [sizer] = useState(() => createPageSizer(setSize))

  useLayoutEffect(() => {
    const box = boxRef.current
    if (box === null) return
    const fit = (width: number) => {
      if (width > 0) lastFrameWidth = width
      setAvailable(width)
    }
    // Before the first paint, so the page is never drawn at another frame's width.
    if (box.clientWidth > 0) fit(box.clientWidth)
    const resize = new ResizeObserver(([entry]) => fit(entry?.contentRect.width ?? box.clientWidth))
    resize.observe(box)
    const intersect = new IntersectionObserver(([entry]) => setNear(entry?.isIntersecting === true), { rootMargin: LIVE_MARGIN })
    intersect.observe(box)
    return () => {
      resize.disconnect()
      intersect.disconnect()
    }
  }, [])

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== wrappedPage(frameRef.current)) return
      const next = readPageSize(event.data)
      if (next === undefined) return
      if (pageWidth === undefined && next.width > next.viewport + 1) setFixedWidth((current) => Math.max(current ?? 0, next.width))
      sizer.receive(next, layoutHeight.current)
    }
    window.addEventListener('message', receive)
    return () => {
      window.removeEventListener('message', receive)
      sizer.dispose()
    }
  }, [pageWidth, sizer])

  // A new address (a theme switch) is a new page; it loads and reports afresh.
  useEffect(() => {
    setLoaded(false)
    sizer.reset()
  }, [url, sizer])

  useEffect(() => {
    if (size !== undefined) rememberPage(url, size, fixedWidth)
  }, [url, size, fixedWidth])

  const layoutWidth = pageWidth ?? fixedWidth ?? available
  const scale = fitScale(available, layoutWidth)
  const drawn = size === undefined ? PAGE_PLACEHOLDER_HEIGHT : Math.min(MAX_DRAWN_PAGE_HEIGHT, Math.max(1, size.height * scale))
  const frameHeight = drawn / scale
  const shownWidth = layoutWidth * scale
  const scrolls = shownWidth > available + 0.5
  useEffect(() => { layoutHeight.current = frameHeight }, [frameHeight])

  return (
    <motion.div
      ref={boxRef}
      className={`relative min-w-0 ${scrolls ? 'overflow-x-auto overflow-y-hidden' : 'overflow-hidden'}`}
      initial={false}
      animate={{ height: drawn }}
      transition={reduceMotion ? { duration: 0 } : DISCLOSURE}
    >
      {available === 0 ? null : (
        <div
          className={`mx-auto h-full overflow-hidden ${framed ? 'rounded-xl border border-line' : ''}`}
          style={{ width: shownWidth }}
        >
          {near ? (
            <iframe
              ref={frameRef}
              src={url}
              title={title}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              onLoad={() => setLoaded(true)}
              className={`block origin-top-left border-0 bg-transparent transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`}
              // A frame whose colour scheme differs from its page paints an opaque plate,
              // so the empty start document stays light and the loaded page gets the stage's.
              style={{ width: layoutWidth, height: frameHeight, transform: `scale(${scale})`, colorScheme: loaded ? theme : 'light' }}
            />
          ) : null}
        </div>
      )}
    </motion.div>
  )
}

/**
 * The page over the whole window with 50–200% zoom; Select and Open in browser hand it
 * to Browser. A mockup keeps its screen width, so a phone design stays a phone layout.
 */
function ZoomedPage({ name, url, pageWidth, theme, canSelect, onSelect, onOpen, onClose }: {
  name: string
  url: string
  pageWidth: number | undefined
  theme: PageTheme
  canSelect: boolean
  onSelect: () => void
  onOpen: () => void
  onClose: () => void
}) {
  const [step, setStep] = useState(ZOOM_STEPS.indexOf(1))
  const [loaded, setLoaded] = useState(false)
  const frameRef = useRef<HTMLIFrameElement>(null)
  usePageLinks(frameRef)
  const zoom = ZOOM_STEPS[step]!
  return (
    <Dialog label={`${name}, zoomed`} trapFocus onClose={onClose} inset="wide" scrimClassName="grid place-items-center" className="flex h-full max-h-[calc(100dvh-8rem)] max-w-[1400px] flex-col overflow-hidden shadow-popover">
      <div className="flex min-w-0 flex-none items-center gap-1 border-b border-line py-1 pr-1 pl-3">
        <MiddleCut text={name} className="flex-1 text-[13px] text-text" />
        <IconButton icon={MinusSignIcon} label="Zoom out" disabled={step === 0} onClick={() => setStep(step - 1)} />
        <button
          type="button"
          aria-label="Reset zoom"
          className="h-8 min-w-12 cursor-pointer rounded-button border-0 bg-transparent px-1.5 text-[12px] text-muted tabular-nums [font:inherit] hover:bg-icon-fill hover:text-text"
          onClick={() => setStep(ZOOM_STEPS.indexOf(1))}
        >
          {Math.round(zoom * 100)}%
        </button>
        <IconButton icon={PlusSignIcon} label="Zoom in" disabled={step === ZOOM_STEPS.length - 1} onClick={() => setStep(step + 1)} />
        <span className="mx-1 h-4 w-px bg-line" aria-hidden />
        {canSelect ? <IconButton icon={CursorAddSelection01Icon} label="Select page context" onClick={onSelect} /> : null}
        <IconButton icon={Globe02Icon} label="Open in browser" onClick={onOpen} />
        <IconButton icon={Cancel01Icon} label="Close" onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain p-6 [container-type:size]">
        <div className="h-[100cqh] w-[100cqw]" style={{ zoom }}>
          <iframe
            ref={frameRef}
            src={url}
            title={`Zoomed preview of ${name}`}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            onLoad={() => setLoaded(true)}
            className="mx-auto block h-full w-full border-0 bg-transparent"
            style={{ colorScheme: loaded ? theme : 'light', ...(pageWidth === undefined ? {} : { width: pageWidth }) }}
          />
        </div>
      </div>
    </Dialog>
  )
}
