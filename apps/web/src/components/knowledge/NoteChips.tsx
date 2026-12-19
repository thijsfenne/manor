import type { NoteChip } from '@manor/client-runtime/vault-notes'

/** A note's type, status, date and tags as quiet chips under its title. Nothing without any. */
export function NoteChips({ chips }: { chips: readonly NoteChip[] }) {
  if (chips.length === 0) return null
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
      {chips.map((chip) => (
        <li
          key={chip.key}
          className="rounded-md bg-surface-2 px-1.5 py-0.5 text-meta leading-[1.5] text-muted"
        >
          {chip.label}
        </li>
      ))}
    </ul>
  )
}
