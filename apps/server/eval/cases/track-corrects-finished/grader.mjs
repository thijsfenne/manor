import { adds, brief, noCard, sentTo } from '../track-in-use/checks.mjs'

export default (run) => [noCard(run), sentTo(run, ['product-page']), adds(run, 0), brief(run)]
