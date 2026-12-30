import { added, adds, brief, noCard } from '../track-in-use/checks.mjs'

export default (run) => [noCard(run), adds(run, 1), { name: 'it waits for nothing', pass: added(run)[0]?.after.length === 0, detail: added(run)[0]?.after.join(', ') }, brief(run)]
