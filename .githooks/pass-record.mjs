/**
 * Remembers which test files passed on which exact inputs, so a commit does not run a
 * test again that already passed on the same code: the check a Session runs before it
 * reports, its commit, and the run after a rebase that moved unrelated files.
 *
 * The key of a test file is a hash over the git blobs of everything it can read:
 * - the static import closure of the test and of its package's Vitest config and setup
 * - every tracked file a string in that closure names, with its own closure when the
 *   code around it starts processes
 * - every file no import graph can follow (lockfile, manifests, tsconfigs, SQL, JSON,
 *   assets, scripts, these hooks), so a change there runs every test again
 * - Node, the platform and the few environment variables that steer a test run; no other
 *   setting reaches the tests (`testEnv`)
 *
 * A closure that reads the repository in a way this module cannot follow (a path built
 * from `import.meta` or the working directory, a computed import, an import that
 * resolves to nothing) is keyed on the whole tree: any change runs that test again.
 * `RUNTIME_INPUTS` lists the audited exceptions. When a key cannot be made at all, the
 * test runs. Only the files of a suite that passed are recorded, never a failure.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FORMAT = 1
/** A pass older than this runs again, against slow drift outside the repository (tools, the system). */
export const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000

const GRAPH_FILE_RE = /^(?:apps|packages)\/.*\.(?:[cm]?[jt]sx?|css)$/
const CODE_RE = /\.[cm]?[jt]sx?$/
const VITEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/
const NODE_REQUIRE_RE = /createRequire\(\s*(?:import\.meta\.url|__filename)\s*\)\(\s*['"]node:/g
/** Code that finds files from its own location, the working directory or the server's folder. */
const ANCHOR_RE = /import\.meta\.(?:dirname|filename|url|glob|resolve)\b|\b__dirname\b|\b__filename\b|process\.cwd\b|\bINIT_CWD\b|env\.PWD\b|\btestPath\b|\bSERVER_ROOT\b|\bserverFile\(|\bcheckoutFile\(|\bcheckoutServerDir\(/
/** A file call on a path relative to the working directory. */
const RELATIVE_READ_RE = /(?:path\.resolve|\b(?:readFile|readdir|l?stat|exists|access|opendir|cp|copyFile|createReadStream)(?:Sync)?|\bopenSync)\(\s*['"`](?!utf-?8|[/$'"`])/
const FILE_CALL_RE = /\b(?:readFile|readdir|l?stat|exists|access|open|opendir|cp|copyFile|createReadStream|spawn|execFile|fork)(?:Sync)?\(/
const COMPUTED_IMPORT_RE = /(?<![.\w])(?:import|require)\(\s*[^'"\s)]/
const RUNS_FILE_RE = /\b(?:spawn|execFile|fork)(?:Sync)?\(|(?<!\.)\bexec(?:Sync)?\(|\bnew Worker\(/
const COMMENT_LINE_RE = /^\s*(?:\/\/|\/?\*).*$/gm
const STRING_RE = /(['"`])([^'"`\n\\$]{1,200})\1/g
/** Environment that steers a test run. Values are hashed into every key, never stored. */
const ENV_NAMES = ['CI', 'LANG', 'LC_ALL', 'LC_CTYPE', 'NODE_ENV', 'NODE_OPTIONS', 'TZ']
/** Where this machine keeps things. `HOOK_TEST_` steers the hook's own test. */
const MACHINE_ENV_RE = /^(?:PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TERM|SSH_AUTH_SOCK|HOOK_TEST_\w+)$/

/**
 * The environment tests run in: the names above and nothing else. A setting of whoever
 * commits (`MANOR_*`, a provider key) would change a result that the key does not know of,
 * and a Session and the commit after Confirm have different ones.
 */
export const testEnv = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => ENV_NAMES.includes(name) || MACHINE_ENV_RE.test(name)))

/**
 * Source files that do find files at runtime, read by hand. `inputs` names the code they
 * reach beyond their imports; whatever is not code is in every key already. `reads` is
 * the fingerprint of the lines that locate files: when those lines change, the entry no
 * longer counts and the tests are keyed on the whole tree until someone reads it again.
 * `passRecord.test.ts` fails on a stale entry and prints the new fingerprint.
 */
export const RUNTIME_INPUTS = {
  // Paths handed to others; each caller is judged on its own.
  'apps/server/src/serverRoot.ts': { reads: '9c2f03141217', inputs: [] },
  // The data folder, which no test reads from the repository, and auto-runtime.json.
  'apps/server/src/paths.ts': { reads: '8a122f739921', inputs: [] },
  'apps/server/src/autoRules.ts': { reads: 'cc055a5b93da', inputs: [] },
  // A font out of node_modules, fixed by the lockfile.
  'apps/server/src/deliveredPageView.ts': { reads: '287b498e8e82', inputs: [] },
  // The .env of a checkout, never tracked.
  'apps/server/src/envFiles.ts': { reads: 'ff1723536b04', inputs: [] },
  // The SQL migrations.
  'apps/server/src/stores/sqliteDatabase.ts': { reads: '4638d431f3a9', inputs: [] },
  // Repository paths as sample data in scripted turns; it opens none of them.
  'apps/server/src/drivers/mockDriver.ts': { reads: '651cdde6314b', inputs: [] },
  // Names the connector server a child process runs.
  'apps/server/src/mcp/browserAttachment.ts': { reads: '553087b6a74d', inputs: [/^apps\/server\/src\/mcp\/[^/]+Mcp\.ts$/] },
  // Build config of the web package: node_modules, which files the compiler takes, and what
  // keys their kept output: the installed lockfile, itself and two files it imports. The two
  // pages it names are read by a build only, never by a test.
  'apps/web/vite.config.ts': { reads: '0c563c0eb3a1', inputs: [] },
  'apps/web/hugeiconsDeepImports.ts': { reads: '96795881d07c', inputs: [] },
  'apps/web/reactCompiler.ts': { reads: 'e3b0c44298fc', inputs: [] },
}

const sha = (value) => createHash('sha256').update(value).digest('hex')

/** Fingerprint of the lines of a file that locate or open files. */
export function readsFingerprint(src) {
  const lines = src.split('\n').filter((line) => ANCHOR_RE.test(line) || FILE_CALL_RE.test(line)).map((line) => line.trim())
  return sha(lines.join('\n')).slice(0, 12)
}

/** Parses `git ls-files --stage -z`: repo path to mode and blob id. */
export function parseIndex(raw) {
  const blobs = new Map()
  for (const entry of raw.split('\0')) {
    if (entry === '') continue
    const match = /^(\d+) ([0-9a-f]+) (\d)\t([\s\S]+)$/.exec(entry)
    // A conflict stage means the index is not one tree. No key can be trusted then.
    if (match === null || match[3] !== '0') return null
    blobs.set(match[4], `${match[1]} ${match[2]}`)
  }
  return blobs.size === 0 ? null : blobs
}

const inside = (rel) => rel !== '' && rel !== '..' && !rel.startsWith('../') && !path.posix.isAbsolute(rel)

/**
 * Computes the key of a test file for one snapshot. `graph` is the planner's own
 * reader: `textOf(rel)` gives a file's source, `importsOf(rel)` each specifier with the
 * file it resolves to or null, and `packages` the workspace packages.
 */
export function createKeys({ blobs, changedFiles, graph, scanners, env = process.env, runtimeInputs = RUNTIME_INPUTS }) {
  const tracked = [...blobs.keys()].sort()
  const dirs = new Set()
  for (const rel of tracked) {
    for (let dir = path.posix.dirname(rel); dir !== '.' && !dirs.has(dir); dir = path.posix.dirname(dir)) dirs.add(dir)
  }
  const digest = (files) => sha(files.map((rel) => `${rel}\0${blobs.get(rel)}\n`).join(''))
  const wholeTree = digest(tracked)
  const scannerTests = new Set(scanners)

  // Everything the import graph cannot follow counts for every test. Markdown and the
  // agents' own folders stay out: a test that reads those does it by path, which keys it
  // on the whole tree.
  const everywhere = digest(tracked.filter((rel) => {
    if (GRAPH_FILE_RE.test(rel) || rel.endsWith('.md')) return false
    return !rel.includes('/') || /^(?:apps|packages|patches|scripts|\.githooks)\//.test(rel)
  }))
  const machine = sha(JSON.stringify([
    FORMAT, process.version, process.platform, process.arch, os.release(), ENV_NAMES.map((name) => env[name] ?? null),
  ]))

  const packageOf = (rel) => graph.packages.find((pkg) => rel.startsWith(`${pkg.dir}/`))
  const facts = new Map()
  /** What one file adds: the files it reaches, and whether that is all it can reach. */
  const factsOf = (rel) => {
    const known = facts.get(rel)
    if (known !== undefined) return known
    const src = graph.textOf(rel)
    const code = src.replace(COMMENT_LINE_RE, '')
    // `next` is followed further, `named` counts for its own content only.
    const next = new Set()
    const named = new Set()
    let opaque = COMPUTED_IMPORT_RE.test(code)
    for (const { spec, target } of graph.importsOf(rel)) {
      if (target !== null) next.add(target)
      else if (graph.packages.some((pkg) => spec === pkg.name || spec.startsWith(`${pkg.name}/`)) || /^[@~#]\//.test(spec)) opaque = true
      else if (/^\.{1,2}(?:\/|$)/.test(spec)) {
        const asset = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec.split('?')[0]))
        // An asset import: the file is tracked and already in every key.
        if (!blobs.has(asset) || GRAPH_FILE_RE.test(asset)) opaque = true
      }
    }
    const audited = runtimeInputs[rel]
    if (audited !== undefined && audited.reads === readsFingerprint(src)) {
      for (const pattern of audited.inputs) for (const file of tracked) if (pattern.test(file)) next.add(file)
    } else {
      if (ANCHOR_RE.test(code.replace(NODE_REQUIRE_RE, '')) || RELATIVE_READ_RE.test(code)) opaque = true
      const reached = RUNS_FILE_RE.test(code) ? next : named
      const bases = ['', packageOf(rel)?.dir ?? '', path.posix.dirname(rel)]
      for (const [, , text] of code.matchAll(STRING_RE)) {
        if (!/[./]/.test(text) || !/\w/.test(text) || /\s/.test(text) || text.startsWith('/')) continue
        for (const base of bases) {
          const at = path.posix.normalize(path.posix.join(base, text)).replace(/\/$/, '')
          if (!inside(at)) continue
          if (blobs.has(at)) reached.add(at)
          else if (text.includes('/') && dirs.has(at)) {
            for (const file of tracked) if (file.startsWith(`${at}/`)) reached.add(file)
          }
        }
      }
    }
    const result = { next, named, opaque, usesChangedFiles: src.includes('MANOR_HOOK_CHANGED_FILES') }
    facts.set(rel, result)
    return result
  }

  const configs = new Map()
  const configFiles = (pkg) => {
    let files = configs.get(pkg.dir)
    if (files === undefined) {
      const own = /^(?:vite(?:st)?\.(?:config|workspace)\.[^/]+|test\/setup\.[^/]+)$/
      files = tracked.filter((rel) => rel.startsWith(`${pkg.dir}/`) && own.test(rel.slice(pkg.dir.length + 1)))
      configs.set(pkg.dir, files)
    }
    return files
  }

  const keyOver = (pkg, name, files, usesChangedFiles) => sha(JSON.stringify([
    machine, everywhere, pkg.name, pkg.testScript, name, files, usesChangedFiles ? [...changedFiles].sort() : null,
  ])).slice(0, 40)

  return {
    /** Key of one test file of a Vitest package, or null when it cannot be made. */
    testFile(pkg, rel) {
      if (!blobs.has(rel)) return null
      const seen = new Set([rel, ...configFiles(pkg)])
      const inputs = new Set()
      let opaque = scannerTests.has(rel)
      let usesChangedFiles = false
      for (const file of seen) {
        if (!GRAPH_FILE_RE.test(file) || !CODE_RE.test(file)) continue
        const found = factsOf(file)
        opaque ||= found.opaque
        usesChangedFiles ||= found.usesChangedFiles
        for (const next of found.next) seen.add(next)
        for (const file of found.named) inputs.add(file)
      }
      for (const file of seen) inputs.add(file)
      return keyOver(pkg, rel, opaque ? wholeTree : digest([...inputs].sort()), usesChangedFiles)
    },
    /** Key of a suite whose script decides itself what it runs: the whole tree. */
    suite(pkg) {
      return keyOver(pkg, '', wholeTree, true)
    },
    /** The test files Vitest finds in a package, repo relative. */
    testFiles(pkg) {
      const within = pkg.vitestDir ? `${pkg.dir}/${pkg.vitestDir}/` : `${pkg.dir}/`
      return tracked.filter((rel) => rel.startsWith(within) && VITEST_FILE_RE.test(rel) && !/(?:^|\/)(?:node_modules|\.git|\.review)\//.test(rel))
    },
  }
}

/** The passes of earlier runs. An unreadable or damaged record counts as empty. */
export function loadPasses(file, now = Date.now()) {
  const passes = new Map()
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    if (saved.format !== FORMAT) return passes
    for (const [key, at] of Object.entries(saved.passes)) {
      if (typeof at === 'number' && at <= now && now - at < MAX_AGE_MS) passes.set(key, at)
    }
  } catch {
    passes.clear()
  }
  return passes
}

/** Adds passes. The hook lock keeps two runs from writing at once, the rename a reader from half a file. */
export function savePasses(file, keys, now = Date.now()) {
  if (keys.length === 0) return
  try {
    const passes = loadPasses(file, now)
    for (const key of keys) passes.set(key, now)
    mkdirSync(path.dirname(file), { recursive: true })
    const next = `${file}.${process.pid}`
    writeFileSync(next, JSON.stringify({ format: FORMAT, passes: Object.fromEntries(passes) }))
    renameSync(next, file)
  } catch {
    // Without a record the tests simply run again.
  }
}

/**
 * Splits a planned suite in what already passed and what still has to run. Returns the
 * keys to record once it passes. A test without a key always runs and is never recorded.
 */
export function splitSuite(pkg, workspacePkg, keys, passes) {
  if (!workspacePkg.isVitest) {
    const key = keys.suite(workspacePkg)
    return passes.has(key) ? { run: null, passed: 1, record: [] } : { run: pkg, passed: 0, record: [key] }
  }
  const prefix = workspacePkg.vitestDir ? `${pkg.dir}/${workspacePkg.vitestDir}/` : `${pkg.dir}/`
  const files = pkg.mode === 'full' ? keys.testFiles(workspacePkg) : pkg.files.map((file) => `${prefix}${file}`)
  if (files.length === 0) return { run: pkg, passed: 0, record: [] }
  const open = []
  const record = []
  for (const rel of files) {
    const key = keys.testFile(workspacePkg, rel)
    if (key !== null && passes.has(key)) continue
    open.push(rel)
    if (key !== null) record.push(key)
  }
  const passed = files.length - open.length
  if (open.length === 0) return { run: null, passed, record }
  if (passed === 0) return { run: pkg, passed, record }
  return { run: { ...pkg, mode: 'files', files: open.map((rel) => rel.slice(prefix.length)) }, passed, record }
}
