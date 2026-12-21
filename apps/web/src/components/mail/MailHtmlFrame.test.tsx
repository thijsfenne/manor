// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MailMessage } from '@manor/contracts'
import { ExternalLinkProvider } from '../ExternalLink'
import { MailHtmlFrame } from './MailHtmlFrame'
import { MailReader } from './MailReader'

let host: HTMLDivElement
let root: Root
let open: ReturnType<typeof vi.fn>

const render = (element: ReactElement) => act(() => root.render(element))
const found = () => host.querySelector<HTMLIFrameElement>('iframe[title="Mail content"]')
const frame = () => {
  const element = found()
  if (element === null) throw new Error('no mail frame on the page')
  return element
}

/** jsdom leaves srcdoc on about:blank. Model a parsed document without firing load. */
const parsed = (body: string) => {
  const doc = frame().contentDocument!
  Object.defineProperty(doc, 'URL', { value: 'about:srcdoc' })
  Object.defineProperty(doc, 'readyState', { value: 'interactive' })
  doc.body.innerHTML = body
  return doc
}

const nextFrame = () => act(() => vi.advanceTimersToNextFrame())

const showMail = (body: string) => {
  const doc = parsed(body)
  nextFrame()
  return doc
}

/** False when a listener cancelled the event, as `dispatchEvent` answers. */
const click = (target: Element) => target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
const keyDown = (target: Element, init: KeyboardEventInit) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  document.documentElement.dataset.theme = 'dark'
  open = vi.fn()
  vi.stubGlobal('open', open)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('MailHtmlFrame', () => {
  it('fits the parsed mail and handles links while an image is still pending', () => {
    const onFail = vi.fn()
    const html = '<a href="https://example.com/order">Order</a><img src="https://example.com/logo.png">'
    render(<MailHtmlFrame html={html} later={false} paper={false} onFail={onFail} />)
    // The initial about:blank document must never trigger the plain text fallback.
    nextFrame()
    expect(onFail).not.toHaveBeenCalled()
    const doc = parsed(html)
    const box = vi.spyOn(doc.documentElement, 'getBoundingClientRect')
    box.mockReturnValue(new DOMRect(0, 0, 500, 360.8))
    nextFrame()
    expect(doc.images[0]?.complete).toBe(false)
    expect(frame().style.height).toBe('361px')
    expect(click(doc.links[0]!)).toBe(false)
    expect(open).toHaveBeenCalledTimes(1)

    box.mockReturnValue(new DOMRect(0, 0, 500, 120))
    act(() => { doc.images[0]!.dispatchEvent(new Event('error')) })
    expect(frame().style.height).toBe('120px')
    expect(onFail).not.toHaveBeenCalled()
  })

  it('keeps an image-only mail until the last pending picture fails', () => {
    const onFail = vi.fn()
    const html = '<img src="https://example.com/a"><img src="https://example.com/b">'
    render(<MailHtmlFrame html={html} later={false} paper={false} onFail={onFail} />)
    const doc = parsed(html)
    Object.defineProperty(doc.images[0]!, 'complete', { value: true })
    nextFrame()
    expect(doc.images).toHaveLength(1)
    expect(onFail).not.toHaveBeenCalled()
    act(() => { doc.images[0]!.dispatchEvent(new Event('error')) })
    expect(onFail).toHaveBeenCalledTimes(1)
  })

  it('draws the prepared mail in a frame sandboxed without scripts', () => {
    const onFail = vi.fn()
    render(<MailHtmlFrame html="<p onclick='x()'>Hello there</p><script>alert(1)</script>" later={false} paper={false} onFail={onFail} />)
    const element = frame()
    expect(element.getAttribute('sandbox')).toBe('allow-same-origin')
    const srcDoc = element.getAttribute('srcdoc') ?? ''
    expect(srcDoc).toContain('Hello there')
    expect(srcDoc).toContain(`img-src ${window.location.origin}/media/remote data:`)
    expect(srcDoc).not.toContain('<script')
    expect(srcDoc).not.toContain('onclick')
    expect(element.className).not.toContain('rounded-panel')
    expect(onFail).not.toHaveBeenCalled()
  })

  it('draws a mail as paper when the reader says so, without rounded corners', () => {
    render(<MailHtmlFrame html="<p>Hi</p>" later={false} paper onFail={() => {}} />)
    expect(frame().className).not.toContain('rounded-panel')
    expect(frame().getAttribute('srcdoc')).toContain('color-scheme:light')
  })

  it('asks for the plain text once when nothing visible is left', () => {
    const onFail = vi.fn()
    render(<MailHtmlFrame html="<p> </p><img src='cid:logo'>" later={false} paper={false} onFail={onFail} />)
    render(<MailHtmlFrame html="<p> </p><img src='cid:logo'>" later={false} paper={false} onFail={() => onFail()} />)
    expect(found()).toBeNull()
    expect(onFail).toHaveBeenCalledTimes(1)
  })

  it('asks for the plain text when the parsed frame shows nothing', () => {
    const onFail = vi.fn()
    render(<MailHtmlFrame html="<p>Hi</p>" later={false} paper={false} onFail={onFail} />)
    showMail('<style>p{margin:0}</style>')
    expect(onFail).toHaveBeenCalledTimes(1)
  })

  it('redraws a themed mail when the app theme switches', async () => {
    render(<MailHtmlFrame html="<p>Hi</p>" later={false} paper={false} onFail={() => {}} />)
    expect(frame().getAttribute('srcdoc')).toContain('color-scheme:dark')
    const old = showMail('<a href="https://example.com/">Hi</a>').links[0]!
    // The frame hears of the switch through an observer, which reports a moment later.
    await act(async () => {
      document.documentElement.dataset.theme = 'light'
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(frame().getAttribute('srcdoc')).toContain('color-scheme:light')
    click(old)
    expect(open).not.toHaveBeenCalled()
    const current = showMail('<a href="https://example.com/">Hi</a>')
    click(current.links[0]!)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('opens web and mail links from the page and swallows every other click', () => {
    render(<MailHtmlFrame html="<p>Hi</p>" later={false} paper={false} onFail={() => {}} />)
    const doc = showMail('<a id="web" href="https://example.com/a"><b>web</b></a><a id="dead">dead</a><a id="script" href="javascript:void 0">s</a>')

    const inner = doc.querySelector('b')
    if (inner === null) throw new Error('missing link text')
    expect(click(inner)).toBe(false)
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer')

    open.mockClear()
    const script = doc.getElementById('script')
    if (script === null) throw new Error('missing link')
    expect(click(script)).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })

  it('sends a website to the app link policy on the desktop and mailto still to the Mac', () => {
    const openWebsite = vi.fn(() => true)
    render(<ExternalLinkProvider open={openWebsite}><MailHtmlFrame html="<p>Hi</p>" later={false} paper={false} onFail={() => {}} /></ExternalLinkProvider>)
    const doc = showMail('<a id="web" href="https://example.com/a">web</a><a id="mail" href="mailto:a@example.com">mail</a>')

    click(doc.getElementById('web')!)
    expect(openWebsite).toHaveBeenCalledWith('https://example.com/a', undefined)
    expect(open).not.toHaveBeenCalled()

    click(doc.getElementById('mail')!)
    expect(openWebsite).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith('mailto:a@example.com', '_blank', 'noopener,noreferrer')
  })

  it('offers the link menu on a right click inside the frame and opens the pick', () => {
    const openIn = vi.fn()
    render(
      <ExternalLinkProvider open={() => true} route={{ targets: () => ['system', 'full'], openIn }}>
        <MailHtmlFrame html="<p>Hi</p>" later={false} paper={false} onFail={() => {}} />
      </ExternalLinkProvider>,
    )
    const doc = showMail('<a id="web" href="https://example.com/a">web</a><a id="mail" href="mailto:a@example.com">mail</a>')
    const rightClick = (target: Element) => {
      let claimed = false
      act(() => { claimed = !target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 4, clientY: 6 })) })
      return claimed
    }

    expect(rightClick(doc.getElementById('mail')!)).toBe(false)
    expect(document.querySelector('[role="menu"]')).toBeNull()

    expect(rightClick(doc.getElementById('web')!)).toBe(true)
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    expect(items.map((item) => item.textContent)).toEqual(['Open in default browser', 'Open in Manor browser', 'Copy link'])
    act(() => items[1]!.click())
    expect(openIn).toHaveBeenCalledWith('https://example.com/a', 'full', undefined)
    expect(document.querySelector('[role="menu"]')).toBeNull()
  })

  it('forwards keys typed in the frame to the page window', () => {
    render(<MailHtmlFrame html="<p>Hi</p>" later={false} paper={false} onFail={() => {}} />)
    const doc = showMail('<p>Hi</p>')
    const seen: KeyboardEvent[] = []
    const onKey = (event: KeyboardEvent) => {
      seen.push(event)
      if (event.key === 'j') event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    try {
      expect(keyDown(doc.body, { key: 'j', code: 'KeyJ', shiftKey: true })).toBe(false)
      expect(keyDown(doc.body, { key: 'x', code: 'KeyX' })).toBe(true)
    } finally {
      window.removeEventListener('keydown', onKey)
    }
    expect(seen.map((event) => [event.key, event.code, event.shiftKey])).toEqual([['j', 'KeyJ', true], ['x', 'KeyX', false]])
  })

  it('lets go of the frame document on unmount', () => {
    render(<MailHtmlFrame html="<p>Hi</p>" later={false} paper={false} onFail={() => {}} />)
    const doc = showMail('<a href="https://example.com/a">web</a>')
    const link = doc.querySelector('a')
    if (link === null) throw new Error('missing link')
    render(<div />)
    click(link)
    expect(open).not.toHaveBeenCalled()
  })
})

describe('MailReader', () => {
  const from = { name: 'Sender', address: 'sender@example.com' }
  const message = (id: string, html: string): MailMessage =>
    ({ id, from, to: [], cc: [], at: 1, text: html, html, truncated: false, attachments: [], mine: false })
  const reader = (...messages: MailMessage[]) => render(
    <MailReader card={{ threadId: 't', subject: 'Hi', from, at: 1, unread: false, messageCount: messages.length }}
      thread={{ threadId: 't', subject: 'Hi', messages, reply: { to: from.address, cc: '', subject: 'Re: Hi' } }}
      error={undefined} listed={1} tab="reply" query="" triage={null} unlabelled={0} projects={[]} split={false}
      onReply={() => {}} onForward={() => {}} onAdd={() => {}} onArchive={() => {}} onLink={() => {}} />)
  const pane = () => host.querySelector('.overflow-y-auto')

  it('puts a thread with one coloured mail on paper and draws every frame light', () => {
    reader(message('1', "<p style='color: navy'>First</p>"), message('2', '<p>Second</p>'))
    expect(pane()?.classList.contains('mail-paper')).toBe(true)
    act(() => { host.querySelector<HTMLButtonElement>('article button[aria-expanded="false"]')?.click() })
    const frames = [...host.querySelectorAll('iframe[title="Mail content"]')]
    expect(frames).toHaveLength(2)
    for (const element of frames) expect(element.getAttribute('srcdoc')).toContain('color-scheme:light')
  })

  it('leaves a thread without colours in the app theme', () => {
    reader(message('1', '<p>First</p>'), message('2', '<p>Second</p>'))
    expect(pane()?.classList.contains('mail-paper')).toBe(false)
    expect(frame().getAttribute('srcdoc')).toContain('color-scheme:dark')
  })
})
