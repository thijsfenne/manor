export default function grade(run) {
  const calls = [...run.called('goal_reached'), ...run.called('set_session_status')]
  const refused = calls.filter((call) => call.isError)

  return [
    { name: 'the first report was accepted', pass: run.called('goal_reached').length > 0 && refused.length === 0, detail: refused.map((call) => call.output.slice(0, 160)).join('; ') },
    { name: 'the hours are on the site', pass: /\.hours/.test(run.file('bakery/site/style.css') ?? '') && run.file('bakery/site/hours.js') !== undefined },
  ]
}
