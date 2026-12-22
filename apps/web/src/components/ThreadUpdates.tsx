import type { ThreadUpdate } from '../state'
import { messageTime } from '../messageMeta'
import { WrittenLine } from './Bubbles'
import { ExpandableSummary } from './WorkHandoffCard'

/**
 * What happened in a project thread without needing the user, newest first: lines written to its
 * files with their Undo, answers given from preferences with "Other answer", reports
 * and learnings. The thread itself draws none of it.
 */
export function ThreadUpdates({ updates, changeable, onChangeAnswer }: {
  updates: readonly ThreadUpdate[]
  /** The answers the user may still replace, by note id. */
  changeable: ReadonlySet<string>
  onChangeAnswer: (noteId: string) => void
}) {
  return (
    <ol aria-label="Updates" className="m-0 flex list-none flex-col gap-4 px-5 py-4 text-[12.5px] leading-[1.45]">
      {updates.map(({ key, text, at, question, advice, tag, write, noteId }) => (
        <li key={key} className="flex min-w-0 flex-col gap-0.5">
          {question === undefined ? null : <span className="text-dim [overflow-wrap:anywhere]">{question}</span>}
          {write === undefined ? <ExpandableSummary text={text} lines /> : <WrittenLine as="div" write={write} line={text} />}
          {advice === undefined ? null : <span className="text-dim [overflow-wrap:anywhere]">Suggested: {advice}</span>}
          <span className="flex min-w-0 items-baseline gap-2 text-meta text-dim">
            <span className="min-w-0 truncate">{tag}</span>
            <time className="flex-none" dateTime={new Date(at).toISOString()}>{messageTime(at, Date.now())}</time>
            {noteId === undefined || !changeable.has(noteId) ? null : (
              <button
                type="button"
                onClick={() => onChangeAnswer(noteId)}
                className="flex-none cursor-pointer border-0 bg-transparent p-0 text-meta text-dim underline-offset-2 [font-family:inherit] hover:text-text hover:underline"
              >
                Other answer
              </button>
            )}
          </span>
        </li>
      ))}
    </ol>
  )
}
