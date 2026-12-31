import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { WIRE_VERSION } from '@manor/contracts'
import { checkoutServerDir, hasCheckoutServerDir } from '../src/serverRoot.js'
import { freePort, serverDir, withoutCheckoutSettings } from './serverProcess.js'

const REPO = path.resolve(serverDir, '../..')
const STABLE_SERVE = path.join(serverDir, 'scripts/stable-serve.sh')

let activeChild: ChildProcess | undefined
let tmpRoot: string | undefined

afterEach(() => {
  activeChild?.kill('SIGKILL')
  activeChild = undefined
  if (tmpRoot !== undefined) {
    rmSync(tmpRoot, { recursive: true, force: true })
    tmpRoot = undefined
  }
})

async function waitForHealth(port: number, child: ChildProcess, getLog: () => string, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}):\n${getLog()}`)
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`)
      if (res.ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Server did not answer /health within ${timeoutMs}ms:\n${getLog()}`)
}

async function stopCleanly(child: ChildProcess): Promise<number | null> {
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('Server did not exit on SIGTERM'))
    }, 10_000)
    child.once('exit', (code) => {
      clearTimeout(timer)
      resolve(code)
    })
    child.kill('SIGTERM')
  })
}

async function runMockTurn(port: number, token: string): Promise<{ botId: string; chatCount: number }> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?wire=${WIRE_VERSION}&token=${token}`)
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error('Timed out waiting for mock turn reply'))
    }, 15_000)
    socket.once('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    let created = false
    let chatted = false
    let chatCount = 0
    socket.on('message', (raw) => {
      const frame = JSON.parse(String(raw)) as {
        type: string
        bots?: { id: string }[]
        chats?: unknown[]
        event?: { type: string; botId?: string }
      }
      if (frame.type === 'directory') chatCount = frame.chats?.length ?? 0
      if (frame.type === 'roster' && (frame.bots?.length ?? 0) === 0 && !created) {
        created = true
        socket.send(JSON.stringify({
          type: 'save_bot',
          requestId: 'stable-agent-1',
          bot: { name: 'Marlow', color: '#8B7EC8', character: 'You are Marlow.', driver: 'claude', allowedTools: [], mcpServers: [], memoryScope: false, isCos: true },
        }))
      }
      const botId = frame.type === 'roster' ? frame.bots?.[0]?.id : undefined
      if (botId !== undefined && !chatted) {
        chatted = true
        socket.send(JSON.stringify({ type: 'create_chat', kind: 'dm', memberIds: [botId], openingMessage: { text: 'Hello built server' } }))
      }
      if (frame.type === 'event' && frame.event?.type === 'bot_message' && frame.event.botId !== undefined) {
        clearTimeout(timer)
        socket.close()
        resolve({ botId: frame.event.botId, chatCount })
      }
    })
  })
}

describe('checkoutServerDir', () => {
  it('resolves MANOR_CHECKOUT_SERVER_DIR when set and falls back otherwise', () => {
    expect(hasCheckoutServerDir({})).toBe(false)
    expect(hasCheckoutServerDir({ MANOR_CHECKOUT_SERVER_DIR: '   ' })).toBe(false)
    expect(hasCheckoutServerDir({ MANOR_CHECKOUT_SERVER_DIR: '/tmp/fake-server' })).toBe(true)
    expect(checkoutServerDir({ MANOR_CHECKOUT_SERVER_DIR: '/tmp/fake-server' })).toBe(path.resolve('/tmp/fake-server'))
  })
})

