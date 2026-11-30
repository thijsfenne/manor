import { Download04Icon, MoreVerticalIcon, ViewIcon } from '@hugeicons/core-free-icons'
import type { DmFile, MailMessage } from '@manor/contracts'
import { lazy, Suspense, useMemo, useState } from 'react'
import { saveDmFile } from '../../dmFileActions'
import { mailAttachmentFiles, mailAttachmentSize } from '../../mail'
import { FileMark } from '../fileMark'
import { MiddleCut } from '../MiddleCut'
import { IconButton } from '../ui/IconButton'
import { Menu, MenuItem, useMenu } from '../ui/Menu'

// The viewer brings the PDF reader with it, which a mail that is only read must not pay for.
const FileViewer = lazy(() => import('../agents/FileViewer').then((module) => ({ default: module.FileViewer })))

/**
 * A message's attachments as cards under it. A card opens its file in the DM Files viewer,
 * which steps through this message's files; its menu also downloads. The bytes come from
 * the mailbox on each open, through the link the host signed for this thread.
 */
export function MailAttachments({ message }: { message: MailMessage }) {
  const files = useMemo(() => mailAttachmentFiles(message), [message])
  const [viewing, setViewing] = useState<number | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const download = async (file: DmFile) => {
    setProblem(null)
    setProblem(await saveDmFile(file))
  }
  return (
    <section aria-label="Attachments" className="mt-5">
      <h3 className="m-0 mb-2 text-[13px] font-medium text-text">{`${files.length} ${files.length === 1 ? 'attachment' : 'attachments'}`}</h3>
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        {files.map((file, place) => (
          <AttachmentCard key={file.id} file={file} onOpen={() => setViewing(place)} onDownload={() => void download(file)} />
        ))}
      </ul>
      {problem === null ? null : <p role="alert" className="m-0 mt-2 text-[12px] text-warn">{problem}</p>}
      {viewing === null ? null : (
        <Suspense fallback={null}>
          <FileViewer files={files} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} markThumbs />
        </Suspense>
      )}
    </section>
  )
}

function AttachmentCard({ file, onOpen, onDownload }: { file: DmFile; onOpen: () => void; onDownload: () => void }) {
  const [menu, trigger] = useMenu({ maxHeight: 160, minHeight: 96, minWidth: 176 })
  return (
    <li
      className="flex w-60 max-w-full min-w-0 items-center rounded-xl border border-line bg-composer-tray pr-1.5 hover:bg-surface-2 has-[:focus-visible]:bg-surface-2 data-[open]:bg-surface-2"
      data-open={menu.open || undefined}
    >
      <button
        type="button"
        title={file.name}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 self-stretch rounded-xl border-0 bg-transparent py-2.5 pr-1 pl-3 text-left [font:inherit] outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
        onClick={onOpen}
      >
        <FileMark path={file.name} size={24} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <MiddleCut text={file.name} className="text-[13px] text-text" />
          <span className="text-[12px] tabular-nums text-dim">{mailAttachmentSize(file.size / 1024)}</span>
        </span>
      </button>
      <IconButton
        ref={trigger}
        icon={MoreVerticalIcon}
        label={`Actions for ${file.name}`}
        size={28}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={menu.toggle}
      />
      <Menu menu={menu} label={`Actions for ${file.name}`}>
        {/* Focus goes back to the trigger first, so the viewer hands it back there on close. */}
        <MenuItem icon={ViewIcon} onClick={() => { menu.close(); onOpen() }}>Open</MenuItem>
        <MenuItem icon={Download04Icon} disabled={file.src === undefined} onClick={() => { menu.close(); onDownload() }}>Download</MenuItem>
      </Menu>
    </li>
  )
}
