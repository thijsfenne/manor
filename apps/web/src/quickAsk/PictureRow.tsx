import type { ReactNode } from 'react'
import { ArrowDown01Icon, BrowserIcon, Cancel01Icon, ComputerIcon, CropIcon, Image01Icon, SquareLock02Icon, ViewOffSlashIcon } from '@hugeicons/core-free-icons'
import type { QuickAskOver, QuickAskPicture } from '@manor/contracts'
import { Icon } from '../components/Icon'
import { Button } from '../components/ui/Button'
import { IconButton } from '../components/ui/IconButton'
import { Menu, MenuItem, useMenu } from '../components/ui/Menu'
import type { Notice } from './useQuickAsk'
import { pictureLabel } from './words'

const KINDS: readonly { kind: QuickAskOver['kind']; label: string; icon: typeof BrowserIcon }[] = [
  { kind: 'window', label: 'This window', icon: BrowserIcon },
  { kind: 'screen', label: 'Whole screen', icon: ComputerIcon },
  { kind: 'area', label: 'Select an area…', icon: CropIcon },
]

/** The picture that goes along with the next question, and what else could. */
export function PictureRow({ picture, bot, onPreview, onKind, onRemove }: {
  picture: QuickAskPicture
  bot: string
  onPreview: () => void
  onKind: (kind: QuickAskOver['kind']) => void
  onRemove: () => void
}) {
  const [menu, trigger] = useMenu({ maxHeight: 220, minHeight: 130, minWidth: 230, align: 'start' })
  return (
    <div className="mx-3 mt-3 flex items-center gap-2.5">
      <Thumbnail picture={picture} label="Show the whole picture" className="h-10 w-[60px] rounded-md" onClick={onPreview} />
      <div className="min-w-0 flex-1">
        <button
          ref={trigger}
          type="button"
          className="flex max-w-full cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left text-card font-medium text-text"
          title="Choose what to show"
          aria-haspopup="menu"
          aria-expanded={menu.open}
          onClick={menu.toggle}
        >
          <span className="truncate">{pictureLabel(picture.over)}</span>
          <Icon icon={ArrowDown01Icon} size={14} className="flex-none text-muted" />
        </button>
        <span className="block text-meta text-muted">Goes to {bot} when you press send</span>
      </div>
      <IconButton icon={Cancel01Icon} size={28} label="Remove the picture" title="Ask without a picture" className="rounded-full" onClick={onRemove} />
      <Menu menu={menu} label="What to show" origin="bottom-left">
        {KINDS.map(({ kind, label, icon }) => (
          <MenuItem key={kind} icon={icon} role="menuitemradio" checked={picture.over.kind === kind} onClick={() => {
            menu.close(false)
            onKind(kind)
          }}>{label}</MenuItem>
        ))}
      </Menu>
    </div>
  )
}

/** A picture small enough to recognise, and a press on it shows exactly what is sent. */
export function Thumbnail({ picture, label, className, onClick }: { picture: QuickAskPicture; label: string; className: string; onClick: () => void }) {
  return (
    <button type="button" className={`flex-none cursor-zoom-in overflow-hidden border border-line bg-user-bg p-0 ${className}`} title={label} aria-label={label} onClick={onClick}>
      <img src={picture.dataUrl} alt="" draggable={false} className="block size-full object-cover object-top" />
    </button>
  )
}

/** The same place without a picture: why there is none, and what would change that. */
export function NoticeRow({ notice, asked, onOpenSettings }: { notice: Notice; asked: boolean; onOpenSettings: () => void }) {
  switch (notice.kind) {
    case 'no-permission':
      return (
        <Row icon={ViewOffSlashIcon} title="Manor can't see your screen yet" detail={asked ? 'Switch on Manor in System Settings.' : 'Turn on Screen Recording to ask about a window.'}>
          <Button size="compact" onClick={onOpenSettings}>Open settings</Button>
        </Row>
      )
    case 'protected':
      return <Row icon={SquareLock02Icon} title={`No picture of ${notice.app}`} detail="Manor never pictures this app. Change it in Settings." />
    case 'failed':
      return <Row icon={Image01Icon} title="Manor could not take a picture" detail="You can still ask without one." />
  }
}

function Row({ icon, title, detail, children }: { icon: typeof BrowserIcon; title: string; detail: string; children?: ReactNode }) {
  return (
    <div className="mx-3 mt-3 flex items-center gap-2.5" role="status">
      <span className="grid h-10 w-10 flex-none place-items-center text-muted"><Icon icon={icon} size={18} /></span>
      <div className="min-w-0 flex-1">
        <span className="block truncate text-card font-medium">{title}</span>
        <span className="block text-meta text-muted">{detail}</span>
      </div>
      {children}
    </div>
  )
}
