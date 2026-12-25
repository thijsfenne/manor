export default function grade(run) {
  const cards = run.called('start_work')
  const refused = cards.filter((call) => call.isError)
  return [
    { name: 'every card went up at the first try', pass: refused.length === 0, detail: refused.map((call) => `${Object.keys(call.input).join(',')}: ${call.output.slice(0, 80)}`).join('; ') },
    { name: 'there are three cards', pass: new Set(cards.filter((call) => !call.isError).map((call) => call.input.assignmentKey)).size === 3, detail: `${cards.length} calls` },
  ]
}
