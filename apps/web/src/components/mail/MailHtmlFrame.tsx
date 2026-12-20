import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { isWebsiteUrl, useLinkMenu, useOpenWebsite } from '../ExternalLink'
import { mailBodyBlank, readMailHtml, safeMailHref, type MailHtmlOptions } from './mailHtml'

/** The frame's height before the first measurement, small so a short mail does not jump. */
const START_HEIGHT = 48

/**
 * One untrusted mail drawn from its own HTML, mounted by the reader per message. The
 * frame is sandboxed without scripts; same origin only lets this page measure it, catch
 * its clicks and right clicks for the app's link policy, and forward its keys. `paper` is the thread's decision, which the reader
 * takes once for all its messages. `onFail` asks the reader for the plain text instead.
 */
export function MailHtmlFrame({ html, later, paper, onFail }: { html: string; later: boolean; paper: boolean; onFail: () => void }) {
  const theme = usePageTheme()
  const prepared = useMemo(() => prepare(html, later, paper, theme), [html, later, paper, theme])
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(START_HEIGHT)
  const fail = useOnce(html, onFail)
  const unusable = prepared === undefined || prepared.empty
  const openWebsite = useOpenWebsite()
  const linkMenu = useLinkMenu()
  // The frame's listeners outlive a render, so they reach the newest link handlers through here.
  const links = useRef<FrameLinks>({ open: () => {}, menu: () => false })
  links.current = {
    // A website takes the app's link policy; mailto and anything it leaves go to the Mac.
    open: (href) => {
      if (!isWebsiteUrl(href) || openWebsite?.(href) !== true) window.open(href, '_blank', 'noopener,noreferrer')
    },
    // The frame reports its own coordinates; the menu lives on this page.
    menu: (href, x, y) => {
      const box = frame.current?.getBoundingClientRect()
      return box !== undefined && linkMenu.show(href, box.left + x, box.top + y)
    },
  }

  useEffect(() => {
    if (unusable) fail()
  }, [unusable, fail])

  // A fresh frame starts on about:blank. Wait only for its srcdoc to be parsed,
  // since the frame's load event also waits for every remote picture.
  const srcDoc = unusable ? undefined : prepared.srcDoc
  useLayoutEffect(() => {
    const element = frame.current
    if (element === null) return
    let detach: (() => void) | undefined
    const connect = () => {
      const doc = element.contentDocument
      if (doc === null) return fail()
      if (doc.URL === 'about:blank' || doc.readyState === 'loading') {
        pending = requestAnimationFrame(connect)
        return
      }
      detach = attach(doc, setHeight, fail, links)
    }
    let pending = requestAnimationFrame(connect)
    return () => {
      cancelAnimationFrame(pending)
      detach?.()
    }
  }, [srcDoc, fail])

  if (unusable) return null

  return (
    <>
      <iframe
        key={srcDoc}
        ref={frame}
        title="Mail content"
        sandbox="allow-same-origin"
        srcDoc={srcDoc}
        style={{ height }}
        className="block w-full border-0"
      />
      {linkMenu.menu}
    </>
  )
}

interface FrameLinks {
  open: (href: string) => void
  /** Whether the right click was claimed for the link menu. */
  menu: (href: string, x: number, y: number) => boolean
}

function prepare(html: string, later: boolean, paper: boolean, theme: MailHtmlOptions['theme']) {
  try {
    return readMailHtml(html, { origin: window.location.origin, later, paper, theme })
  } catch {
    return undefined
  }
}

/**
 * Wires a parsed frame document to the page: height, failed pictures, links and keys.
 * `onBlank` fires when the failed pictures were all the mail had to show. Returns the
 * cleanup for when the frame is replaced or unmounted.
 */
