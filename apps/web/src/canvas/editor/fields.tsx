import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { MinusSignIcon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { IconButton } from '../../components/ui/IconButton'
import { typedHex, typedNumber } from './editorModel'

/** One group of the inspector under its name, with an add or remove control beside the name. */
export function Section({ title, action, children }: { title: string; action?: { kind: 'add' | 'remove'; label: string; onClick: () => void }; children?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-line px-3 py-3" aria-label={title}>
      <div className="flex h-6 items-center justify-between">
        <h3 className={`m-0 text-label font-medium ${children === undefined ? 'text-dim' : 'text-text'}`}>{title}</h3>
        {action === undefined ? null : (
          <IconButton icon={action.kind === 'add' ? PlusSignIcon : MinusSignIcon} iconSize={13} size={24} label={action.label} onClick={action.onClick} />
        )}
      </div>
      {children}
    </section>
  )
}

/** What a field shows when the selected layers hold different values; a typed value goes to all of them. */
export const MIXED = 'Mixed'

export const fieldBox = 'flex h-7 min-w-0 items-center gap-1.5 rounded-md border border-transparent bg-field px-2 text-label text-text focus-within:border-field-focus'

const round = (value: number) => (Math.abs(value - Math.round(value)) < 0.05 ? String(Math.round(value)) : value.toFixed(1))

/**
 * A number the user types or steps with the arrow keys, Shift for ten. A typed value counts
 * on Enter or when the field loses focus; Escape puts the shown value back. `mixed` shows
 * Mixed for layers that differ; the arrows then wait for a typed value.
 */
export function NumberField({ label, prefix, value, onCommit, min, max, suffix, placeholder, disabled = false, mixed = false }: {
  label: string
  /** A letter or icon inside the field, before the number. */
  prefix?: ReactNode
  value: number | null
  onCommit: (value: number) => void
  min?: number
  max?: number
  suffix?: string
  /** Shown for a null value that is not Mixed, such as Auto for a line height the font decides. */
  placeholder?: string
  disabled?: boolean
  mixed?: boolean
}) {
  const shown = value === null || mixed ? '' : round(value)
  const [text, setText] = useState(shown)
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (!focused) setText(shown)
  }, [shown, focused])
  /** Set by Escape, so the blur that follows puts the shown value back instead of taking the typed one. */
  const cancelled = useRef(false)
  const clamp = (number: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, number))
  const commit = (raw: string) => {
    const number = typedNumber(raw)
    if (number === null || round(clamp(number)) === shown) {
      setText(shown)
      return
    }
    onCommit(clamp(number))
  }
  const key = (event: KeyboardEvent<HTMLInputElement>) => {
    // The blur that follows takes the value, or puts it back after Escape.
    if (event.key === 'Enter') event.currentTarget.blur()
    else if (event.key === 'Escape') {
      event.stopPropagation()
      cancelled.current = true
      event.currentTarget.blur()
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      const typed = typedNumber(text)
      if (typed === null && mixed) return
      const step = (event.shiftKey ? 10 : 1) * (event.key === 'ArrowUp' ? 1 : -1)
      const next = clamp((typed ?? value ?? 0) + step)
      setText(round(next))
      onCommit(next)
    }
  }
  return (
    <label className={`${fieldBox} ${disabled ? 'opacity-50' : ''}`}>
      {prefix === undefined ? null : <span className="shrink-0 text-meta text-dim">{prefix}</span>}
      <input
        aria-label={label}
        disabled={disabled}
        value={text}
        {...(mixed ? { placeholder: MIXED } : placeholder === undefined ? {} : { placeholder })}
        inputMode="decimal"
        onChange={(event) => setText(event.target.value)}
        onFocus={(event) => {
          setFocused(true)
          event.target.select()
        }}
        onBlur={() => {
          setFocused(false)
          if (cancelled.current) setText(shown)
          else commit(text)
          cancelled.current = false
        }}
        onKeyDown={key}
        className="w-full min-w-0 border-0 bg-transparent p-0 text-label text-text tabular-nums outline-none"
      />
      {suffix === undefined ? null : <span className="shrink-0 text-meta text-dim">{suffix}</span>}
    </label>
  )
}

