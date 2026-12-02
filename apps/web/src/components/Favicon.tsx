import { Globe02Icon } from '@hugeicons/core-free-icons'
import { faviconSource } from '@manor/contracts'
import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { Icon } from './Icon'

/**
 * A site's icon, fetched by the Mac (`faviconSource`) so the page CSP stays closed. It
 * holds its square while loading, and a site without one, or a link the proxy will not
 * fetch, shows the fallback glyph (a neutral globe unless the caller names another) in
 * the caller's text colour.
 */
export function Favicon({ href, className, fallback = Globe02Icon }: {
  href: string | undefined
  className: string
  fallback?: ComponentProps<typeof Icon>['icon']
}) {
  const source = faviconSource(href)
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading')
  // A streamed reply remounts as the finished one; a cached icon must not blink out for a frame.
  const image = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    if (image.current?.complete === true && image.current.naturalWidth > 0) setState('loaded')
  }, [])
  if (source === undefined || state === 'failed') {
    return <Icon icon={fallback} size="1em" strokeWidth={1.8} aria-hidden className={className} />
  }
  return (
    <img
      ref={image}
      src={source}
      alt=""
      aria-hidden
      draggable={false}
      onLoad={() => setState('loaded')}
      onError={() => setState('failed')}
      className={`${className} rounded-[3px] object-contain ${state === 'loaded' ? '' : 'opacity-0'}`}
    />
  )
}
