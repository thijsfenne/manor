import { useEffect, useRef } from 'react'
import { ArrowDown01Icon, ArrowUp01Icon, Cancel01Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { Icon } from './Icon'
import { IconButton } from './ui/IconButton'

/**
 * The ⌘F bar every surface shares: a chat, a note, a file and a web page. It holds no
 * search of its own; the surface around it finds and counts. Enter steps forward,
 * Shift+Enter back, Escape closes from anywhere in the bar. `summon` changes on every
 * ⌘F, which puts focus back in the field with its text selected.
 *
 * `newestFirst` is the chat's order: forward is older and sits on the up arrow. A
 * document reads top to bottom, so forward is the next match down.
 */
export function FindBar({ label, query, onQuery, status, failed = false, canStep, newestFirst = false, summon, onStep, onClose }: {
  label: string
  query: string
  onQuery(query: string): void
  /** Blank while a count is on its way, never the last query's. */
  status: string
  failed?: boolean
  canStep: boolean
  newestFirst?: boolean
  summon: number
  onStep(forward: boolean): void
  onClose(): void
}) {
  const field = useRef<HTMLInputElement>(null)

  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [summon])

  return (
    <div role="search" aria-label={label}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); onClose() } }}
      className="pointer-events-auto flex w-[min(360px,calc(100%-2rem))] items-center gap-2 rounded-lg border border-line bg-surface-2 py-1 pr-1 pl-3 shadow-popover">
      <Icon icon={Search01Icon} size={14} className="flex-none text-muted" />
      <input ref={field} aria-label={label} placeholder={label} value={query}
        className="min-w-0 flex-1 border-0 bg-transparent p-0 text-label text-text outline-none placeholder:text-dim"
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); onStep(!event.shiftKey) }
        }} />
      <span aria-live="polite" className={`flex-none text-meta tabular-nums ${failed ? 'text-danger' : 'text-muted'}`}>{status}</span>
      <IconButton icon={ArrowUp01Icon} iconSize={14} size={24} label={newestFirst ? 'Older match' : 'Previous match'}
        disabled={!canStep} onClick={() => onStep(newestFirst)} />
      <IconButton icon={ArrowDown01Icon} iconSize={14} size={24} label={newestFirst ? 'Newer match' : 'Next match'}
        disabled={!canStep} onClick={() => onStep(!newestFirst)} />
      <IconButton icon={Cancel01Icon} iconSize={14} size={24} label="Close find" onClick={onClose} />
    </div>
  )
}

/** Where the bar floats: the top right of the surface it searches, over its content. */
export const FIND_BAR_SLOT = 'pointer-events-none absolute top-3 right-4 z-[6] flex justify-end'
