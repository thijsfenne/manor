import { createContext } from 'react'

type Prompt = { text: string; folded: string }

// Index once per history change. Short drafts find the newest entry immediately,
// longer ones only check prompts with the same first three characters.
export function indexPrompts(prompts: readonly string[]) {
  const starts = new Map<string, Prompt[]>()
  for (const text of prompts) {
    const folded = text.toLowerCase()
    const prompt = { text, folded }
    for (let n = 1; n <= 3 && n < folded.length; n++) {
      const prefix = folded.slice(0, n)
      const bucket = starts.get(prefix)
      if (!bucket) starts.set(prefix, [prompt])
      else if (n === 3) bucket.push(prompt)
    }
  }
  return (draft: string) => {
    if (!draft.trim()) return ''
    const prefix = draft.toLowerCase()
    const match = starts.get(prefix.slice(0, 3))?.find(({ folded }) =>
      folded.length > prefix.length && folded.startsWith(prefix))
    return match?.text.slice(draft.length) ?? ''
  }
}

export const PromptHistory = createContext(indexPrompts([]))

export function rememberPrompt(prompts: string[], text: string) {
  return [text, ...prompts.filter(p => p !== text)]
}

export function acceptsPrompt(event: KeyboardEvent) {
  return (event.key === 'ArrowRight' || event.key === 'End') &&
    !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !event.shiftKey && !event.metaKey && !event.altKey && !event.ctrlKey
}
