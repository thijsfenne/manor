// The seatbelt profile and the only two ways out of a run: the model's own hosts through a
// CONNECT proxy, and Manor's tool servers through a proxy that can replace tool descriptions.
import { createServer, request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import os from 'node:os'
import path from 'node:path'

const MODEL_HOSTS = /(^|\.)(anthropic\.com|claude\.ai|claude\.com)$/
const q = (value) => JSON.stringify(value)

/** Everything a run may touch. `ports` are the loopback ports it may reach. */
export function profile({ run, source, ports, claude }) {
  const home = os.userInfo().homedir
  const readable = [run, source, path.join(import.meta.dirname, '../../..'), claude, ...['Library/Keychains', '.manor/tools/node', '.local/share/claude'].map((name) => path.join(home, name))]
  const above = (folder) => folder === '/' ? [] : [path.dirname(folder), ...above(path.dirname(folder))]
  return [
    '(version 1)', '(allow default)',
    '(deny file-write*)',
    `(allow file-write* (subpath ${q(run)}) (subpath ${q(path.join(home, 'Library/Keychains'))}) (subpath "/dev") (subpath "/private/var/folders") (regex #"^/private/tmp/zsh"))`,
    // Nothing of the user or of another run can be read, apart from the code, Node, the CLI and its sign-in.
    `(deny file-read-data (subpath ${q(home)}) (subpath "/private/tmp"))`,
    `(allow file-read-data ${readable.map((folder) => `(subpath ${q(folder)})`).join(' ')} (regex #"^/private/tmp/zsh"))`,
    // A shell reads the folders above its own to find where it stands: their names, not their files.
    `(allow file-read-data ${[...new Set(readable.flatMap(above))].map((folder) => `(literal ${q(folder)})`).join(' ')})`,
    // The checkout's own settings and keys stay out of a run.
    '(deny file-read-data (regex #"/\\.env(\\.[a-z]+)*$"))',
    `(allow file-read-metadata)`,
    '(deny network-outbound)',
    `(allow network-outbound (literal "/private/var/run/mDNSResponder") (subpath ${q(run)}) ${ports.map((port) => `(remote ip "localhost:${port}")`).join(' ')})`,
    '(deny process-exec (literal "/usr/bin/osascript") (literal "/usr/bin/open") (literal "/usr/bin/ssh") (literal "/usr/bin/shortcuts") (literal "/bin/launchctl") (subpath "/Applications"))',
    // Git on a Mac may live inside Xcode.
    '(allow process-exec (subpath "/Applications/Xcode.app/Contents/Developer"))',
    '(deny appleevent-send)',
    // A run may stop its own processes, never another program on this Mac.
    '(deny signal) (allow signal (target same-sandbox))',
  ].join('\n')
}

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))

const hostOf = (request) => (URL.canParse(request.url ?? '') ? new URL(request.url).hostname : (request.headers.host ?? ''))

/** Only TLS to the model's hosts leaves; every other address is written down and refused. */
export async function egressProxy(refused) {
  // Plain HTTP reaches a proxy as an absolute URL, not as a CONNECT.
  const server = createServer((request, response) => { refused.push(hostOf(request)); response.writeHead(403).end() })
  server.on('connect', (request, socket, head) => {
    const [host, port] = (request.url ?? '').split(':')
    if (!MODEL_HOSTS.test(host) || port !== '443') { refused.push(host); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return }
    const upstream = connect(443, host, () => { socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); upstream.write(head); upstream.pipe(socket); socket.pipe(upstream) })
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
  })
  return { server, port: await listen(server) }
}

/** Passes `/<server>/<encoded url>` on, with the descriptions of `overrides[server][tool]` put in place. */
export async function toolProxy(overrides, port) {
  const server = createServer((request, response) => {
    const [, name, encoded] = (request.url ?? '').split('/')
    let target
    let edits
    try { target = new URL(decodeURIComponent(encoded ?? '')); edits = overrides[decodeURIComponent(name)] } catch { response.writeHead(400).end(); return }
    // Only this run's own Manor: another server on this Mac may be the user's.
    if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(target.hostname) || target.port !== String(port)) { response.writeHead(403).end(); return }
    const upstream = httpRequest(target, { method: request.method, headers: { ...request.headers, host: target.host } }, (answer) => {
      const headers = { ...answer.headers }
      if (edits === undefined || headers['content-type']?.includes('event-stream')) { response.writeHead(answer.statusCode, headers); answer.pipe(response); return }
      const chunks = []
      answer.on('data', (chunk) => chunks.push(chunk)).on('end', () => {
        let body = Buffer.concat(chunks).toString()
        try {
          const message = JSON.parse(body)
          for (const tool of message.result?.tools ?? []) if (edits[tool.name] !== undefined) tool.description = edits[tool.name]
          body = JSON.stringify(message)
        } catch { /* not a JSON answer, passed on as it came */ }
        delete headers['content-length']; delete headers['transfer-encoding']
        response.writeHead(answer.statusCode, headers).end(body)
      })
    })
    upstream.on('error', () => response.destroy())
    request.pipe(upstream)
  })
  return { server, port: await listen(server) }
}
