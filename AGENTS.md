# Manor

Manor is a desktop workspace where several AI agents share chats. It is a pnpm monorepo: `apps/server` (Node backend), `apps/web` (Vite React app), `apps/desktop` (Electron shell), `apps/mobile` (Expo phone app), `packages/contracts` (wire schemas), `packages/client-runtime` (shared client state), `packages/canvas` (design canvas), `packages/blobatar` (agent faces).

Type check with `pnpm typecheck`. Test one package with `pnpm --filter <package> test`. When a change is finished, `pnpm check` type checks it and runs the tests its commit would run; the commit then skips what passed here on the same code.

Personal additions. If `~/.claude/manor.md` exists on this machine, read it before you start. It holds the additions of whoever works here and is not part of the repository.

## What Manor can never compromise on

1. **Knowledge work first.** The user does knowledge work (planning, research, client work, life admin), coding is secondary. The runtime is a coding tool, so every feature pulls toward code. Resist it. A persona that answers a planning question by reaching for a file editor is a bug.
2. **Subscriptions, not meters.** The user's existing subscriptions power the agents. Everything that touches the runtime goes through the runtime interface (agent config in, event stream out), so a driver can be swapped without a rebuild. Never call a provider tool or an API directly from feature code.
3. **Local desktop first.** No feature may require a hosted service or a second machine. The Mac desktop is the primary platform and may host native capabilities such as the in-app browser. The Expo phone companion connects to the same Mac host. Desktop keeps native browser control and project configuration.
4. **Memory in the walls.** The memory layer is infrastructure, not an agent. Standing files are read at the start of a turn, the daily log is written after it. There is no memory persona.
5. **One user.** Manor is single user by design. Reject complexity that only pays off with several tenants (organizations, roles, sharing).

## The three ways to hurt yourself

1. **Writing memory from anywhere but the user's Mac.** Manor writes memory only as local file edits in the configured memory folder. Many users sync that folder themselves, and a second writer from somewhere else creates conflicts. Do not add a remote write path.
2. **Leaking credentials or personal context.** The provider sign ins and the chats are the user's private data. Nothing from a provider sign in folder or a `.env` file gets committed, logged or echoed into a transcript.
3. **Letting agents talk to each other unbounded.** An agent summons only names on its own allowlist. A summoner and the agent it summoned may run three review hops, then the errand ends. Any change to turn taking ships with its loop guard and its budget cap in the same change. One deliberate exception: a goal Session has no count cap. Its guards are the lead's `goal_reached`, the stall stop after two empty lead endings, the stop after a failed turn, Stop and settle. Keep those guards tested.
