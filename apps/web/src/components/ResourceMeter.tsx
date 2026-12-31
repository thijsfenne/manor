import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight01Icon, CpuIcon } from '@hugeicons/core-free-icons'
import type { MachineShare } from '@manor/contracts'
import { loadLevel, useMachineLoad, type LoadLevel } from '../machineLoad'
import { preloadSettings } from '../preloadScreens'
import { openSettingsAt } from '../settingsIntent'
import { Icon } from './Icon'
import { MachineBreakdownDialog, type BreakdownSort } from './MachineBreakdownDialog'
import { Popover } from './ui/Popover'
import { RailRing } from './ui/RailRing'
import { useDismiss } from './ui/useDismiss'

const STROKE: Record<LoadLevel, string> = { normal: 'stroke-muted', warn: 'stroke-warn-fill', high: 'stroke-danger' }
const BAR: Record<LoadLevel, string> = { normal: 'bg-muted', warn: 'bg-warn-fill', high: 'bg-danger' }
const TEXT: Record<LoadLevel, string> = { normal: 'text-muted', warn: 'text-warn', high: 'text-danger' }

/** Memory is counted in powers of two and disks in powers of ten, as macOS shows them. */
const memoryLabel = ({ used, total }: MachineShare) => `${(used / 2 ** 30).toFixed(1)} of ${String(Math.round(total / 2 ** 30))} GB`
const diskLabel = ({ used, total }: MachineShare) => `${String(Math.round(used / 1e9))} of ${String(Math.round(total / 1e9))} GB`

const reading = (percent: number | undefined | null) => (percent === undefined || percent === null ? 'not measured yet' : `${String(percent)}%`)

/**
 * Memory and CPU of the computer the server runs on, as one item at the foot of the
 * rail, memory the outer ring and CPU the inner one. It shows while one of the two is high,
 * or always when Settings says so; a sheet behind it has the numbers and the disk, and
 * leads to what uses them.
 */
export function ResourceMeter({ always, onOpenChat, chatMark }: {
  always: boolean
  onOpenChat: (chatId: string) => void
  chatMark: (chatId: string) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [details, setDetails] = useState<BreakdownSort | null>(null)
  // An open sheet or dialog stays while the numbers drop.
  const load = useMachineLoad(always || open || details !== null)
  const wrapper = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const close = (refocus: boolean) => {
    setOpen(false)
    if (refocus) trigger.current?.focus({ preventScroll: true })
  }
  useDismiss(open, () => close(false), { within: [wrapper], onEscape: () => close(true), windowBlur: true })
  useEffect(() => {
    if (open) sheet.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
  }, [open])

  if (load === null) return null
  const { memory, cpu, disk } = load
  const label = `Computer load, memory ${reading(memory?.percent)}, CPU ${reading(cpu)}`

  return (
    <div ref={wrapper} className="relative">
      <button
        ref={trigger}
        type="button"
        className={`flex w-10 cursor-pointer flex-col items-center rounded-xl border-0 py-1.5 text-muted ${
          open ? 'bg-surface-2' : 'bg-transparent hover:bg-surface-2'
        }`}
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <RailRing
          percent={memory?.percent ?? 0}
          stroke={STROKE[loadLevel(memory?.percent ?? 0)]}
          inner={{ percent: cpu ?? 0, stroke: STROKE[loadLevel(cpu ?? 0)] }}
        >
          <Icon icon={CpuIcon} size={10} />
        </RailRing>
      </button>
      <Popover
        ref={sheet}
        open={open}
        origin="bottom-left"
        role="dialog"
        aria-label="Computer running Manor"
        // Clear of the rail's edge, the way the account sheet sits.
        className="absolute bottom-0 left-[calc(100%+10px)] z-20 w-[280px] rounded-xl border border-line surface-floating p-1.5 shadow-menu"
      >
        <div className="px-2.5 py-2">
          <LoadRow name="Memory" percent={memory?.percent} detail={memory === null ? 'Not available' : memoryLabel(memory)} />
        </div>
        <div className="px-2.5 py-2">
          <LoadRow name="CPU" percent={cpu ?? undefined} detail={cpu === null ? 'Measuring…' : 'Last 30 seconds'} />
        </div>
        <button
          type="button"
          className="block w-full cursor-pointer rounded-lg border-0 bg-transparent px-2.5 py-2 text-left outline-none hover:bg-surface-2 focus-visible:bg-surface-2"
          title="Open Storage settings"
          onPointerEnter={preloadSettings}
          onClick={() => {
            setOpen(false)
            openSettingsAt('storage')
          }}
        >
          <LoadRow name="Disk" percent={disk?.percent} detail={disk === null ? 'Not available' : diskLabel(disk)} />
        </button>
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border-0 bg-transparent px-2.5 py-2 text-[13px] text-muted outline-none hover:text-text focus-visible:text-text"
          onClick={() => {
            setOpen(false)
            // Sorted by what is fullest, which is what made the user look.
            setDetails((cpu ?? 0) > (memory?.percent ?? 0) ? 'cpu' : 'memory')
          }}
        >
          <span>Memory and CPU details</span>
          <Icon icon={ArrowRight01Icon} size={14} className="opacity-70" />
        </button>
      </Popover>
      {details === null ? null : (
        <MachineBreakdownDialog
          sort={details}
          onSort={setDetails}
          chatMark={chatMark}
          onClose={() => setDetails(null)}
          onOpenChat={(chatId) => {
            setDetails(null)
            onOpenChat(chatId)
          }}
        />
      )}
    </div>
  )
}

function LoadRow({ name, percent, detail }: { name: string; percent: number | undefined; detail: string }) {
  const level = loadLevel(percent ?? 0)
  return (
    <span className="block">
      <span className="flex items-baseline gap-2 text-[14px]">
        <span className="font-medium text-text">{name}</span>
        <span className="ml-auto text-label whitespace-nowrap text-dim tabular-nums">{detail}</span>
        {percent === undefined ? null : <span className={`w-10 text-right tabular-nums ${TEXT[level]}`}>{percent}%</span>}
      </span>
      <span className="mt-2 block h-[5px] rounded-full bg-line">
        <span className={`block h-full rounded-full ${BAR[level]}`} style={{ width: `${String(percent ?? 0)}%` }} />
      </span>
    </span>
  )
}
