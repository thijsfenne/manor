import { useState } from 'react'
import { ConfirmModal } from './Confirm'

/**
 * The question before unsaved text is dropped; `children` says in one line what would go.
 * Render it as a sibling of the dialog it guards, not a child, so its Escape never
 * reaches that dialog's own.
 */
export function DiscardModal({ children, onKeep, onDiscard }: { children: string; onKeep: () => void; onDiscard: () => void }) {
  return (
    <ConfirmModal title="Discard unsaved changes?" confirmLabel="Discard" cancelLabel="Keep editing" onConfirm={onDiscard} onCancel={onKeep}>
      {children}
    </ConfirmModal>
  )
}

/**
 * Escape and the backdrop for a form: they close it at once while it is untouched, and
 * ask first when `changed` text would go. Render `question` beside the dialog.
 */
export function useAskToDiscard(changed: boolean, text: string, onClose: () => void) {
  const [asking, setAsking] = useState(false)
  const leave = () => {
    if (changed) setAsking(true)
    else onClose()
  }
  const question = asking ? <DiscardModal onKeep={() => setAsking(false)} onDiscard={onClose}>{text}</DiscardModal> : null
  return { leave, question }
}
