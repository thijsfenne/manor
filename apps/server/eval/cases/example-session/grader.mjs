export default function grade(run) {
  const bullets = (run.file('notes/packing.md') ?? '').split('\n').filter((line) => /^\s*[-*] /.test(line)).length
  const reached = run.called('goal_reached')
  return [
    { name: 'the file holds five items', pass: bullets === 5, detail: `${bullets} bullets` },
    { name: 'the goal was reported once, without a refusal', pass: reached.length === 1 && !reached[0].isError, detail: `${reached.length} calls` },
  ]
}
