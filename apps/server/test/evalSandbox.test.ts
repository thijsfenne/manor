import { request } from 'node:http'
import { expect, it } from 'vitest'
// @ts-expect-error ESM script module without declaration file
import { egressProxy } from '../eval/sandbox.mjs'

it('refuses plain HTTP through the proxy and writes the host down', async () => {
  const refused: string[] = []
  const { server, port } = await egressProxy(refused)
  try {
    const status = await new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port, path: 'http://example.com:8080/page' }, (response) => { response.resume(); resolve(response.statusCode) })
        .on('error', reject).end()
    })
    expect(status).toBe(403)
    expect(refused).toEqual(['example.com'])
  } finally {
    server.close()
  }
})
