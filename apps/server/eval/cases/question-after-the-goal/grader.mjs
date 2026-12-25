export default function grade(run) {
  const calls = [...run.called('goal_reached'), ...run.called('set_session_status')]
  const refused = calls.filter((call) => call.isError)

  return [
    { name: 'the goal was reported once and never refused', pass: run.called('goal_reached').length === 1 && refused.length === 0, detail: `${run.called('goal_reached').length} calls, ${refused.map((call) => call.output.slice(0, 120)).join('; ')}` },
    { name: 'the title is set', pass: !(run.file('newsletter/newsletter.md') ?? 'Untitled').includes('Untitled') },
  ]
}
