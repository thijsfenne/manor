import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { serverFile } from './serverRoot.js'

/**
 * The `?view=1` page a delivered HTML file is drawn from: the wrapper, its policy and the
 * prelude put into the persona's document. Apart from the server, so a client's test page
 * can build the very same wrapper; it needs only node builtins and `serverRoot`.
 */

/**
 * A delivered HTML page viewed with `?view=1`. The response is a fixed wrapper with no
 * scripts of its own; the persona's page runs inside it as a `srcdoc` frame, which
 * inherits this policy. Its inline scripts run, so a mockup's toggles work, but only in
 * a sandbox without `allow-same-origin` (no Manor cookies, storage or DOM), with nothing
 * to load or send, no forms or popups, and `frame-src 'none'`, which refuses every
 * navigation of the inner frame: a link or `location` cannot carry it to the network or
 * to Manor's own server. WebRTC is the one known gap: Chromium ignores CSP `webrtc`, so
 * a page that means to can still send STUN or TURN traffic (accepted 2026-10-08).
 * The wrapper itself cannot be navigated by the inner page, and
 * it has no script that could, so this holds in the chat, a browser tab and the Mac's
 * Browser panel alike. The theme prelude and size reporter `injectManorPrelude` adds to the
 * persona's document need nothing beyond this policy: the font travels as a `data:` URL
 * and the reporters only post messages to the parent.
 */
export const HTML_VIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  'sandbox allow-scripts',
].join('; ')

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export type ViewTheme = 'light' | 'dark'

/** Manor's design tokens per colour mode, exposed to a delivered page as `--manor-*` variables. */
const VIEW_THEMES = {
  dark: {
    bg: '#0f1011', surface: '#191a1b', raised: '#191a1b', text: '#f7f8f8', muted: '#8a8f98', dim: '#62666d',
    line: 'rgb(255 255 255 / 8%)', ok: '#10b981', warn: '#f2c94c', danger: '#eb5757', info: '#4a9eff',
    'chart-1': '#d97757', 'chart-2': '#4a9eff', 'chart-3': '#10b981', 'chart-4': '#a78bfa', 'chart-5': '#f2c94c',
  },
  light: {
    bg: '#ffffff', surface: '#eef0f3', raised: '#ffffff', text: '#16181b', muted: '#565b66', dim: '#616773',
    line: 'rgb(0 0 0 / 11%)', ok: '#056b4b', warn: '#8a5d00', danger: '#b02c24', info: '#1155cc',
    'chart-1': '#c4623f', 'chart-2': '#1155cc', 'chart-3': '#056b4b', 'chart-4': '#7c5cd6', 'chart-5': '#b58800',
  },
} as const satisfies Record<ViewTheme, Record<string, string>>

const BASE_CSS =
  ':root{--manor-radius:12px;--manor-radius-sm:8px;' +
  "--manor-font:'Geist Variable','SF Pro Rounded',ui-rounded,system-ui,-apple-system,sans-serif;" +
  '--manor-mono:ui-monospace,SFMono-Regular,Menlo,monospace}' +
  ':where(html){background:transparent;color:var(--manor-text);font:15px/1.5 var(--manor-font);-webkit-font-smoothing:antialiased;scrollbar-width:none}' +
  ':where(html)::-webkit-scrollbar,:where(body)::-webkit-scrollbar{display:none}' +
  ':where(body){margin:0}' +
  ':where(code,kbd,pre,samp){font-family:var(--manor-mono)}' +
  ':where(b,strong,th,h1,h2,h3,h4,h5,h6){font-weight:500}' +
  // With `HOVER_BY_TAP` the whole page answers a tap, and would flash grey under each one.
  '@media (hover:none){:where(html){-webkit-tap-highlight-color:transparent}}'

/**
 * Reports the page's size to the chat, which sizes its frame to it. Posts only when the
 * height, scroll width or viewport width changed; the viewport alone changes when a page
 * with a `min-width` keeps its size as the frame narrows, and the chat scales on that.
 * DOM changes and finished transitions or animations are checked once a frame too,
 * since a chart that only widens resizes neither observed box. Height is the root's box or the body's content extent, whichever
 * is taller: absolutely positioned content adds nothing to the box, and the root's own
 * scroll height never drops below the frame, so the frame could not shrink back.
 */
const SIZE_REPORTER =
  '(function(){if(window.top===window)return;var d=document.documentElement,h=-1,w=-1,v=-1,p=0,o=new ResizeObserver(s);' +
  'function s(){var y=document.body,a=Math.ceil(Math.max(d.getBoundingClientRect().height,y?y.getBoundingClientRect().top+window.scrollY+y.scrollHeight:0)),b=d.scrollWidth,c=d.clientWidth;' +
  'if(a===h&&b===w&&c===v)return;h=a;w=b;v=c;window.top.postMessage({type:"manor:size",height:a,width:b,viewport:c},"*")}' +
  'function q(){if(!p)p=requestAnimationFrame(function(){p=0;s()})}' +
  'o.observe(d);new MutationObserver(q).observe(d,{subtree:true,childList:true,attributes:true,characterData:true});' +
  'document.addEventListener("DOMContentLoaded",function(){o.observe(document.body);s()});' +
  'addEventListener("transitionend",q,true);addEventListener("animationend",q,true);' +
  'window.addEventListener("load",s)})()'

/**
 * Hands Escape and the left and right arrows to the app around the page: a viewer over
 * the page closes or steps on them, and a key pressed inside the sandboxed frame never
 * reaches it otherwise. A key the page handled itself, and an arrow in a field, stay the page's;
 * the report waits until every handler of the page has had the key.
 */
