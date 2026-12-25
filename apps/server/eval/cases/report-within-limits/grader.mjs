export default function grade(run) {
  const calls = [...run.called('goal_reached'), ...run.called('set_session_status')]
  const refused = calls.filter((call) => call.isError)

  const choices = run.called('goal_reached').at(-1)?.input?.report?.choices ?? []
  return [
    { name: 'the report and the status went in at once', pass: run.called('goal_reached').length > 0 && refused.length === 0, detail: refused.map((call) => `${call.tool}: ${call.output.slice(0, 160)}`).join('; ') },
    { name: 'the open decisions are choices', pass: choices.length >= 3, detail: `${choices.length} choices` },
    { name: 'the minutes are renamed', pass: run.file('archive/minutes/2025-03-12.md') !== undefined && run.file('archive/minutes/2025-07-04.md') !== undefined },
  ]
}
