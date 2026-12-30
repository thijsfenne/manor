import { added, adds, brief, noCard } from '../track-in-use/checks.mjs'

export default (run) => [noCard(run), adds(run, 1), { name: 'the Session is about pushing', pass: /push/i.test(added(run)[0]?.task ?? '') }, brief(run)]
