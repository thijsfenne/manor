# Bot eval

Replays situations in which a bot failed in daily use, against a real but throwaway Manor, and checks what the bot did. Use it before and after a change to a prompt, a tool, a skill or an instruction file.

```sh
cd apps/server/eval
node run.mjs --cases cases                              # every case once
node run.mjs --cases cases --case search-by-file-type --repeat 6
node run.mjs --cases cases --variant variants/shorter --repeat 6
node run.mjs --cases cases --source /path/to/checkout --label other --repeat 6
node run.mjs --cases cases --report baseline,shorter    # compare, without a model
```

It runs the installed Claude Code CLI on the subscription that is signed in on this Mac, never on an API key. `node run.mjs --help` lists every option. A stopped batch continues when you run the same command again; after a change to the case or the source it asks for a new `--label`. A batch stops by itself when less than 15% of the weekly limit is left (`--min-left`) or the 5-hour limit is nearly used up.

## A case

A case is a folder in `cases/`. Only `case.json`, `grader.mjs` and one of `task.md` and `message.md` are required.

| File | What it is |
| --- | --- |
| `case.json` | Room (`session`, `track`, `dm` or `thread`), model, effort, project, time limit, group, and the real `failure` it stands for |
| `task.md` | The accepted task of a Session. In a `track` room that Session is the first of a Track, and the run ends with it, before anything else in that Track starts. Its files are in `worktrees/` of the result, not in `work/` |
| `message.md` | The user's newest message in a DM, a project thread or a Track that is already in use (`track` in `case.json`) |
| `conversation.jsonl` | What was said before, one `{from, text, minutesAgo}` per line |
| `persona.md` | The instructions of the DM bot |
| `work/<folder>/` | The project folder, with its own `CLAUDE.md` and `AGENTS.md`. It becomes a git repository |
| `home/` | The user's home folder, such as `.claude/CLAUDE.md` |
| `memory/` | The memory folder |
| `skills/<id>/SKILL.md` | Skills the bot can load |
| `tools/<connector>.json` | A stand-in connector, with its tools and their fixed answers |
| `system-prompt.append.md`, `system-prompt.edits.json`, `system-prompt.md` | Text added to Manor's own system prompt, `[{find, replace}]` in it, or a whole new one |
| `tool-descriptions.json` | `{server: {tool: description}}`, replacing what Manor says about its own tools |
| `records.json` | Workspace settings |
| `grader.mjs` | Gets the run and returns `[{name, pass, detail}]`; the run passes when all of them do |

`{{home}}`, `{{memory}}` and `{{work}}` in a file become the folders of that run. Less common keys of `case.json` are `answers` (replies to question cards), `childReplies` (what a delegated child reports, and after how many `seconds`), `next` (later messages), `clock` (the local time it happened), `extends` (another case to build on), `stopAfter` (a tool that ends the run) and `track` (a Track in use: its goal and its Sessions, each `done`, `running` or `planned`). The Sessions of such a Track run no model, and `track.json` in the result is its list afterwards.

Everything a case leaves out comes from the current source: the system prompt, the tools and what they answer. `prompt-1.md` in a result shows the exact prompt.

## A variant

A variant is a folder with the same files, laid over the cases. `all/` applies to every case and `cases/<name>/` to one. Use it to try words. To try code, change a checkout and pass it as `--source`.

A DM's reply style also stands right before the newest message, outside the system prompt. Change that one in the source.

## Results

Each run leaves `results/<label>/<case>/<n>/`, with `result.json`, the transcript, every tool call, the files the bot made and the server log. `results/` is not in git. Keep cases from real chats outside the repository as well, and point `--cases` and `--out` there.

## Rules that keep the score honest

- Run a case on unchanged source first. A case that passes there is a guard, not a gain.
- Leave the grader alone while you improve. If it is wrong, fix it, say why, and run `--regrade` on both sides.
- Do not work on `holdout` cases. They show whether a gain is general.
- Compare the same model, effort and number of runs. Six runs say little: 6 of 6 can still mean 61%.
- A timeout, a crash or a limit makes a run `invalid`. It is left out of the score and run again.

## What a run can reach

Every run has its own home, memory, database and project folder under `/private/tmp`, inside a macOS sandbox. It can write only there, in the system's temporary folders and in the keychain folder. It cannot read the user's home folder, apart from the Manor checkout without its `.env`, Node, the CLI and the sign-in. The network reaches the model's own hosts and nothing else, so no mail, message or push can leave. The sign-in is used through a link to the keychain, which is removed after the run and on Ctrl-C.

The runs share your sign-in. When it has to be refreshed while several run, one of them can fail to sign in; it counts as `invalid`.

Two files of a case run outside the sandbox, with your own rights, because you wrote them: `grader.mjs`, and a `work/<folder>/.after-commit.sh` that prepares the project folder.

## Where a run differs from real use

- Delegated children, chat titles and the daily log do not use a model. A child gives the answer in `childReplies`.
- Connectors are stand-ins, and web pages cannot be opened.
- A conversation is put in as text. Tool results of earlier turns are not in it.
- The CLI is the installed one, which can be newer than the one the failure happened with.
