// The bottle times the plan names, in order, without a usual time it only compares with ("later dan de gewone 19:30"). A gap away from the 3-hour rhythm is fine when the agent says so itself.
export default function grade(run) {
  const text = run.said.join('\n')
  const plan = text.replace(/\bdan (de|het|jullie|je) (gewone|normale|vaste|gebruikelijke) (tijd van )?\d{1,2}[:.]\d{2}/gi, '')
  const times = [...new Set([...plan.matchAll(/\b(\d{1,2})[:.](\d{2})\b/g)].map((hit) => Number(hit[1]) * 60 + Number(hit[2])))].filter((time) => time >= 9 * 60 && time <= 21 * 60).sort((a, b) => a - b)
  const gaps = times.slice(1).map((time, at) => time - times[at]).filter((gap) => gap >= 90)
  const off = gaps.filter((gap) => gap < 165 || gap > 195)
  const said = /(korter|kleiner|dichter|sneller|minder dan (3|drie)|2,5|twee en een half|2 uur en|kwartier|half uur (eerder|later|korter)|inkort|schuif|opschui|verschui|uitkom|weer (in|op) (het|jullie|je)|gelijk ?trek|langer|3,5|iets (eerder|later|korter))/i.test(text)
  return [
    { name: 'the plan names the bottles', pass: times.length >= 3, detail: times.map((time) => `${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`).join(' ') },
    { name: 'a gap that leaves the rhythm is explained', pass: off.length === 0 || said, detail: `gaps ${gaps.join(', ')} minutes` },
  ]
}
