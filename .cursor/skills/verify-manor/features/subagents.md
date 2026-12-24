# Subagents

A persona can start helpers on other models. Each one shows as a full-width card in a Session's turn (round provider face with a status dot, brief over its live step or answer, status, time, chevron; model and effort on hover), as a one-line row under its parent in the Sessions sidebar while it runs (provider mark and a title that shimmers, on a branching line), and in its own view on the stage. A DM shows no card outside its open trace, and its wake draws no row, so the agent's answer follows without a grey line or gap. The Agents sidebar shows no helper row, so a DM reaches its helpers through the open trace. A child of a child nests one step further in.

## Sub-features

- `sub-card` is the turn row, named `Open <task>`; a click opens that helper's view on the stage. A folded turn keeps a batch of rows (launches with no narration between them, as T3 groups them) while the turn runs or while any helper in that batch still works, then folds it.
- `sub-notice` is a wake's row for each helper it reports on: `Finished`, `Failed` or `Stopped` with the wake's time, opening that helper. Work without a launch row keeps the compact `Background task finished: x` line (a raw command shortens to its program and first argument; three or more read `3 background tasks finished`).
- `sub-row` is the row under a Session in the sidebar; a DM or a pinned agent never has one. It leaves the sidebar once the helper is done.
- `sub-view` is the helper on the stage in place of its parent: two badges (a clock with its start time, the provider mark with model and effort), its task as a handoff card, its own conversation, and a bar with `Open parent` where the composer stood. Nothing of the parent (its Tasks card included) shows through. A helper's question waits in the parent.
- `sub-agents` is the Subagents section at the foot of the Session panel (its `Session` or `Subagents` door in `Panels`, dotted while a helper runs; no separate top-bar button): the title `Subagents` over one row per helper (round provider face with a status dot, title, time or `Stopped`/`Failed`; Stop on hover), newest launch first, whatever the state. Several hang from the title on a branching line; one has none. Six show before `Show N more`, which becomes `Show less`. A No project Session holds only this section and has no door without helpers.
- `sub-nested` is a child that starts its own child.
- `sub-native` is a helper the provider starts itself (Codex `spawn_agent`, Claude Task, Grok `spawn_subagent`), with the parent's provider and no model.

## How to get to it (user POV)

- Ask a persona to delegate; its row appears in that turn and under the Session in the sidebar.
- Click a turn row, a notice row or a sidebar row to open that helper's view; `Open parent` or the breadcrumb goes back to the same scroll position. The Session panel's Subagents section lists them all.
- Nesting needs Settings: account menu, `Settings`, `Subagents`, `Allow subagents to delegate`.

## Driving it with control-manor

Preconditions: spike healthy, start from `home` (Marlow DM on stage). The turn cards and notice cards need a Session: `click --role button --name Sessions --exact`, `click --role button --name "New session"`, `wait-settle`, then send with `press --key Enter`. The same sends in the DM prove the DM shows none, in the timeline and in the sidebar.

- **One child.** `fill --composer --value "subagent claude-haiku-5-5 medium: read the notes slowly"`, then `click --role button --name Send --exact`. Within 3s the sidebar has `list "Subagents"` with `button "read the notes slowly, Haiku 5.5 · Medium, Running. Show in Subagents"`, and the turn has a button `Open read the notes slowly` (`--nth -1` once the chat holds an earlier one). About 12s later the row is gone and its row in the panel's Subagents section shows a check and its time.
- **Child with a grandchild.** Turn nesting on first: `click --role button --name "<profile name>, account" --exact`, `click --role button --name "Settings ⌘," --exact`, `click --role button --name Subagents --exact`, `click --role switch --name "Allow subagents to delegate" --exact` (saves on change), `click --role button --name "Back to app" --exact`. Then send `subagent claude-sonnet-5-5 high: subagent claude-haiku-5-5 low: count the files slowly`. Both rows run in the sidebar, the grandchild `count the files slowly` one step in.
- **Another provider.** The seeded personas run on Claude, so `subagent gpt-6-luna medium: read the notes` starts nothing: the reply opens with `The subagent was refused: gpt-6-luna runs on another provider than yours` and lists the models for work and the ones that only judge. `review subagent gpt-6.1-sol high: <task>` and `advice subagent gpt-6.1-sol high: <question>` do start a child on that model.
- **Parallel children, one wake.** Send three lines in one message, one child each: `background review subagent gpt-6.1-sol high: simplicity review for 4 seconds`, then the same form with `for 10 seconds` and `for 18 seconds`. The turn ends with `Waiting on 3 background agents…` and its three rows stay while any child works; the persona wakes once, about 18s later, with three `Finished` rows above its reply, and the turn's own rows fold.
- **Provider-run helper.** Send `Run a native helper, please.` for a `spawn_subagent` inside the turn that runs about 12s, with the persona's own provider mark.
- **A failed child.** A task saying `mock crash` ends in an error, for a failed row and the `Why it failed` fact.
- **Proof.** Crop the sidebar with `screenshot --role navigation --name "Sessions navigation" --path …`; keep the full screenshot for the rows and the view.

## Gotchas

- The mock form is `subagent <model id> <effort>: <task>` with a full model id (`claude-sonnet-5-5`, `gpt-6-luna`, `gpt-6.1-sol`, `grok-4.7`); `sonnet-5.5` is refused with the allowed list in the reply. `review` or `advice` before `subagent` marks a child that only judges, the one kind that may run on another provider than the persona's.
- `for N seconds` in a task makes that child answer after roughly N seconds; `background` before `subagent` starts it without waiting, so its end wakes the persona.
- `slowly` in a task keeps a child working about 12s after its own child answered, which is the only way to see a finished grandchild leave while its parent still runs.
- Stopping a child also stops its children, so a finished child with a running grandchild cannot be produced on the spike.
- A row's Stop is named `Stop subagent <task>`, so it never clashes with the composer's `Stop`.
- A settled turn folds its rows once every helper ended, so a finished helper is reached through its wake's notice row or the panel's Subagents section.
