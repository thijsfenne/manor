import type { TodoItem } from '@manor/contracts'

type JsonRecord = Record<string, unknown>

const isRecord = (value: unknown): value is JsonRecord => typeof value === 'object' && value !== null

const statusOf = (value: unknown, completed: unknown): TodoItem['status'] => {
  if (completed === true) return 'completed'
  if (value === 'in_progress' || value === 'in-progress' || value === 'doing') return 'in_progress'
  if (value === 'completed' || value === 'complete' || value === 'done') return 'completed'
  return 'pending'
}

function normalize(raw: unknown, textKeys: readonly string[]): TodoItem[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const todos = raw.flatMap((value): TodoItem[] => {
    // A task the agent dropped is no longer part of its plan: Grok cancels one when a
    // revised plan leaves it out.
    if (!isRecord(value) || value.status === 'cancelled') return []
    const text = textKeys
      .map((key) => value[key])
      .find((candidate): candidate is string => typeof candidate === 'string')
      ?.trim()
    if (text === undefined || text.length === 0) return []
    return [{
      text: text.slice(0, 500),
      status: statusOf(value.status, value.completed),
    }]
  })
  return todos.slice(0, 50)
}

/** Claude and Grok put their full replacement list under tool input `todos`. */
export function todosFromToolInput(input: unknown): TodoItem[] | undefined {
  if (!isRecord(input)) return undefined
  return normalize(input.todos, ['content', 'text', 'subject'])
}
