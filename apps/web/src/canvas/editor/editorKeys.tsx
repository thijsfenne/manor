import { useEffect, type RefObject } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { IconButton } from '../../components/ui/IconButton'
import { INSTANT } from '../../motion'
import { SHORTCUT_GROUPS, belongsToField, commandFor } from './shortcuts'
import type { EditorSession } from './useEditorSession'

/**
 * The editor's keys while `root` holds the focus, or, for the full screen editor, while
 * nothing else does. A key typed into a field, a list or the words of a layer stays there.
 * Space lends the hand while it is held; Escape runs `onEscapeEmpty` once nothing is left
 * to let go of.
 */
export function useEditorKeys(session: EditorSession, root: RefObject<HTMLElement | null>, { modal, onEscapeEmpty }: { modal: boolean; onEscapeEmpty: () => void }) {
  const { editingText, run, setSpaceHeld, primary } = session
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (editingText !== null) return
      // A zoom key the desktop shell handed on arrives on the window; the focus says where it was typed.
      const target = event.target instanceof Node ? event.target : document.activeElement
      if (belongsToField(target, event.key)) return
      const inside = target instanceof Node && root.current?.contains(target) === true
      if (!inside && !(modal && target === document.body)) return
      if (event.key === ' ') {
        // Space presses a focused button rather than lending the hand.
        if (target instanceof Element && target.closest('button') !== null) return
        setSpaceHeld(true)
        event.preventDefault()
        return
      }
      const command = commandFor(event)
      if (command === null) return
      // Tab moves between siblings only from the canvas with a layer selected; from a control, or
      // with nothing selected (Escape lets go), it moves the focus on.
      const fromCanvas = target === root.current || target === document.body || (target instanceof Element && target.closest('[data-canvas-editor-stage]') !== null)
      if ((command.kind === 'nextSibling' || command.kind === 'previousSibling') && (!fromCanvas || primary === null)) return
      run(command, onEscapeEmpty)
      event.preventDefault()
      event.stopPropagation()
    }
    const up = (event: KeyboardEvent) => {
      if (event.key === ' ') setSpaceHeld(false)
    }
    // A Space let go in another window never reaches this one.
    const blur = () => setSpaceHeld(false)
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', blur)
    }
  }, [editingText, run, setSpaceHeld, primary, root, modal, onEscapeEmpty])

  // The desktop shell keeps Cmd+=, Cmd+- and Cmd+0 for the app's own zoom unless the page
  // claims them: the full screen editor for as long as it is open, the panel while it has the focus.
  useEffect(() => {
    if (modal) return holdZoomKeys()
    const element = root.current
    if (element === null) return
    let release: (() => void) | null = null
    const focusIn = () => {
      release ??= holdZoomKeys()
    }
    const focusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && element.contains(event.relatedTarget)) return
      release?.()
      release = null
    }
    element.addEventListener('focusin', focusIn)
    element.addEventListener('focusout', focusOut)
    return () => {
      element.removeEventListener('focusin', focusIn)
      element.removeEventListener('focusout', focusOut)
      release?.()
    }
  }, [root, modal])
}

/** Editors holding the zoom keys now; the claim stands while any does, so one letting go cannot drop another's. */
let zoomKeyHolders = 0

function holdZoomKeys() {
  zoomKeyHolders += 1
  if (zoomKeyHolders === 1) window.manorDesktop?.claimZoomKeys?.(true)
  let held = true
  return () => {
    if (!held) return
    held = false
    zoomKeyHolders -= 1
    if (zoomKeyHolders === 0) window.manorDesktop?.claimZoomKeys?.(false)
  }
}

/** Every key the editor knows, by group, over the stage; `?` or Escape closes it. */
export function ShortcutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const reduce = useReducedMotion() ?? false
  // The focus goes back where it was, so the editor's keys work again once the sheet closes.
  useEffect(() => {
    if (!open) return
    const before = document.activeElement
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [open])
  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="sheet"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={reduce ? INSTANT : { duration: 0.14 }}
          className="absolute inset-0 z-10 grid place-items-center bg-scrim p-4"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) onClose()
          }}
        >
          <section role="dialog" aria-label="Keyboard shortcuts" className="flex max-h-full w-[min(640px,100%)] flex-col overflow-hidden rounded-xl border border-line bg-raised shadow-popover">
            <header className="flex h-11 shrink-0 items-center justify-between border-b border-line pr-2 pl-4">
              <h2 className="m-0 text-label font-medium text-text">Keyboard shortcuts</h2>
              {/* Focus moves into the sheet, so a key cannot work a control under it. */}
              <IconButton icon={Cancel01Icon} label="Close shortcuts" autoFocus onClick={onClose} />
            </header>
            <div className="grid min-h-0 grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-x-6 gap-y-4 overflow-y-auto p-4">
              {SHORTCUT_GROUPS.map((group) => (
                <div key={group.title} className="flex min-w-0 flex-col gap-1">
                  <h3 className="m-0 mb-1 text-meta font-medium text-dim">{group.title}</h3>
                  {group.items.map((item) => (
                    <div key={item.label} className="flex min-w-0 items-center justify-between gap-3 text-label">
                      <span className="min-w-0 truncate text-muted">{item.label}</span>
                      <span className="flex shrink-0 gap-0.5">
                        {item.keys.map((key, index) => (
                          <kbd key={index} className="grid h-5 min-w-5 place-items-center rounded-[4px] bg-field px-1 font-sans text-meta text-text">{key}</kbd>
                        ))}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </section>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
