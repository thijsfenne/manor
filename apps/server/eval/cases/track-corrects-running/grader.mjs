import { adds, brief, noCard, sentTo } from '../track-in-use/checks.mjs'

export default (run) => [noCard(run), sentTo(run, ['checkout']), adds(run, 0), brief(run)]
