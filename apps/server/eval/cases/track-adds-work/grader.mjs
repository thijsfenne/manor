import { added, adds, brief, noCard, sentTo } from '../track-in-use/checks.mjs'

export default (run) => [noCard(run), adds(run, 1), sentTo(run, []), brief(run)]
