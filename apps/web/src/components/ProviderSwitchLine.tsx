import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight02Icon } from '@hugeicons/core-free-icons'
import { WAVE, wavePath, type ProviderSwitch, type SwitchEnd } from '@manor/client-runtime/provider-switches'
import { Icon } from './Icon'
import { ProviderMark } from './ProviderMark'

/** The line above the first turn on another provider: the model before, the model now. */
export function ProviderSwitchLine({ from, to }: ProviderSwitch) {
  return (
    <div role="separator" aria-label={`Switched from ${from.label} to ${to.label}`} className="flex min-w-0 items-center gap-5 text-label">
      <Wave />
      <span className="flex min-w-0 items-center gap-2.5 text-muted">
        <ModelName {...from} />
        <Icon icon={ArrowRight02Icon} size={12} className="flex-none" />
        <span className="flex min-w-0 text-text"><ModelName {...to} /></span>
      </span>
      <Wave />
    </div>
  )
}

function ModelName({ driver, label }: SwitchEnd) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <ProviderMark driver={driver} size={14} centred />
      <span className="truncate">{label}</span>
    </span>
  )
}

/** Drawn to its measured width, so it ends on a whole wave. Two waves stay when the names are long. */
function Wave() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const node = ref.current
    if (node === null) return undefined
    const measure = () => setWidth(node.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return (
    <div ref={ref} className="min-w-10 flex-1 overflow-hidden text-wave">
      <svg aria-hidden className="block" width={width} height={WAVE.height} fill="none">
        <path d={wavePath(width)} stroke="currentColor" strokeWidth={WAVE.stroke} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  )
}
