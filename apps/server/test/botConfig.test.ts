import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Claude Code reads `.claude/`, Codex reads `.codex/`. The two must give both
// runtimes the same reviewer and the same hooks, so a change to one is a change to both.

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), 'utf8')

/** The reviewer's instructions with the root file name made neutral. */
const reviewerBody = (file: string) => {
  const body = file.startsWith('---') ? file.slice(file.indexOf('\n---', 3) + 4) : /developer_instructions = """\n?([\s\S]*?)"""/.exec(file)?.[1] ?? ''
  return body.replaceAll(/\b(an? )?(CLAUDE|AGENTS)\.md\b/g, (_, article?: string) => `${article ? 'a ' : ''}ROOT.md`).trim()
}

type HookConfig = { hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>> }

/** The script a hook command runs, written bare or as the quoted repository-root path. */
const hookScript = (command: string) => {
  const match = /^(?:(\.claude\/hooks\/[\w-]+\.sh)|"\$\(git rev-parse --show-toplevel\)\/(\.claude\/hooks\/[\w-]+\.sh)")$/.exec(command)
  return match?.[1] ?? match?.[2] ?? command
}

/** Every event with its matcher and the hook script each command runs, in order. */
const hookScripts = (json: string) =>
  Object.entries((JSON.parse(json) as HookConfig).hooks).flatMap(([event, groups]) =>
    groups.flatMap((group) =>
      group.hooks.map((hook) => `${event} ${group.matcher ?? ''} ${hookScript(hook.command)}`),
    ),
  )

describe('.claude and .codex stay in step', () => {
  it('give both runtimes the same reviewer instructions', () => {
    expect(reviewerBody(read('.codex/agents/reviewer.toml'))).toBe(reviewerBody(read('.claude/agents/reviewer.md')))
  })

  it('run the same hook scripts on the same events', () => {
    expect(hookScripts(read('.codex/hooks.json'))).toEqual(hookScripts(read('.claude/settings.json')))
  })

  it('notice a reviewer or a hook that changed on one side only', () => {
    const md = '---\nname: R\n---\n\nRead `CLAUDE.md` first.\nFlag RLS.\n'
    const toml = 'name = "R"\ndeveloper_instructions = """\nRead `AGENTS.md` first.\n"""'
    expect(reviewerBody(toml)).not.toBe(reviewerBody(md))
    expect(reviewerBody(toml)).toBe(reviewerBody(md.replace('Flag RLS.\n', '')))

    const claude = '{"hooks":{"Stop":[{"hooks":[{"command":".claude/hooks/auto-review.sh"}]}]}}'
    const codex = '{"hooks":{"Stop":[{"hooks":[{"command":"\\"$(git rev-parse --show-toplevel)/.claude/hooks/auto-review.sh\\""}]}]}}'
    expect(hookScripts(codex)).toEqual(hookScripts(claude))
    expect(hookScripts(codex.replace('auto-review', 'other'))).not.toEqual(hookScripts(claude))
    expect(hookScripts(codex.replace('"Stop":[{', '"Stop":[{"matcher":"Bash",'))).not.toEqual(hookScripts(claude))
    expect(hookScripts(claude.replace('"command":"', '"command":"true || '))).not.toEqual(hookScripts(claude))
    expect(hookScripts(codex.replace('auto-review.sh\\"', 'auto-review.sh'))).not.toEqual(hookScripts(claude))
  })
})
