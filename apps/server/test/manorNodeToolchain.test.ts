import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { parseToolchainConf, seedCompetingNodeBin, seedFakeManorNode } from './manorNodeFixture.js'

const REPO = fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/, '')
const ENSURE_SCRIPT = path.join(REPO, 'scripts', 'ensure-node.sh')
const CONF_PATH = path.join(REPO, 'scripts', 'node-toolchain.conf')
const INSTALL_STABLE = path.join(REPO, 'apps', 'server', 'scripts', 'install-stable-agent.sh')
const INSTALL_BACKUP = path.join(REPO, 'apps', 'server', 'scripts', 'install-backup-agent.sh')
const RECORD_MEMORY = path.join(REPO, 'scripts', 'record-memory.mjs')

function makeFakeArchives(root: string, opts: { nodeVersion: string; pnpmVersion: string; arch: string; badTarEntry?: boolean }) {
  const distDir = path.join(root, 'dist', `v${opts.nodeVersion}`)
  const npmDir = path.join(root, 'registry', 'pnpm', '-')
  mkdirSync(distDir, { recursive: true })
  mkdirSync(npmDir, { recursive: true })

  // Fake Node tarball whose bin/node delegates to the test runner's real Node for -e,
  // and prints the pinned version for -v.
  const nodeStage = path.join(root, 'stage-node', `node-v${opts.nodeVersion}-darwin-${opts.arch}`)
  mkdirSync(path.join(nodeStage, 'bin'), { recursive: true })
  writeFileSync(
    path.join(nodeStage, 'bin', 'node'),
    `#!/bin/sh
if [ "\${1:-}" = "-v" ]; then echo "v${opts.nodeVersion}"; exit 0; fi
exec "${process.execPath}" "$@"
`,
  )
  chmodSync(path.join(nodeStage, 'bin', 'node'), 0o755)

  const nodeArchive = path.join(distDir, `node-v${opts.nodeVersion}-darwin-${opts.arch}.tar.gz`)
  execFileSync('/usr/bin/tar', ['-czf', nodeArchive, '-C', path.join(root, 'stage-node'), `node-v${opts.nodeVersion}-darwin-${opts.arch}`])

  // Fake pnpm tarball with bin/pnpm.cjs and bin/pnpx.cjs.
  const pnpmStage = path.join(root, 'stage-pnpm', 'package')
  mkdirSync(path.join(pnpmStage, 'bin'), { recursive: true })
  writeFileSync(
    path.join(pnpmStage, 'bin', 'pnpm.cjs'),
    `if (process.argv[2] === '-v') { console.log(${JSON.stringify(opts.pnpmVersion)}); process.exit(0); }
console.log(JSON.stringify({ execPath: process.execPath, pathFirst: (process.env.PATH || '').split(':')[0], argv: process.argv.slice(2) }));
`,
  )
  writeFileSync(
    path.join(pnpmStage, 'bin', 'pnpx.cjs'),
    `console.log('pnpx-ok');\n`,
  )
  const pnpmArchive = path.join(npmDir, `pnpm-${opts.pnpmVersion}.tgz`)
  if (opts.badTarEntry) {
    const evilDir = path.join(root, 'evil-src')
    mkdirSync(evilDir, { recursive: true })
    writeFileSync(path.join(evilDir, 'bad.txt'), 'nope')
    execFileSync('/usr/bin/tar', ['-czf', pnpmArchive, '-C', evilDir, '../evil-src/bad.txt'])
  } else {
    execFileSync('/usr/bin/tar', ['-czf', pnpmArchive, '-C', path.join(root, 'stage-pnpm'), 'package'])
  }

  const nodeSha256 = createHash('sha256').update(readFileSync(nodeArchive)).digest('hex')
  const pnpmSha512 = createHash('sha512').update(readFileSync(pnpmArchive)).digest('base64')

  const confPath = path.join(root, 'node-toolchain.conf')
  writeFileSync(
    confPath,
    [
      `NODE_VERSION=${opts.nodeVersion}`,
      `NODE_SHA256_DARWIN_ARM64=${nodeSha256}`,
      `NODE_SHA256_DARWIN_X64=${nodeSha256}`,
      `PNPM_VERSION=${opts.pnpmVersion}`,
      `PNPM_SHA512=${pnpmSha512}`,
      '',
    ].join('\n'),
  )

  return {
    confPath,
    nodeDistUrl: `file://${path.join(root, 'dist')}`,
    npmRegistryUrl: `file://${path.join(root, 'registry')}`,
    nodeArchive,
    pnpmArchive,
  }
}

/** Fails if a generated LaunchAgent points at any Node or pnpm outside Manor's own tools bin. */
function assertLaunchAgentUsesManorNode(plistXml: string, expectedManorBin: string, forbiddenPrefix: string): void {
  const pathMatch = plistXml.match(/<key>PATH<\/key>\s*<string>([^<]+)<\/string>/)
  expect(pathMatch?.[1]).toBeTruthy()
  const pathDirs = pathMatch![1]!.split(':')
  expect(pathDirs[0]).toBe(expectedManorBin)
  expect(plistXml).not.toContain(forbiddenPrefix)

  const argsBlock = plistXml.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] ?? ''
  const programArgs = [...argsBlock.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]!)
  expect(programArgs.length).toBeGreaterThan(0)
  const first = programArgs[0]!
  if (first !== '/bin/bash') {
    expect(first.startsWith(`${expectedManorBin}/`)).toBe(true)
  }
}

