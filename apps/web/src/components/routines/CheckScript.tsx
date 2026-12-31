import { useState } from 'react'
import { ConfirmModal } from '../Confirm'
import { Button } from '../ui/Button'

/**
 * The script itself, to read or remove. There is no editor: the bot wrote it, knows the
 * answers it has to give, and changes it when asked in its chat.
 */
export function CheckScript({ script, onRemove }: { script: string; onRemove: () => void }) {
  const [removing, setRemoving] = useState(false)
  return (
    <>
      <pre className="m-0 max-h-[240px] overflow-auto rounded-xl border border-line bg-surface-2/50 px-3 py-2.5 font-mono text-[13px] leading-relaxed text-text">{script}</pre>
      <Button variant="ghost" size="compact" className="mt-2" onClick={() => setRemoving(true)}>
        Remove check script
      </Button>
      {removing ? (
        <ConfirmModal
          title="Remove the check script?"
          confirmLabel="Remove"
          onConfirm={() => {
            setRemoving(false)
            onRemove()
          }}
          onCancel={() => setRemoving(false)}
        >
          The bot then always starts on schedule, also when nothing is new.
        </ConfirmModal>
      ) : null}
    </>
  )
}