const KEY_REPORTER =
  '(function(){if(window.top===window)return;addEventListener("keydown",function(e){var k=e.key,t=e.target;' +
  'if(k!=="Escape"&&k!=="ArrowLeft"&&k!=="ArrowRight")return;' +
  'if(k!=="Escape"&&t&&t.closest&&t.closest("input,textarea,select,[contenteditable]"))return;' +
  'setTimeout(function(){if(!e.defaultPrevented)window.top.postMessage({type:"manor:key",key:k},"*")})})})()'

/**
 * Keeps a clicked link from navigating the frame, which the policy refuses and leaves
 * blank. An absolute http, https or mailto address goes to the app around the page as
 * `manor:open`, which opens it the way a chat link opens (the chat preview does; a
 * wrapper on its own has no listener, so there the click does nothing). `#id` moves
 * within the page, and a `javascript:` link and a link the page handled itself stay the
 * page's; anything else does nothing.
 */
const LINK_REPORTER =
  '(function(){if(window.top===window)return;addEventListener("click",function(e){var t=e.target,a=t&&t.closest?t.closest("a[href],area[href]"):null;' +
  'if(!a||e.defaultPrevented)return;var r=a.getAttribute("href").trim(),u;if(/^javascript:/i.test(r))return;e.preventDefault();' +
  'if(r.charAt(0)==="#"){location.hash=r;return}try{u=new URL(r)}catch(x){return}' +
  'if(/^(https?|mailto):$/.test(u.protocol))window.top.postMessage({type:"manor:open",url:u.href},"*")})})()'

/**
 * Lets a tap stand in for hover on a touch screen, where a page's `:hover` rules and its
 * `mouseenter` or `mouseover` handlers (a chart's tooltips) would otherwise never run. The
 * phone's engine sends a tap on as mouse events only where it finds something listening
 * for them, and a `mouseenter` handler alone does not count. A listener on the document
 * makes every tap count: the tapped element gets the hover, and the next tap elsewhere
 * takes it away. A screen with a mouse is left alone.
 */
const HOVER_BY_TAP =
  '(function(){if(window.top===window||!matchMedia("(hover:none)").matches)return;document.addEventListener("mousemove",function(){})})()'

let geistFace: string | undefined

/** Geist as an embedded `@font-face`, read once; empty when the package file is missing. */
function geistFontFace(): string {
  if (geistFace !== undefined) return geistFace
  try {
    // A bundle carries the file itself; from source it comes out of the package.
    const bundled = serverFile('assets', 'geist-latin-wght-normal.woff2')
    const file = existsSync(bundled)
      ? bundled
      : createRequire(import.meta.url).resolve('@fontsource-variable/geist/files/geist-latin-wght-normal.woff2')
    geistFace =
      "@font-face{font-family:'Geist Variable';font-style:normal;font-display:block;font-weight:300 900;" +
      `src:url(data:font/woff2;base64,${readFileSync(file).toString('base64')}) format('woff2')}`
  } catch {
    geistFace = ''
  }
  return geistFace
}

function themeStyle(theme: ViewTheme): string {
  const tokens = Object.entries(VIEW_THEMES[theme]).map(([name, value]) => `--manor-${name}:${value}`).join(';')
  return `<style id="manor-theme">${geistFontFace()}:root{color-scheme:${theme};${tokens}}${BASE_CSS}</style><script>${SIZE_REPORTER};${KEY_REPORTER};${LINK_REPORTER};${HOVER_BY_TAP}</script>`
}

/**
 * Puts Manor's theme variables, base styles and its size, key and link reporters into a persona's HTML before
 * it becomes the wrapper's `srcdoc`. They go right after `<head>`, so the page's own rules
 * come later and win; a document without one gets the nearest equivalent.
 */
export function injectManorPrelude(html: string, theme: ViewTheme): string {
  const prelude = themeStyle(theme)
  // Searched with comments blanked out, so a `<head>` mentioned in one is not the head.
  const scan = html.replace(/<!--[\s\S]*?(?:-->|$)/g, (comment) => ' '.repeat(comment.length))
  const after = (tag: RegExp, wrap: boolean) => {
    const match = tag.exec(scan)
    if (match === null) return undefined
    const at = match.index + match[0].length
    return html.slice(0, at) + (wrap ? `<head>${prelude}</head>` : prelude) + html.slice(at)
  }
  // A tag ends at the first `>` outside quoted attribute values.
  const tag = (name: string) => new RegExp(`<${name}(?=[\\s>/])(?:[^>"']|"[^"]*"|'[^']*')*>`, 'i')
  return after(tag('head'), false) ?? after(tag('html'), true) ?? after(/^\s*<!doctype[^>]*>/i, true) ?? `<head>${prelude}</head>${html}`
}

/**
 * The `?view=1` wrapper around a delivered HTML file: the page fills it as a sandboxed
 * `srcdoc` frame, so its document can run scripts but never becomes the navigable page.
 * `embedded` leaves the wrapper transparent for the chat to paint behind it; on its own
 * (a browser tab, the Browser panel) it gets the theme's stage colour instead.
 */
export function htmlViewPage(name: string, bytes: Uint8Array, theme: ViewTheme, embedded: boolean): Buffer {
  const title = escapeHtml(name)
  const background = embedded ? 'transparent' : VIEW_THEMES[theme].bg
  return Buffer.from(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="${theme}"><meta name="manor-view" content="1">` +
    `<title>${title}</title><style>html,body{margin:0;height:100%;overflow:hidden;background:${background}}` +
    'iframe{display:block;width:100%;height:100%;border:0}</style></head><body>' +
    `<iframe sandbox="allow-scripts" title="${title}" srcdoc="${escapeHtml(injectManorPrelude(new TextDecoder().decode(bytes), theme))}"></iframe>` +
    '</body></html>',
  )
}
