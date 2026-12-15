import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { $addUpdateTag, $getSelection, $isRangeSelection, COMMAND_PRIORITY_HIGH, HISTORY_PUSH_TAG, KEY_DOWN_COMMAND } from 'lexical'
import { useLayoutEffect, useRef } from 'react'
import { useStableCallback } from '../useStableCallback'
import { acceptsPrompt } from '../useContextSuggestion'

/** Outside the editable so the suggestion cannot wrap a line, be copied or be sent. */
export function PromptSuggestion({ draft, suffix, dense }: { draft: string; suffix: string; dense: boolean }) {
  const [editor] = useLexicalComposerContext()
  const ref = useRef<HTMLSpanElement>(null)
  const current = useStableCallback(() => ({ draft, suffix }))
  const refresh = useRef<() => void>()
  useLayoutEffect(() => {
    const root = editor.getRootElement()
    const ghost = ref.current
    const box = root?.parentElement
    if (!root || !ghost || !box) return
    let composing = editor.isComposing()
    const caret = () => {
      const selection = document.getSelection()
      if (composing || editor.isComposing() || document.activeElement !== root ||
          !selection?.isCollapsed || !selection.rangeCount || !root.contains(selection.anchorNode) ||
          root.textContent !== current().draft || root.querySelector('[data-composer-mention-pill]')) return null
      const range = selection.getRangeAt(0)
      const tail = range.cloneRange()
      tail.setEnd(root, root.childNodes.length)
      return tail.toString() === '' ? range : null
    }
    const position = () => {
      ghost.style.visibility = 'hidden'
      ghost.style.left = '0px'
      const placeholder = box.querySelector<HTMLElement>('[data-composer-placeholder]')
      if (placeholder) placeholder.style.visibility = ''
      if (composing || editor.isComposing()) return
      const bounds = box.getBoundingClientRect()
      const field = root.getBoundingClientRect()
      const style = getComputedStyle(root)
      // Empty Lexical paragraphs have no text range. Use the same inset as the placeholder.
      const point = !current().draft && !root.textContent
        ? new DOMRect(field.left + parseFloat(style.paddingLeft), field.top + parseFloat(style.paddingTop), 0, parseFloat(style.lineHeight))
        : caret()?.getBoundingClientRect()
      if (!point?.height) return
      const right = field.right - parseFloat(style.paddingRight)
      // Show only a complete suffix. Clipping would let Right accept unseen words.
      if (point.left + ghost.scrollWidth > right || point.top < Math.max(bounds.top, field.top) ||
          point.bottom > Math.min(bounds.bottom, field.bottom)) return
      ghost.style.left = `${point.left - bounds.left}px`
      ghost.style.top = `${point.top + point.height / 2 - bounds.top + box.scrollTop}px`
      if (placeholder) placeholder.style.visibility = 'hidden'
      ghost.style.visibility = 'visible'
    }
    const start = () => { composing = true; position() }
    const end = () => { composing = false; position() }
    const unregister = editor.registerCommand(KEY_DOWN_COMMAND, event => {
      if (!acceptsPrompt(event) || ghost.style.visibility !== 'visible' || !caret()) return false
      const selection = $getSelection()
      if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
      event.preventDefault()
      $addUpdateTag(HISTORY_PUSH_TAG)
      selection.insertText(current().suffix)
      return true
    }, COMMAND_PRIORITY_HIGH)
    const resize = new ResizeObserver(position)
    resize.observe(root)
    resize.observe(box)
    resize.observe(ghost)
    const controller = new AbortController()
    const { signal } = controller
    document.addEventListener('selectionchange', position, { signal })
    root.addEventListener('blur', position, { signal })
    root.addEventListener('focus', position, { signal })
    root.addEventListener('compositionstart', start, { signal })
    root.addEventListener('compositionend', end, { signal })
    box.addEventListener('scroll', position, { capture: true, signal })
    refresh.current = position
    return () => {
      refresh.current = undefined
      const placeholder = box.querySelector<HTMLElement>('[data-composer-placeholder]')
      if (placeholder) placeholder.style.visibility = ''
      unregister()
      resize.disconnect()
      controller.abort()
    }
  }, [editor, current])
  useLayoutEffect(() => refresh.current?.(), [draft, suffix])

  return <span ref={ref} aria-hidden="true"
    className={`pointer-events-none absolute left-0 top-0 max-w-full -translate-y-1/2 select-none overflow-hidden whitespace-pre text-muted ${dense ? 'text-[14px] leading-normal' : 'text-[15px] leading-6'}`}
    style={{ visibility: 'hidden' }}>{suffix}</span>
}
