import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { callDriver, compactScreen, screenshotsOf, settleBeforeShots } from './maestro-driver.mjs'

const DRIVER_URL = new URL('./maestro-driver.mjs', import.meta.url).href
const folder = mkdtempSync(join(tmpdir(), 'maestro-driver-'))
const children = []
after(() => {
  for (const child of children) child.kill('SIGKILL')
  rmSync(folder, { recursive: true, force: true })
})

// Stands in for `maestro mcp`: says how many calls overlap, and dies on request.
const FAKE = join(folder, 'fake-maestro.mjs')
writeFileSync(FAKE, `
import { createInterface } from 'node:readline'
let open = 0
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  const answer = (result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
  if (method === 'initialize') return answer({})
  if (method !== 'tools/call') return
  if (params.name === 'die') process.exit(1)
  if (params.name === 'hang') return
  open += 1
  const overlap = open
  setTimeout(() => {
    open -= 1
    answer({ content: [{ type: 'text', text: 'a notice' }, { type: 'text', text: params.name + ' ' + overlap }], isError: params.name === 'fail' })
  }, 50)
})
`)

let runs = 0
async function serve(extra = '') {
  const socket = join(folder, `${++runs}.sock`)
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { existsSync } from 'node:fs'
    import { serveDriver } from ${JSON.stringify(DRIVER_URL)}
    serveDriver({ socket: ${JSON.stringify(socket)}, command: process.execPath, args: [${JSON.stringify(FAKE)}], env: process.env, cwd: ${JSON.stringify(folder)}, stillOurs: () => true, ${extra} })
  `], { stdio: 'inherit' })
  children.push(child)
  const ended = new Promise((resolve) => child.on('exit', resolve))
  for (let waited = 0; waited < 10_000 && !existsSync(socket); waited += 20) await sleep(20)
  return { socket, child, ended }
}

describe('the resident Maestro', () => {
  it('answers with Maestro\'s own answer, one call at a time, and passes a failure on', async () => {
    const { socket } = await serve()
    assert.deepEqual(await Promise.all(['tap', 'fail', 'look'].map((name) => callDriver(socket, { name }, 5_000))), [
      { text: 'tap 1', isError: false },
      { text: 'fail 1', isError: true },
      { text: 'look 1', isError: false },
    ])
  })

  it('ends with its Maestro and takes its socket along, so the next command starts a new one', async () => {
    const { socket, ended } = await serve()
    await assert.rejects(callDriver(socket, { name: 'die' }, 5_000))
    await ended
    assert.equal(existsSync(socket), false)
    await assert.rejects(callDriver(socket, { name: 'tap' }, 5_000), { code: 'ENOENT' })
  })

  it('ends when Maestro leaves a call unanswered, so later commands do not queue behind it', async () => {
    const { socket, ended } = await serve('answerMs: 300')
    assert.deepEqual(await callDriver(socket, { name: 'tap' }, 5_000), { text: 'tap 1', isError: false })
    await assert.rejects(callDriver(socket, { name: 'hang' }, 5_000), /stopped before it answered/)
    await ended
    assert.equal(existsSync(socket), false)
  })

  it('ends by itself once its run lost the lease', async () => {
    const { socket, ended } = await serve('stillOurs: () => false, everyMs: 50')
    await ended
    assert.equal(existsSync(socket), false)
  })

  it('stops on the signal cleanup sends', async () => {
    const { socket, child, ended } = await serve()
    child.kill('SIGTERM')
    await ended
    assert.equal(existsSync(socket), false)
  })
})

describe('the screen as text', () => {
  it('has one line per element, its state, and no system bars', () => {
    assert.equal(compactScreen({ elements: [{
      b: '[0,0][402,874]',
      a11y: 'Manor',
      c: [
        { b: '[1,1][2,2]', a11y: 'Agents', txt: 'Agents', selected: true },
        { b: '[1,1][2,2]', a11y: 'Agents', selected: true },
        { b: '[3,3][4,4]', a11y: 'Name', txt: 'Marlow', val: 'Marlow', hint: 'Your agent', enabled: false },
        { b: '[0,0][0,0]', a11y: 'Hidden' },
        { b: '[5,5][6,6]', a11y: 'Vertical scroll bar, 2 pages', txt: '0%' },
        { b: '[5,5][6,6]', txt: 'SSID, 3 of 3 Wi-Fi bars' },
        { b: '[5,5][6,6]', a11y: '100% battery power', txt: 'Not charging' },
      ],
    }] }), ['"Manor" [0,0][402,874]', '"Agents" [selected] [1,1][2,2]', '"Name" text="Marlow" hint="Your agent" [disabled] [3,3][4,4]'].join('\n'))
  })
})

describe('the screenshots of a flow', () => {
  it('finds both ways to write one', () => {
    assert.deepEqual(screenshotsOf('- tapOn: "A"\n- takeScreenshot: out/one\n- takeScreenshot:\n    path: "out/two.png"\n- back'), ['out/one', 'out/two.png'])
  })
})

it('a picture waits until the screen is at rest', () => {
  const flow = settleBeforeShots('- tapOn: "Back"\n- takeScreenshot: evidence/a\n')
  assert.equal(flow, '- tapOn: "Back"\n- waitForAnimationToEnd: { timeout: 3000 }\n- takeScreenshot: evidence/a\n')
  assert.deepEqual(screenshotsOf(flow), ['evidence/a'])
})