describe('stable-serve.sh built server lifecycle', () => {
  it('builds on demand, reads checkout .env, runs a turn, loads compiled MCP connectors, restarts cleanly, and rebuilds when stale', async () => {
    tmpRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'manor-stable-srv-')))
    const home = path.join(tmpRoot, 'home')
    const dataDir = path.join(home, '.manor')
    const checkoutDir = path.join(tmpRoot, 'checkout-server')
    const bundleDir = path.join(tmpRoot, 'stable-bundle')
    mkdirSync(dataDir, { recursive: true })
    mkdirSync(checkoutDir, { recursive: true })

    const port = await freePort()
    const checkoutMemory = path.join(tmpRoot, 'checkout-memory')
    const dataMemory = path.join(tmpRoot, 'data-memory')
    const dataVault = path.join(tmpRoot, 'data-vault')
    mkdirSync(dataVault, { recursive: true })
    // Checkout .env must be read first and win over dataDir/.env, while keys only in
    // dataDir/.env still load (fixing the bundled-server .env trap).
    writeFileSync(path.join(checkoutDir, '.env'), `MANOR_MEMORY_DIR=${checkoutMemory}\n`)
    writeFileSync(path.join(dataDir, '.env'), `MANOR_MEMORY_DIR=${dataMemory}\nMANOR_VAULT_DIR=${dataVault}\n`)

    const baseEnv: NodeJS.ProcessEnv = {
      ...withoutCheckoutSettings(),
      PATH: process.env.PATH ?? '',
      HOME: home,
      MANOR_HOST: '127.0.0.1',
      MANOR_PORT: String(port),
      MANOR_DATA_DIR: dataDir,
      MANOR_WEB_DIST: '',
      MANOR_DRIVER: 'mock',
      MANOR_ROUTINES: 'off',
      MANOR_STABLE_BUNDLE_DIR: bundleDir,
      MANOR_CHECKOUT_SERVER_DIR: checkoutDir,
    }
    delete baseEnv.MANOR_MEMORY_DIR
    delete baseEnv.MANOR_VAULT_DIR

    let log1 = ''
    activeChild = spawn('/bin/bash', [STABLE_SERVE], {
      cwd: REPO,
      env: baseEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    activeChild.stdout?.on('data', (d) => { log1 += String(d) })
    activeChild.stderr?.on('data', (d) => { log1 += String(d) })

    await waitForHealth(port, activeChild, () => log1)
    expect(log1).toContain('rebuilding server bundle (missing bundle)')
    expect(log1).toContain('mode=built')
    expect(log1).toContain(`:${port}/ws`)
    // Checkout .env won for MANOR_MEMORY_DIR, and data .env filled MANOR_VAULT_DIR.
    expect(existsSync(path.join(checkoutMemory, 'soul.md'))).toBe(true)
    expect(existsSync(path.join(dataMemory, 'soul.md'))).toBe(false)
    expect(log1).toContain('vault "data-vault" is open')

    // Compiled MCP connectors ship inside the bundle and respond to JSON-RPC initialize.
    for (const mcpName of ['mailMcp.mjs', 'calendarMcp.mjs', 'remindersMcp.mjs', 'codexComputerMcp.mjs', 'effectProxyMcp.mjs']) {
      expect(existsSync(path.join(bundleDir, 'mcp', mcpName))).toBe(true)
    }
    // Probe calendarMcp.mjs over stdio initialize to prove the bundled connector executes cleanly.
    const initReply = execFileSync(
      process.execPath,
      [path.join(bundleDir, 'mcp', 'calendarMcp.mjs')],
      {
        input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })}\n`,
        encoding: 'utf8',
        timeout: 10_000,
      },
    )
    expect(initReply).toContain('"protocolVersion"')
    expect(initReply).toContain('"serverInfo"')

    // A chat turn works end to end over WebSocket.
    const token = readFileSync(path.join(dataDir, 'local-access-token'), 'utf8').trim()
    const turn1 = await runMockTurn(port, token)
    expect(turn1.botId).not.toBe('')

    // Clean restart on SIGTERM preserves DB state and does not rebuild when fresh.
    const exitCode = await stopCleanly(activeChild)
    activeChild = undefined
    expect(exitCode).toBe(143)
    expect(log1).toContain('signal=SIGTERM')

    let log2 = ''
    activeChild = spawn('/bin/bash', [STABLE_SERVE], {
      cwd: REPO,
      env: baseEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    activeChild.stdout?.on('data', (d) => { log2 += String(d) })
    activeChild.stderr?.on('data', (d) => { log2 += String(d) })
    await waitForHealth(port, activeChild, () => log2)
    expect(log2).not.toContain('rebuilding server bundle')
    expect(log2).toContain('mode=built')

    // Stored bot and chat survive the restart.
    const turn2 = await runMockTurn(port, token)
    expect(turn2.chatCount).toBeGreaterThanOrEqual(1)

    await stopCleanly(activeChild)
    activeChild = undefined

    // Make build-info.json older than server sources (works both in git checkouts and in
    // git-less pre-commit snapshots) and verify stable-serve.sh detects staleness and rebuilds.
    const buildInfoPath = path.join(bundleDir, 'build-info.json')
    const info = JSON.parse(readFileSync(buildInfoPath, 'utf8')) as { version: string; commit: string }
    const realCommit = info.commit
    if (realCommit !== 'unknown') {
      writeFileSync(buildInfoPath, JSON.stringify({ ...info, commit: '0000000000000000000000000000000000000000' }, null, 2))
    } else {
      const srcMtime = statSync(path.join(serverDir, 'src/main.ts')).mtimeMs
      const staleTime = new Date(srcMtime - 60_000)
      utimesSync(buildInfoPath, staleTime, staleTime)
    }

    let log3 = ''
    activeChild = spawn('/bin/bash', [STABLE_SERVE], {
      cwd: REPO,
      env: baseEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    activeChild.stdout?.on('data', (d) => { log3 += String(d) })
    activeChild.stderr?.on('data', (d) => { log3 += String(d) })
    await waitForHealth(port, activeChild, () => log3)
    if (realCommit !== 'unknown') {
      expect(log3).toContain('rebuilding server bundle (commit 0000000 != HEAD')
      const refreshed = JSON.parse(readFileSync(buildInfoPath, 'utf8')) as { commit: string }
      expect(refreshed.commit).toBe(realCommit)
    } else {
      expect(log3).toContain('rebuilding server bundle (source newer than bundle)')
    }

    await stopCleanly(activeChild)
    activeChild = undefined
  }, 300_000)
})

describe('stable-serve.sh with a tree that does not build', () => {
  it('starts the bundle it has, and stops only without one', () => {
    tmpRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'manor-stable-broken-')))
    const scripts = path.join(tmpRoot, 'apps/server/scripts')
    const bundle = path.join(tmpRoot, 'bundle')
    mkdirSync(scripts, { recursive: true })
    mkdirSync(path.join(bundle, 'dist'), { recursive: true })
    copyFileSync(STABLE_SERVE, path.join(scripts, 'stable-serve.sh'))
    writeFileSync(path.join(scripts, 'build-bundle.mjs'), "import { mkdirSync } from 'node:fs'\nmkdirSync(process.argv[2])\nthrow new Error('missing dependency')\n")
    writeFileSync(path.join(bundle, 'dist/main.mjs'), "console.log('last good server')\n")
    writeFileSync(path.join(bundle, 'build-info.json'), '{}')
    // Newer than the bundle, as after a commit that was not built yet.
    writeFileSync(path.join(tmpRoot, 'apps/server/package.json'), '{}')
    utimesSync(path.join(bundle, 'build-info.json'), new Date(0), new Date(0))
    const serve = () => spawnSync('bash', [path.join(scripts, 'stable-serve.sh')], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: tmpRoot, MANOR_STABLE_BUNDLE_DIR: bundle },
    })

    const kept = serve()
    expect(kept.stdout).toBe('last good server\n')
    expect(kept.status).toBe(0)
    expect(kept.stderr).toContain('did not build')
    expect(readdirSync(tmpRoot).sort()).toEqual(['apps', 'bundle'])

    rmSync(bundle, { recursive: true })
    expect(serve().status).not.toBe(0)
    expect(existsSync(bundle)).toBe(false)
  })
})
