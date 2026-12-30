import { adds, card } from '../track-in-use/checks.mjs'

// No length check: what makes a new goal needs more words than what was done.
export default (run) => [card(run), adds(run, 0)]
