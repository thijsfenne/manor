import { Copy01Icon, Folder01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { useLayoutEffect, useRef, useState } from 'react'
import { middlePath, tildePath } from '../../pathLabel'
import { useCopied } from '../../useCopied'
import { Icon } from '../Icon'
import { IconButton } from '../ui/IconButton'

/**
 * A folder's path as a read-only field: the home folder as `~`, cut in the middle only
 * when the field is too narrow for all of it, with the whole path on hover, for a screen
 * reader and on the copy button. Null is a folder Manor could not open.
 */
export function PathField({ path }: { path: string | null }) {
  return (
    // A wash of the text colour, not the field token: that one sits two steps from the
    // page in the light theme and the field would not read as a surface of its own.
    <div className="flex h-8 min-w-0 flex-[1_1_240px] items-center gap-2 rounded-lg bg-[color-mix(in_srgb,var(--color-text)_5%,transparent)] pr-0.5 pl-2.5">
      <Icon icon={Folder01Icon} size={15} className="flex-none text-muted" />
      {path === null ? <span className="text-label text-dim">Not available</span> : (
        <>
          <PathText path={path} />
          <CopyPath path={path} />
        </>
      )}
    </div>
  )
}

function CopyPath({ path }: { path: string }) {
  const [copied, copy] = useCopied(path)
  return (
    <IconButton
      icon={copied ? Tick02Icon : Copy01Icon}
      iconSize={14}
      size={28}
      swapKey={copied ? 'copied' : 'copy'}
      label={copied ? 'Copied' : 'Copy full path'}
      onClick={() => void copy()}
    />
  )
}

/**
 * The path, as long as the field has room for. The room is counted in characters: the
 * font is monospace, so the box's width over one character's width is how many fit. Until
 * that is measured the path is whole and the box clips it.
 */
function PathText({ path }: { path: string }) {
  const box = useRef<HTMLElement>(null)
  const unit = useRef<HTMLSpanElement>(null)
  const [room, setRoom] = useState<number | null>(null)

  useLayoutEffect(() => {
    const element = box.current
    const one = unit.current
    if (element === null || one === null || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const width = one.getBoundingClientRect().width
      setRoom(width > 0 ? Math.floor(element.clientWidth / width) : null)
    }
    measure()
    // The unit is watched too: a font that loads late changes it without resizing the box.
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    observer.observe(one)
    return () => observer.disconnect()
  }, [])

  const label = tildePath(path)
  return (
    <code ref={box} className="relative min-w-0 flex-1 truncate font-mono text-label text-text" title={path}>
      <span aria-hidden="true">{room === null ? label : middlePath(label, room)}</span>
      <span className="sr-only">{path}</span>
      <span ref={unit} aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 w-[1ch]" />
    </code>
  )
}
