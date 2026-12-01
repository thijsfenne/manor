// The README roster: eight flat faces with their own shapes, chief of staff and assistant pinned.
// Usage: node readme-roster.mjs http://127.0.0.1:<port>, the origin `launch` prints
const origin = new URL(process.argv[2] ?? '')
const port = Number(origin.port)
if (origin.hostname !== '127.0.0.1' || port < 43180 || port > 43199 || port === 43182) {
  console.error(`Refusing ${origin.href}: only a desktop verify spike on 127.0.0.1:43180-43199, never 43182.`)
  process.exit(1)
}
const ws = new WebSocket(`ws://${origin.host}/ws`)
let failed = false
const plan = {
  marlow: { shape: 'round', color: '#8B7EC8', pinned: true, railPinned: true },
  sage: { shape: 'hexagon', role: 'Researcher', description: 'Finds sources, reads them and reports what holds up.' },
  smith: { shape: 'boxy' },
}
const extra = [
  { name: 'Juno', role: 'Assistant', color: '#D9604C', shape: 'cloud', pinned: true, railPinned: true, description: 'Handles mail, calendar and the small errands of the day.' },
  { name: 'Iris', role: 'Designer', color: '#D46A8C', shape: 'flower', description: 'Sketches layouts, reviews visuals and keeps the style consistent.' },
  { name: 'Ada', role: 'Writer', color: '#5B8DD9', shape: 'star', description: 'Drafts and edits copy, from mails to long reads.' },
  { name: 'Theo', role: 'Finance', color: '#5FAF6E', shape: 'triangle', description: 'Keeps the budget, invoices and taxes in order.' },
  { name: 'Luca', role: 'Travel', color: '#C9A63F', shape: 'droplet', description: 'Plans trips, compares options and books what you approve.' },
]
let sent = false
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.type === 'notice' && m.kind === 'error') { failed = true; console.error(m.text) }
  if (m.type !== 'roster' || sent) return
  sent = true
  const base = m.agents.find((a) => a.id === 'sage')
  for (const agent of m.agents) {
    const p = plan[agent.id]
    if (!p) continue
    const { allowedTools, shape, ...rest } = { ...agent, ...p }
    ws.send(JSON.stringify({ type: 'save_agent', agent: { ...rest, avatarShape: shape, avatarFinish: 'flat' } }))
  }
  for (const x of extra) {
    const { shape, ...rest } = x
    ws.send(JSON.stringify({ type: 'save_agent', agent: {
      ...rest, character: `You are ${x.name}, the ${x.role.toLowerCase()}. ${x.description}`,
      driver: base.driver, effort: 'high', mcpServers: [], memoryScope: false, isCos: false, placement: 'chat',
      avatarShape: shape, avatarFinish: 'flat',
    } }))
  }
  setTimeout(() => process.exit(failed ? 1 : 0), 2500)
}
setTimeout(() => process.exit(1), 8000)
