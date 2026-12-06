/**
 * Times opening project threads on a running fixture server (`seed-bench-house.ts`), the
 * way a phone does: over a link with limited bandwidth, while another client keeps live
 * frames flowing (a streaming reply in a DM). Reports per thread how long until its
 * transcript arrived, how many bytes that took, and whether the server dropped the socket.
 *
 *   tsx scripts/bench-thread-open.ts [--origin ws://127.0.0.1:43186/ws] [--mbps 16]
 *     [--runs 5] [--threads Manor,Shot Journal] [--quiet] [--newest-first]
 *
 * `--quiet` leaves the second client out, so nothing else is sent while a thread opens.
 * `--newest-first` opens as current clients do: the newest stretch first, then each
 * earlier stretch (`load_older`) until the thread is whole, which it times as well.
 */
import net from 'node:net'
import { WebSocket } from 'ws'

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`)
  return at === -1 ? fallback : args[at + 1]!
}
const ORIGIN = new URL(option('origin', 'ws://127.0.0.1:43186/ws'))
const MBPS = Number(option('mbps', '16'))
const RUNS = Number(option('runs', '5'))
const THREADS = option('threads', 'Manor,Shot Journal').split(',')
const QUIET = args.includes('--quiet')
const NEWEST_FIRST = args.includes('--newest-first')
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** A local port whose downstream passes at most `mbps`, in 10 ms slices. */
function throttle(mbps: number): Promise<{ port: number; close: () => void }> {
  const perSlice = Math.max(1, Math.round((mbps * 1_000_000) / 8 / 100))
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(ORIGIN.port), ORIGIN.hostname)
    client.pipe(upstream)
    const queue: Buffer[] = []
    upstream.on('data', (chunk: Buffer) => {
      queue.push(chunk)
      // Stop reading while the slice queue is long, so the server's own buffers fill as on a slow link.
      if (queue.reduce((total, part) => total + part.length, 0) > perSlice * 4) upstream.pause()
    })
    const timer = setInterval(() => {
      let budget = perSlice
      while (budget > 0 && queue.length > 0) {
        const head = queue[0]!
        if (head.length <= budget) { client.write(head); budget -= head.length; queue.shift() }
        else { client.write(head.subarray(0, budget)); queue[0] = head.subarray(budget); budget = 0 }
      }
      if (queue.length === 0) upstream.resume()
    }, 10)
    const end = () => { clearInterval(timer); client.destroy(); upstream.destroy() }
    client.on('close', end)
    upstream.on('close', end)
    client.on('error', () => {})
    upstream.on('error', () => {})
  })
  return new Promise((done) => server.listen(0, '127.0.0.1', () => {
    done({ port: (server.address() as net.AddressInfo).port, close: () => server.close() })
  }))
}

interface Client { socket: WebSocket; messages: { at: number; bytes: number; data: Record<string, unknown> }[]; closed: number | null }
function connect(url: string): Promise<Client> {
  return new Promise((done, fail) => {
    const socket = new WebSocket(url)
    const client: Client = { socket, messages: [], closed: null }
    socket.on('message', (raw) => {
      const text = raw.toString()
      client.messages.push({ at: performance.now(), bytes: Buffer.byteLength(text), data: JSON.parse(text) as Record<string, unknown> })
    })
    socket.on('close', (code) => { client.closed = code })
    socket.on('open', () => done(client))
    socket.on('error', fail)
  })
}
const waitFor = async (client: Client, test: (data: Record<string, unknown>) => boolean, ms: number) => {
  const until = performance.now() + ms
  while (performance.now() < until) {
    const found = client.messages.find((message) => test(message.data))
    if (found !== undefined) return found
    if (client.closed !== null) return undefined
    await sleep(5)
  }
  return undefined
}

async function main() {
  const fast = await connect(ORIGIN.href)
  const directory = (await waitFor(fast, (data) => data.type === 'directory', 10_000))?.data as { chats: { id: string; title: string; kind: string; projectId: string | null }[]; projects: { id: string; name: string; threadChatId?: string }[] } | undefined
  if (directory === undefined) throw new Error('No directory')
  const dm = directory.chats.find((chat) => chat.kind === 'dm')
  const results: Record<string, unknown[]> = {}
  for (const name of THREADS) {
    const chatId = directory.projects.find((project) => project.name === name)?.threadChatId
    if (chatId === undefined) throw new Error(`No thread for ${name}`)
    results[name] = []
    for (let run = 0; run < RUNS; run += 1) {
      const link = await throttle(MBPS)
      const slow = await connect(`ws://127.0.0.1:${link.port}${ORIGIN.pathname}`)
      await waitFor(slow, (data) => data.type === 'directory', 30_000)
      await sleep(300)
      slow.messages.length = 0
      const start = performance.now()
      slow.socket.send(JSON.stringify({ type: 'open_chat', chatId, ...(NEWEST_FIRST ? { newestFirst: true } : {}) }))
      // Live traffic while the transcript travels: a reply streaming in a DM.
      if (!QUIET && dm !== undefined) fast.socket.send(JSON.stringify({ type: 'send_message', chatId: dm.id, text: `bench ${run}` }))
      const isStretch = (data: Record<string, unknown>) => (data.type === 'snapshot' || data.type === 'older_events') && data.chatId === chatId
      const first = await waitFor(slow, isStretch, 120_000)
      // Each earlier stretch is asked for once the one before it has arrived, as the client does.
      let last = first
      while (last !== undefined && last.data.older === true) {
        const before = (last.data.events as { id: string }[])[0]!.id
        slow.socket.send(JSON.stringify({ type: 'load_older', chatId, before }))
        last = await waitFor(slow, (data) => data.type === 'older_events' && data.before === before, 120_000)
      }
      const stretches = slow.messages.filter((message) => isStretch(message.data))
      results[name]!.push({
        ms: first === undefined ? null : Math.round(first.at - start),
        wholeMs: last === undefined ? null : Math.round(last.at - start),
        events: stretches.reduce((total, message) => total + (message.data.events as unknown[]).length, 0),
        firstKB: first === undefined ? 0 : Math.round(first.bytes / 1024),
        stretches: stretches.length,
        largestKB: Math.max(0, ...stretches.map((message) => Math.round(message.bytes / 1024))),
        framesMeanwhile: slow.messages.filter((message) => !isStretch(message.data) && (last === undefined || message.at <= last.at)).length,
        dropped: slow.closed,
      })
      slow.socket.close()
      link.close()
      await sleep(QUIET ? 300 : 2_000)
    }
  }
  fast.socket.close()
  console.log(JSON.stringify({ origin: ORIGIN.href, mbps: MBPS, quiet: QUIET, newestFirst: NEWEST_FIRST, results }, null, 1))
  process.exit(0)
}

void main()