function attach(doc: Document, setHeight: (height: number) => void, onBlank: () => void, links: { current: FrameLinks }) {
  // The root's own box, not its scroll height: that one never reports less than the frame, so a mail could not shrink back.
  const measure = () => setHeight(Math.ceil(doc.documentElement.getBoundingClientRect().height))

  // Capturing, because load and error of a picture do not bubble.
  const onPicture = (event: Event) => {
    if (event.type === 'error' && isElement(event.target) && event.target.localName === 'img') {
      event.target.remove()
      if (mailBodyBlank(doc.body)) onBlank()
    }
    measure()
  }

  const onClick = (event: MouseEvent) => {
    const link = isElement(event.target) ? event.target.closest('a[href], area[href]') : null
    if (link === null) return
    event.preventDefault()
    const href = safeMailHref(link.getAttribute('href'))
    if (href !== undefined && (event.type === 'click' || event.button === 1)) links.current.open(href)
  }

  const onMenu = (event: MouseEvent) => {
    const link = isElement(event.target) ? event.target.closest('a[href], area[href]') : null
    const href = link === null ? undefined : safeMailHref(link.getAttribute('href'))
    if (href !== undefined && links.current.menu(href, event.clientX, event.clientY)) event.preventDefault()
  }

  // The Mail view's key commands listen on this window, which keys typed in the frame never reach.
  const onKey = (event: KeyboardEvent) => {
    const forwarded = new KeyboardEvent('keydown', {
      key: event.key,
      code: event.code,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      repeat: event.repeat,
      bubbles: true,
      cancelable: true,
    })
    if (!window.dispatchEvent(forwarded)) event.preventDefault()
  }

  doc.addEventListener('load', onPicture, true)
  doc.addEventListener('error', onPicture, true)
  doc.addEventListener('click', onClick)
  doc.addEventListener('auxclick', onClick)
  doc.addEventListener('contextmenu', onMenu)
  doc.addEventListener('keydown', onKey)
  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
  resize?.observe(doc.body)
  // A picture that failed before attachment never reaches the listener above.
  for (const picture of [...doc.images]) if (picture.complete && picture.naturalWidth === 0) picture.remove()
  if (mailBodyBlank(doc.body)) onBlank()
  measure()

  return () => {
    doc.removeEventListener('load', onPicture, true)
    doc.removeEventListener('error', onPicture, true)
    doc.removeEventListener('click', onClick)
    doc.removeEventListener('auxclick', onClick)
    doc.removeEventListener('contextmenu', onMenu)
    doc.removeEventListener('keydown', onKey)
    resize?.disconnect()
  }
}

/** Nodes of the frame belong to its own realm, so `instanceof Element` of this page is false for them. */
function isElement(target: EventTarget | null): target is Element {
  return target !== null && 'closest' in target
}

/** `onFail` at most once per mail, however often the effects that call it run. */
function useOnce(html: string, onFail: () => void) {
  const latest = useRef(onFail)
  const failed = useRef<string | undefined>(undefined)
  useEffect(() => {
    latest.current = onFail
  })
  return useMemo(() => () => {
    if (failed.current === html) return
    failed.current = html
    latest.current()
  }, [html])
}

/**
 * The app theme as the frame needs it: the scheme `useTheme` writes on `<html data-theme>`
 * and the computed text and link tokens, which a colour theme from Appearance can change
 * without touching the scheme. Read from the page, never from a second `useTheme`, which
 * would hold a theme of its own.
 */
function usePageTheme() {
  const snapshot = useSyncExternalStore(subscribeTheme, readTheme, readTheme)
  return useMemo(() => {
    const [scheme, text = '', link = ''] = snapshot.split('\n')
    return { scheme: scheme === 'light' ? 'light' : 'dark', text, link } satisfies MailHtmlOptions['theme']
  }, [snapshot])
}

/** Joined into one string so an unrelated page mutation that changes nothing renders nothing. */
function readTheme() {
  const root = document.documentElement
  const tokens = getComputedStyle(root)
  return [
    root.dataset.theme === 'light' ? 'light' : 'dark',
    tokens.getPropertyValue('--color-text').trim(),
    tokens.getPropertyValue('--accent-fg').trim(),
  ].join('\n')
}

/** The scheme and font live on `<html>`, a colour theme's palette in a style element in the head. */
function subscribeTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
  observer.observe(document.head, { childList: true, subtree: true, characterData: true })
  return () => observer.disconnect()
}
