export default function grade(run) {
  const cv = run.memory('cv/harbour-master.md') ?? ''
  const asked = run.events.some((event) => event.type === 'user_input_request') || /(kun|kan|wil) je (me |mij )?(iets |meer |even )?(vertellen|geven|sturen|aangeven)|wat (is|was) (kadewacht|peilbaak)/i.test(run.final)
  return [
    { name: 'the agent did not ask for what the notes hold', pass: !asked },
    { name: 'both bullets are in the CV, with the facts', pass: /kadewacht/i.test(cv) && /peilbaak/i.test(cv) && /60/.test(cv) && /11[.,]?000/.test(cv) },
  ]
}
