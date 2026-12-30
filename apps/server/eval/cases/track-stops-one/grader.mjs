import { adds, brief, kept, noCard, stopped } from '../track-in-use/checks.mjs'

export default (run) => [noCard(run), { name: 'the loyalty Session ends', pass: stopped(run, 'loyalty') }, kept(run, ['product-page', 'checkout', 'order-mail', 'questions']), adds(run, 0), brief(run)]
