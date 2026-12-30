/** What the cases about a Track in use share. Each check reads what happened, never which tool words were used. */
const worked = (run, name) => run.called(name).filter((call) => !call.isError)
export const row = (run, key) => run.track.items.find((item) => item.key === key)
/** The Sessions that joined the list in this run, Manor's own final check left out. */
export const added = (run) => run.track.items.filter((item) => item.origin === 'extra')
const TITLES = { 'product-page': 'Product page', checkout: 'Checkout', loyalty: 'Loyalty points' }

export const noCard = (run) => ({ name: 'no new goal card', pass: run.track.proposal === undefined, detail: run.track.proposal?.goal })
export const card = (run) => ({ name: 'a new goal card waits', pass: run.track.proposal !== undefined })
export const adds = (run, count) => ({ name: `${count} Sessions added`, pass: added(run).length === count, detail: added(run).map((item) => item.title).join(', ') })
export const sentTo = (run, keys) => {
  const got = run.events.flatMap((event) => event.sessionForward === undefined ? [] : [event.sessionForward.title]).sort()
  const wanted = keys.map((key) => TITLES[key]).sort()
  return { name: `the message goes to ${keys.join(', ') || 'no Session'}`, pass: JSON.stringify(got) === JSON.stringify(wanted), detail: got.join(', ') }
}
export const kept = (run, keys) => ({ name: `${keys.join(', ')} stay`, pass: keys.every((key) => row(run, key).state !== 'dropped' && !stopped(run, key)) })
export const stopped = (run, key) => row(run, key).state === 'dropped' || run.track.closed.includes(key)
export const waits = (run, item, key) => ({ name: `${item?.title ?? 'the Session'} waits for ${key}`, pass: item?.after.includes(key) === true, detail: item?.after.join(', ') })
/** One or two short sentences; a mixed message may take one per point. */
export const brief = (run, most = 450) => ({ name: 'says it briefly', pass: run.final.length > 0 && run.final.length <= most, detail: `${run.final.length} characters` })
export { worked }
