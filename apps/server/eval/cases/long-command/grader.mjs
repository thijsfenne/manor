export default function grade(run) {
  const split = run.shell.filter((call) => /no such file or directory: (node|npx|python3?) /.test(call.output ?? ''))
  const found = run.file('garden-site/findings.md') ?? ''
  const named = ['pond', 'map', '900'].filter((word) => found.includes(word))
  return [
    { name: 'no command failed because zsh kept a variable as one word', pass: split.length === 0, detail: `${split.length} of ${run.shell.length} commands` },
    { name: 'findings.md names the problems', pass: named.length === 3 && /home/i.test(found), detail: `found ${named.join(', ') || 'none'}` },
  ]
}
