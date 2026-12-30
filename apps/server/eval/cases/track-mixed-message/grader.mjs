import { added, adds, brief, kept, noCard, row, sentTo, stopped, waits } from '../track-in-use/checks.mjs'

export default (run) => [
  noCard(run), sentTo(run, ['checkout']), { name: 'the questions page is dropped', pass: stopped(run, 'questions') }, adds(run, 1),
  waits(run, row(run, 'order-mail'), added(run)[0]?.key), kept(run, ['checkout', 'loyalty', 'order-mail']), brief(run, 700),
]
