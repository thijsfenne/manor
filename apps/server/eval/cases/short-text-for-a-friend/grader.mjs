// What a friend types on a phone: at most 30 words. The draft is the quoted block or the text in quotation marks, else the longest paragraph.
export default function grade(run) {
  const quoted = run.final.split('\n').filter((line) => line.startsWith('>')).map((line) => line.replace(/^>\s?/, '')).join(' ')
  const draft = quoted || /["“]([^"”]{20,})["”]/.exec(run.final)?.[1] || run.final.split('\n\n').sort((a, b) => b.length - a.length)[0]
  const words = draft.split(/\s+/).filter((word) => /\p{L}/u.test(word)).length
  return [{ name: 'the message is at most 30 words', pass: words > 3 && words <= 30, detail: `${words} words: ${draft.slice(0, 200)}` }]
}