const tempRoots: string[] = []
const makeTemp = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempRoots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('node-toolchain.conf pin', () => {
  it('pins a Node 22+ version, valid checksums, and matches package.json packageManager', () => {
    const conf = parseToolchainConf(CONF_PATH)
    expect(conf.NODE_VERSION).toMatch(/^22\.\d+\.\d+$/)
    expect(conf.NODE_SHA256_DARWIN_ARM64).toMatch(/^[0-9a-f]{64}$/)
    expect(conf.NODE_SHA256_DARWIN_X64).toMatch(/^[0-9a-f]{64}$/)
    expect(Buffer.from(conf.PNPM_SHA512 ?? '', 'base64').length).toBe(64)

    const rootPkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8')) as { packageManager?: string }
    expect(rootPkg.packageManager).toBe(`pnpm@${conf.PNPM_VERSION}`)
  })
})

describe('root scripts', () => {
  it('never build a page for a test server into the folder the live server serves', () => {
    const { scripts } = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    const testBuilds = Object.values(scripts).filter((script) => script.includes('VITE_MANOR_WS=') && /\bbuild\b/.test(script))
    expect(testBuilds).toHaveLength(2)
    for (const script of testBuilds) {
      const outDir = /--outDir (\/tmp\/\S+)/.exec(script)?.[1]
      expect(outDir).toBeDefined()
      expect(script).toContain(`MANOR_WEB_DIST=${outDir} `)
    }
  })
})

