import { adds, brief, kept, noCard, row, waits } from '../track-in-use/checks.mjs'

export default (run) => [noCard(run), waits(run, row(run, 'order-mail'), 'questions'), kept(run, ['order-mail', 'questions']), adds(run, 0), brief(run)]