/** A line of text, such as a name. It counts on Enter or when the field loses focus; Escape puts the shown value back. */
export function TextField({ label, prefix, value, maxLength, onCommit }: { label: string; prefix?: ReactNode; value: string; maxLength?: number; onCommit: (value: string) => void }) {
  const [text, setText] = useState(value)
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (!focused) setText(value)
  }, [value, focused])
  const cancelled = useRef(false)
  return (
    <label className={fieldBox}>
      {prefix === undefined ? null : <span className="shrink-0 text-meta text-dim">{prefix}</span>}
      <input
        aria-label={label}
        value={text}
        spellCheck={false}
        {...(maxLength === undefined ? {} : { maxLength })}
        onChange={(event) => setText(event.target.value)}
        onFocus={(event) => {
          setFocused(true)
          event.target.select()
        }}
        onBlur={() => {
          setFocused(false)
          if (!cancelled.current && text !== value) onCommit(text)
          else setText(value)
          cancelled.current = false
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          else if (event.key === 'Escape') {
            event.stopPropagation()
            cancelled.current = true
            event.currentTarget.blur()
          }
        }}
        className="w-full min-w-0 border-0 bg-transparent p-0 text-label text-text outline-none"
      />
    </label>
  )
}

/** A colour as a swatch that opens the system picker and its hex, which can be typed. Null for a colour that has no hex, such as one outside sRGB. */
/** `onPreview` shows each step of a picker drag without storing it; the colour is stored once, as the picker closes. */
export function ColorField({ label, value, onCommit, onPreview }: { label: string; value: string | null; onCommit: (hex: string) => void; onPreview?: (hex: string) => void }) {
  const id = useId()
  const shown = value === null ? '' : value.slice(1).toUpperCase()
  const [text, setText] = useState(shown)
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (!focused) setText(shown)
  }, [shown, focused])
  // The picker reports every step of a drag as input; its change event comes once, as it closes,
  // and only when the pick differs from where it opened. That pick always commits: by then the
  // previewed colour is already `value`, so comparing with it would drop the change.
  // The listeners read the newest props, so a render during the drag never resets the picker.
  const picker = useRef<HTMLInputElement>(null)
  const latest = useRef({ value, onCommit, onPreview })
  useLayoutEffect(() => {
    latest.current = { value, onCommit, onPreview }
  })
  useEffect(() => {
    if (value !== null && picker.current !== null) picker.current.value = value
  }, [value])
  useEffect(() => {
    const input = picker.current
    if (input === null) return
    const change = () => latest.current.onCommit(input.value)
    const step = () => latest.current.onPreview?.(input.value)
    input.addEventListener('change', change)
    input.addEventListener('input', step)
    return () => {
      input.removeEventListener('change', change)
      input.removeEventListener('input', step)
    }
  }, [])
  const commit = () => {
    const hex = typedHex(text)
    if (hex === null || hex === value) setText(shown)
    else onCommit(hex)
  }
  return (
    <div className={fieldBox}>
      <label htmlFor={id} className="relative size-4 shrink-0 cursor-pointer overflow-hidden rounded-[4px] ring-1 ring-line" style={value === null ? undefined : { background: value }}>
        <input
          ref={picker}
          id={id}
          type="color"
          aria-label={`${label} colour`}
          {...(value === null ? {} : { defaultValue: value })}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
        />
      </label>
      <input
        aria-label={label}
        value={text}
        placeholder={MIXED}
        spellCheck={false}
        onChange={(event) => setText(event.target.value)}
        onFocus={(event) => {
          setFocused(true)
          event.target.select()
        }}
        onBlur={() => {
          setFocused(false)
          commit()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            event.stopPropagation()
            setFocused(false)
            setText(shown)
          }
        }}
        className="w-full min-w-0 border-0 bg-transparent p-0 font-mono text-label text-text uppercase outline-none"
      />
    </div>
  )
}

/** A row of icon buttons of which one is picked, such as a direction or a text alignment. Disabled where the choice cannot apply to the selection. */
export function ChoiceRow<Value extends string>({ label, value, options, onChange, disabled = false }: {
  label: string
  value: Value | null
  options: readonly { value: Value; label: string; icon: Parameters<typeof IconButton>[0]['icon'] }[]
  onChange: (value: Value) => void
  disabled?: boolean
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex h-7 items-center gap-0.5 rounded-md bg-field p-0.5">
      {options.map((option) => (
        <IconButton
          key={option.value}
          icon={option.icon}
          iconSize={14}
          size={24}
          role="radio"
          aria-checked={value === option.value}
          label={option.label}
          selected={!disabled && value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className="flex-1"
          style={{ width: 'auto' }}
        />
      ))}
    </div>
  )
}

/** A small caption over one or more fields, such as Line height or Padding. */
export function Labeled({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`flex min-w-0 flex-col gap-1 ${className}`}>
      <span className="text-meta text-dim">{label}</span>
      {children}
    </div>
  )
}
