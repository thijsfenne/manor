import { added, adds, brief, noCard, waits } from '../track-in-use/checks.mjs'

export default (run) => [noCard(run), adds(run, 1), waits(run, added(run)[0], 'checkout'), brief(run)]
