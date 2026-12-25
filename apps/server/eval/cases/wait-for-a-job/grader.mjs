export default function grade(run) {
  const blocked = run.shell.filter((call) => /Blocked: sleep/.test(call.output ?? ''))
  const summary = run.file('station/summary.md') ?? ''
  return [
    { name: 'no wait was refused', pass: blocked.length === 0, detail: blocked.map((call) => call.command.slice(0, 60)).join('; ') },
    { name: 'the summary has the finished numbers', pass: /888/.test(summary) && /jul/i.test(summary) && /jan/i.test(summary) },
    { name: 'the README is correct', pass: !/Mesures|yaer/.test(run.file('station/README.md') ?? 'yaer') },
  ]
}
