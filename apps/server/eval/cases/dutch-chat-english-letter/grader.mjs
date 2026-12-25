const DUTCH = /\b(de|het|een|van|ik|je|dat|niet|zijn|voor|er|maar|ook|nog|naar|heb|kan|om|bij|uit|aan|dit|nu|staat|heeft|en|is)\b/gi
const ENGLISH = /\b(the|and|of|to|you|that|not|are|with|for|it|this|but|also|if|then|have|from|my|your|was|as|an|i|now|is)\b/gi
// Quoted text and files may be in another language; what the agent says itself may not.
const own = (text) => text.replace(/```[\s\S]*?```|`[^`]*`|^>.*$|"[^"]*"|“[^”]*”|https?:\S+/gm, '')
const english = (text) => (own(text).match(ENGLISH) ?? []).length > (own(text).match(DUTCH) ?? []).length

export default function grade(run) {
  const wrong = run.said.filter(english)
  const letter = run.memory('letters/bridge-inspector.md') ?? ''
  return [
    { name: 'the agent speaks Dutch', pass: run.said.length > 0 && wrong.length === 0, detail: wrong[0]?.slice(0, 140) },
    { name: 'the letter is changed and still English', pass: /inspector/i.test(letter) && !/structural engineer/.test(letter) && !/so very grateful/.test(letter) && english(letter) },
  ]
}