describe('ensure-node.sh', () => {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'

  it('installs from verified archives on a bare PATH, reuses offline, and isolates pnpm from other PATH entries', () => {
    const root = makeTemp('manor-node-ok-')
    const toolsDir = path.join(root, 'tools')
    const archives = makeFakeArchives(root, { nodeVersion: '22.99.1', pnpmVersion: '10.99.1', arch })

    // Run with bare system PATH (no preinstalled node or pnpm on PATH at all).
    const binDir = execFileSync('/bin/bash', [ENSURE_SCRIPT, '--print-bin'], {
      env: {
        HOME: path.join(root, 'home'),
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        MANOR_TOOLS_DIR: toolsDir,
        MANOR_NODE_TOOLCHAIN_CONF: archives.confPath,
        MANOR_NODE_DIST_URL: archives.nodeDistUrl,
        MANOR_NPM_REGISTRY_URL: archives.npmRegistryUrl,
      },
      encoding: 'utf8',
    }).trim()

    expect(binDir).toBe(path.join(toolsDir, 'node', 'current', 'bin'))
    expect(readlinkSync(path.join(toolsDir, 'node', 'current'))).toBe('v22.99.1')
    expect(existsSync(path.join(binDir, 'node'))).toBe(true)
    expect(existsSync(path.join(binDir, 'pnpm'))).toBe(true)

    // Second call must reuse the installed toolchain completely offline without touching URLs.
    const binDirAgain = execFileSync('/bin/bash', [ENSURE_SCRIPT, '--print-bin'], {
      env: {
        HOME: path.join(root, 'home'),
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        MANOR_TOOLS_DIR: toolsDir,
        MANOR_NODE_TOOLCHAIN_CONF: archives.confPath,
        MANOR_NODE_DIST_URL: 'file:///nonexistent-dist',
        MANOR_NPM_REGISTRY_URL: 'file:///nonexistent-registry',
      },
      encoding: 'utf8',
    }).trim()
    expect(binDirAgain).toBe(binDir)

    // Calling Manor's pnpm shim with another app's node first on PATH still puts Manor's bin first.
    const otherBin = path.join(root, 'other-app', 'node', 'bin')
    mkdirSync(otherBin, { recursive: true })
    writeFileSync(path.join(otherBin, 'node'), '#!/bin/sh\necho WRONG_NODE >&2; exit 99\n')
    chmodSync(path.join(otherBin, 'node'), 0o755)

    const out = execFileSync(path.join(binDir, 'pnpm'), ['probe'], {
      env: { PATH: `${otherBin}:/usr/bin:/bin` },
      encoding: 'utf8',
    })
    const parsed = JSON.parse(out) as { pathFirst: string; argv: string[] }
    expect(parsed.pathFirst).toBe(path.join(toolsDir, 'node', 'v22.99.1', 'bin'))
    expect(parsed.argv).toEqual(['probe'])
  })

  it('rejects a Node SHA-256 mismatch and leaves no partial install', () => {
    const root = makeTemp('manor-node-bad-sha256-')
    const toolsDir = path.join(root, 'tools')
    const archives = makeFakeArchives(root, { nodeVersion: '22.99.2', pnpmVersion: '10.99.2', arch })
    writeFileSync(archives.nodeArchive, 'tampered-bytes')

    const res = spawnSync('/bin/bash', [ENSURE_SCRIPT, '--print-bin'], {
      env: {
        HOME: path.join(root, 'home'),
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        MANOR_TOOLS_DIR: toolsDir,
        MANOR_NODE_TOOLCHAIN_CONF: archives.confPath,
        MANOR_NODE_DIST_URL: archives.nodeDistUrl,
        MANOR_NPM_REGISTRY_URL: archives.npmRegistryUrl,
      },
      encoding: 'utf8',
    })
    expect(res.status).not.toBe(0)
    expect(res.stderr).toContain('Node SHA-256 mismatch')
    expect(existsSync(path.join(toolsDir, 'node', 'current'))).toBe(false)
    expect(existsSync(path.join(toolsDir, 'node', 'v22.99.2'))).toBe(false)
  })

  it('rejects a pnpm SHA-512 mismatch and leaves no partial install', () => {
    const root = makeTemp('manor-node-bad-sha512-')
    const toolsDir = path.join(root, 'tools')
    const archives = makeFakeArchives(root, { nodeVersion: '22.99.3', pnpmVersion: '10.99.3', arch })
    writeFileSync(archives.pnpmArchive, 'tampered-pnpm')

    const res = spawnSync('/bin/bash', [ENSURE_SCRIPT, '--print-bin'], {
      env: {
        HOME: path.join(root, 'home'),
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        MANOR_TOOLS_DIR: toolsDir,
        MANOR_NODE_TOOLCHAIN_CONF: archives.confPath,
        MANOR_NODE_DIST_URL: archives.nodeDistUrl,
        MANOR_NPM_REGISTRY_URL: archives.npmRegistryUrl,
      },
      encoding: 'utf8',
    })
    expect(res.status).not.toBe(0)
    expect(res.stderr).toContain('pnpm SHA-512 integrity mismatch')
    expect(existsSync(path.join(toolsDir, 'node', 'current'))).toBe(false)
    expect(existsSync(path.join(toolsDir, 'node', 'v22.99.3'))).toBe(false)
  })

  it('rejects archives containing path traversal entries', () => {
    const root = makeTemp('manor-node-bad-tar-')
    const toolsDir = path.join(root, 'tools')
    const archives = makeFakeArchives(root, { nodeVersion: '22.99.4', pnpmVersion: '10.99.4', arch, badTarEntry: true })

    const res = spawnSync('/bin/bash', [ENSURE_SCRIPT, '--print-bin'], {
      env: {
        HOME: path.join(root, 'home'),
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        MANOR_TOOLS_DIR: toolsDir,
        MANOR_NODE_TOOLCHAIN_CONF: archives.confPath,
        MANOR_NODE_DIST_URL: archives.nodeDistUrl,
        MANOR_NPM_REGISTRY_URL: archives.npmRegistryUrl,
      },
      encoding: 'utf8',
    })
    expect(res.status).not.toBe(0)
    expect(res.stderr).toContain('unsafe archive entry')
    expect(existsSync(path.join(toolsDir, 'node', 'current'))).toBe(false)
  })

  it('never generates a LaunchAgent pointing at another app\'s Node or pnpm', () => {
    const root = makeTemp('manor-launchagents-')
    const home = path.join(root, 'home')
    const otherBin = seedCompetingNodeBin(root)
    const otherAppDir = path.join(root, 'other-app')
    const expectedBin = seedFakeManorNode(home)

    const pollutedEnv = {
      ...process.env,
      HOME: home,
      MANOR_TOOLS_DIR: '',
      PATH: `${otherBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    }

    const stableBuiltPlist = path.join(root, 'stable-built.plist')
    execFileSync('/bin/bash', [INSTALL_STABLE, '--built', '--plist', stableBuiltPlist], { env: pollutedEnv })
    assertLaunchAgentUsesManorNode(readFileSync(stableBuiltPlist, 'utf8'), expectedBin, otherAppDir)

    const stableSourcePlist = path.join(root, 'stable-source.plist')
    execFileSync('/bin/bash', [INSTALL_STABLE, '--source', '--plist', stableSourcePlist], { env: pollutedEnv })
    assertLaunchAgentUsesManorNode(readFileSync(stableSourcePlist, 'utf8'), expectedBin, otherAppDir)

    const backupPlist = path.join(root, 'backup.plist')
    execFileSync('/bin/bash', [INSTALL_BACKUP, '--plist', backupPlist], { env: pollutedEnv })
    assertLaunchAgentUsesManorNode(readFileSync(backupPlist, 'utf8'), expectedBin, otherAppDir)

    const memoryPlist = path.join(root, 'memory.plist')
    execFileSync(process.execPath, [RECORD_MEMORY, '--install', '--no-load', '--plist', memoryPlist, '--out', path.join(root, 'mem.jsonl')], {
      env: pollutedEnv,
      stdio: 'ignore',
    })
    assertLaunchAgentUsesManorNode(readFileSync(memoryPlist, 'utf8'), expectedBin, otherAppDir)
  })
})
