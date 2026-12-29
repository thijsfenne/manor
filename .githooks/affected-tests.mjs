#!/usr/bin/env node
/**
 * Workspace-aware test selector for `.githooks/pre-commit`.
 *
 * Traces static imports across workspace package boundaries and pairs them with an
 * explicit registry of source-scanning / path-reading tests (checked by
 * `apps/server/test/hookCoverageRatchet.test.ts`), falling back to whole suites on
 * config, lockfile, harness or non-Vitest changes. Full suites stay in pre-push.
 */
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { extractFailedTests } from './hook-log.mjs'
import { RUNTIME_INPUTS, createKeys, loadPasses, parseIndex, savePasses, splitSuite, testEnv } from './pass-record.mjs'
import {
  ALL_SYMBOLS,
  analyzeModule,
  diffChangedValueExports,
  loadTypeScript,
  parseRuntimeEdges,
  propagateThroughModule,
  readHeadFile,
} from './symbol-diff.mjs'

const SOURCE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.css', '.json'])
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'])
const SKIP_DIRS = new Set(['node_modules', 'dist', '.review', '.git', 'ios', 'android', 'release', 'coverage', '.expo', 'eval'])
const TEST_FILE_RE = /\.test\.[^.]+$/
const FULL_SUITE_RATIO = 0.7

/**
 * Tests that inspect repository files on disk (via fs, child_process, or Babel) rather
 * than static ES imports. Each entry names the repo-relative test file and the paths,
 * prefixes (trailing `/`), globs (like `apps/<pkg>/package.json`), or test-file triggers it guards.
 */
export const SOURCE_SCANNERS = [
  { test: 'apps/desktop/src/bundledServer.test.ts', watches: ['apps/server/scripts/build-bundle.mjs', 'apps/desktop/src/bundledServer.ts', 'apps/server/src/main.ts'] },
  { test: 'apps/desktop/src/gpuMemoryCap.test.ts', watches: ['apps/desktop/src/main.ts'] },
  { test: 'apps/desktop/src/notchSurface.test.ts', watches: ['apps/desktop/native/notch/', 'apps/desktop/scripts/build-native-helper.sh'] },
  { test: 'apps/server/test/botConfig.test.ts', watches: ['.claude/agents/reviewer.md', '.codex/agents/reviewer.toml', '.claude/settings.json', '.codex/hooks.json'] },
  { test: 'apps/server/test/botNames.test.ts', watches: ['apps/server/sqlite/migrations/', 'apps/server/test/fixtures/manor-0.5.0.sql', 'apps/server/src/stores/sqliteDatabase.ts'] },
  { test: 'apps/server/test/antigravityDriver.test.ts', watches: ['apps/server/test/fixtures/fakeAgy.mjs'] },
  { test: 'apps/server/test/backupSqlite.test.ts', watches: ['apps/server/sqlite/migrations/', 'apps/server/src/backupSqlite.ts'] },
  { test: 'apps/server/test/bundleLazyImports.test.ts', watches: ['apps/server/src/', 'apps/server/scripts/build-bundle.mjs'] },
  { test: 'apps/server/test/childEnvRatchet.test.ts', watches: ['apps/server/src/'] },
  { test: 'apps/server/test/claudeDriver.test.ts', watches: ['apps/server/fixtures/', 'apps/server/bot-shell.sh'] },
  { test: 'apps/server/test/connectCardProxy.test.ts', watches: ['apps/server/src/mcp/effectProxyMcp.ts'] },
  { test: 'apps/server/test/effectProxyMcp.test.ts', watches: ['apps/server/src/mcp/effectProxyMcp.ts', 'apps/server/fixtures/fakeMcpServer.mjs'] },
  { test: 'apps/server/test/fetchTimeoutRatchet.test.ts', watches: ['apps/server/src/'] },
  { test: 'apps/server/test/helperCachingRatchet.test.ts', watches: ['apps/server/src/'] },
  { test: 'apps/server/test/hookCoverageRatchet.test.ts', watches: ['.githooks/affected-tests.mjs', '.githooks/symbol-diff.mjs', '.githooks/hook-log.mjs', '.githooks/pre-commit'], watchTestFiles: true },
  { test: 'apps/server/test/install-backup-agent.test.ts', watches: ['apps/server/scripts/install-backup-agent.sh', 'scripts/ensure-node.sh', 'scripts/node-toolchain.conf'] },
  { test: 'apps/server/test/install-stable-agent.test.ts', watches: ['apps/server/scripts/install-stable-agent.sh', 'scripts/ensure-node.sh', 'scripts/node-toolchain.conf'] },
  { test: 'apps/server/test/isRecordRatchet.test.ts', watches: ['apps/server/src/'] },
  { test: 'apps/server/test/manorNodeToolchain.test.ts', watches: ['scripts/ensure-node.sh', 'scripts/node-toolchain.conf', 'apps/server/scripts/install-stable-agent.sh', 'apps/server/scripts/install-backup-agent.sh', 'scripts/record-memory.mjs', 'package.json'] },
  { test: 'apps/server/test/memoryRecorder.test.ts', watches: ['scripts/record-memory.mjs', 'scripts/lib/memoryRecorder.mjs', 'scripts/ensure-node.sh', 'scripts/node-toolchain.conf'] },
  { test: 'apps/server/test/passRecord.test.ts', watches: ['.githooks/', ...Object.keys(RUNTIME_INPUTS)] },
  { test: 'apps/server/test/privateFile.test.ts', watches: ['apps/server/src/'] },
  { test: 'apps/server/test/publicChecks.test.ts', watches: ['scripts/check-public.sh', 'scripts/check-outgoing.sh', 'scripts/lib/private-names.sh'] },
  { test: 'apps/server/test/serverLifecycleLog.test.ts', watches: ['apps/server/src/main.ts'] },
  { test: 'apps/server/test/setLruRatchet.test.ts', watches: ['apps/server/src/'] },
  { test: 'apps/server/test/sqliteStore.test.ts', watches: ['apps/server/sqlite/migrations/', 'apps/server/src/stores/sqliteDatabase.ts'] },
  { test: 'apps/server/test/stableServer.test.ts', watches: ['apps/server/scripts/stable-serve.sh', 'apps/server/scripts/build-bundle.mjs', 'scripts/ensure-node.sh', 'scripts/node-toolchain.conf', 'apps/server/src/serverRoot.ts', 'apps/server/src/envFiles.ts', 'apps/server/src/paths.ts', 'apps/server/src/autoRules.ts'] },
  { test: 'apps/server/test/static.test.ts', watches: ['apps/web/index.html'] },
  { test: 'apps/server/test/typesafeRuntime.test.ts', watches: ['apps/server/auto-runtime.json', 'apps/server/src/'] },
  { test: 'apps/server/test/verifySkills.test.ts', watches: ['.cursor/skills/verify-manor/SKILL.md', '.cursor/skills/verify-manor-mobile/SKILL.md'] },
  { test: 'apps/web/test/browserLayers.test.ts', watches: ['apps/web/src/styles.css'] },
  { test: 'apps/web/test/colorThemes.test.ts', watches: ['apps/web/src/styles.css'] },
  { test: 'apps/web/test/englishUi.test.ts', watches: ['apps/web/src/', 'apps/mobile/src/', 'apps/desktop/src/', 'apps/server/src/', 'packages/client-runtime/src/'] },
  { test: 'apps/web/test/inboxMotion.test.ts', watches: ['apps/web/src/styles.css'] },
  { test: 'apps/web/test/phoneCompiledComponents.test.ts', watches: ['apps/mobile/src/'] },
  { test: 'apps/web/test/phoneEndlessMotion.test.ts', watches: ['apps/mobile/src/'] },
  { test: 'apps/web/test/phoneIconImports.test.ts', watches: ['apps/mobile/src/', 'packages/client-runtime/src/'] },
  { test: 'apps/web/test/phoneSidewaysScroll.test.ts', watches: ['apps/mobile/src/components/Markdown.tsx', 'apps/mobile/src/components/FoldedBody.tsx'] },
  { test: 'apps/web/test/reactCompiledFiles.test.ts', watches: ['apps/web/src/', 'apps/web/reactCompiler.ts'] },
  { test: 'apps/web/test/repoRules.test.ts', watches: ['apps/web/src/', '.claude/hooks/check-colors.sh', 'apps/*/package.json', 'packages/*/package.json'] },
  { test: 'apps/web/test/tableHeadMemory.test.ts', watches: ['apps/web/src/styles.css'] },
  { test: 'apps/web/test/typography.test.ts', watches: ['apps/web/src/'] },
]

/** Files whose `import.meta.url` is only used for `createRequire(import.meta.url)` (node:sqlite), not repo paths. */
const PATH_READ_ALLOWLIST = new Set([
  'apps/server/test/mailModule.test.ts',
])

const IMPORT_RE = /(?:^|[\r\n;])\s*(?:import|export)\s+(?:type\s+)?(?:[^'";{}]*(?:\{[^}]*\}\s*)?from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)|vi\.(?:(?:do)?[Mm]ock|importActual|importMock)\(\s*['"]([^'"]+)['"]|@import\s+['"]([^'"]+)['"]/g
const SIDE_EFFECT_IMPORT_RE = /(?:^|[\r\n;])\s*import\s*['"]/
const BROAD_EDGE_HINT_RE = /\*\s*(?:as\s|from\s)|import\s*\(|require\s*\(|vi\.(?:(?:do)?[Mm]ock|importActual|importMock)\s*\(/

/** In-process stat-keyed file cache so repeated planning calls in tests avoid re-reading 1,700+ files. */
const fileInfoCache = new Map()

function readCachedFile(absFile) {
  let st
  try {
    st = statSync(absFile)
  } catch {
    fileInfoCache.delete(absFile)
    return null
  }
  const key = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`
  const existing = fileInfoCache.get(absFile)
  if (existing && existing.key === key) return existing
  const src = readFileSync(absFile, 'utf8')
  const coarseSpecs = []
  IMPORT_RE.lastIndex = 0
  let match
  while ((match = IMPORT_RE.exec(src)) !== null) {
    const spec = match[1] || match[2] || match[3] || match[4] || match[5]
    if (spec) coarseSpecs.push(spec)
  }
  const hasBroadHint = BROAD_EDGE_HINT_RE.test(src) || SIDE_EFFECT_IMPORT_RE.test(src)
  const info = { key, src, coarseSpecs, hasBroadHint, runtimeEdges: undefined, analysis: undefined }
  fileInfoCache.set(absFile, info)
  return info
}

function toPosix(filePath) {
  return filePath.split(path.sep).join('/')
}

function isFile(filePath) {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

function walkFiles(dir, out) {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, out)
    else if (SOURCE_EXTS.has(path.extname(entry.name))) out.push(full)
  }
}

function loadWorkspacePackages(root) {
  const packages = []
  for (const group of ['apps', 'packages']) {
    const groupDir = path.join(root, group)
    if (!existsSync(groupDir)) continue
    for (const name of readdirSync(groupDir).sort()) {
      const dir = path.join(groupDir, name)
      const manifestPath = path.join(dir, 'package.json')
      if (!isFile(manifestPath)) continue
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      const relDir = `${group}/${name}`
      const exportsMap = new Map()
      if (typeof manifest.exports === 'string') {
        exportsMap.set('.', path.resolve(dir, manifest.exports))
      } else if (manifest.exports && typeof manifest.exports === 'object') {
        for (const [key, value] of Object.entries(manifest.exports)) {
          const target = typeof value === 'string' ? value : (value?.types || value?.import || value?.default)
          if (typeof target === 'string') exportsMap.set(key, path.resolve(dir, target))
        }
      }
      if (typeof manifest.main === 'string' && !exportsMap.has('.')) {
        exportsMap.set('.', path.resolve(dir, manifest.main))
      }
      const testScript = typeof manifest.scripts?.test === 'string' ? manifest.scripts.test.trim() : ''
      const vitestDirMatch = /^vitest\s+run(?:\s+--dir\s+(\S+))?$/.exec(testScript)
      const deps = Object.keys({ ...(manifest.dependencies ?? {}), ...(manifest.devDependencies ?? {}) })
      const pathAliases = readTsPathAliases(dir)
      packages.push({
        dir: relDir,
        absDir: dir,
        name: manifest.name ?? relDir,
        testScript,
        isVitest: vitestDirMatch !== null,
        vitestDir: vitestDirMatch?.[1] ?? null,
        deps,
        dependents: new Set(),
        exportsMap,
        pathAliases,
      })
    }
  }
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]))
  for (const pkg of packages) {
    for (const dep of pkg.deps) {
      const target = byName.get(dep)
      if (target) target.dependents.add(pkg.dir)
    }
  }
  return { packages, byName, byDir: new Map(packages.map((pkg) => [pkg.dir, pkg])) }
}

function readTsPathAliases(pkgDir) {
  const aliases = []
  const tsconfigPath = path.join(pkgDir, 'tsconfig.json')
  if (!isFile(tsconfigPath)) return aliases
  try {
    const parsed = JSON.parse(readFileSync(tsconfigPath, 'utf8'))
    const paths = parsed?.compilerOptions?.paths
    if (!paths || typeof paths !== 'object') return aliases
    for (const [pattern, targets] of Object.entries(paths)) {
      if (!Array.isArray(targets) || typeof targets[0] !== 'string') continue
      if (pattern.endsWith('/*') && targets[0].endsWith('/*')) {
        aliases.push({
          prefix: pattern.slice(0, -1),
          targetDir: path.resolve(pkgDir, targets[0].slice(0, -1)),
        })
      }
    }
  } catch {
    // Ignore non-JSON tsconfig comments; only standard JSON aliases are needed.
  }
  return aliases
}

function stripExt(filePath) {
  return filePath.replace(/\.(?:tsx?|jsx?|mjs|cjs|mts|cts)$/, '')
}

function resolveCandidate(base, fileSet, deletedNoExt) {
  const candidates = [
    base,
    base.replace(/\.js$/, '.ts'),
    base.replace(/\.js$/, '.tsx'),
    base.replace(/\.mjs$/, '.mts'),
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    `${base}.mjs`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
    path.join(base, 'index.js'),
  ]
  for (const candidate of candidates) {
    if (fileSet.has(candidate)) return candidate
  }
  const normalized = stripExt(base)
  const deleted = deletedNoExt.get(normalized) ?? deletedNoExt.get(path.join(normalized, 'index'))
  return deleted ?? null
}

function resolveSpecifier(fromFile, fromPkg, spec, pkgByName, fileSet, deletedNoExt) {
  if (spec.startsWith('.')) {
    return resolveCandidate(path.resolve(path.dirname(fromFile), spec), fileSet, deletedNoExt)
  }
  if (fromPkg) {
    for (const alias of fromPkg.pathAliases) {
      if (spec.startsWith(alias.prefix)) {
        const rest = spec.slice(alias.prefix.length)
        return resolveCandidate(path.join(alias.targetDir, rest), fileSet, deletedNoExt)
      }
    }
  }
  for (const [pkgName, info] of pkgByName) {
    if (spec === pkgName) {
      const target = info.exportsMap.get('.')
      return target ? resolveCandidate(target, fileSet, deletedNoExt) : null
    }
    if (spec.startsWith(`${pkgName}/`)) {
      const sub = `./${spec.slice(pkgName.length + 1)}`
      const exact = info.exportsMap.get(sub)
      if (exact) return resolveCandidate(exact, fileSet, deletedNoExt)
      for (const [key, value] of info.exportsMap) {
        if (key.endsWith('/*') && sub.startsWith(key.slice(0, -1))) {
          return resolveCandidate(value.replace(/\*$/, sub.slice(key.length - 1)), fileSet, deletedNoExt)
        }
      }
      return resolveCandidate(path.join(info.absDir, 'src', spec.slice(pkgName.length + 1)), fileSet, deletedNoExt)
    }
  }
  return null
}

function matchesWatch(stagedRel, pattern) {
  if (pattern.endsWith('/')) return stagedRel.startsWith(pattern)
  if (pattern.includes('*')) {
    const regex = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/]+')}$`)
    return regex.test(stagedRel)
  }
  return stagedRel === pattern
}

function transitiveDependents(startDirs, byDir) {
  const result = new Set(startDirs)
  const queue = [...startDirs]
  while (queue.length > 0) {
    const cur = queue.pop()
    const info = byDir.get(cur)
    if (!info) continue
    for (const dep of info.dependents) {
      if (!result.has(dep)) {
        result.add(dep)
        queue.push(dep)
      }
    }
  }
  return result
}

function packageOf(relPath, byDir) {
  const parts = relPath.split('/')
  if (parts.length < 2) return null
  const dir = `${parts[0]}/${parts[1]}`
  return byDir.get(dir) ?? null
}

const WORKSPACE_CRITICAL_SCRIPT_RE = /^(?:pre|post)?(?:test|typecheck|build|prepare|install|pack|publish)(?:$|:)/

function isWorkspaceWideFallback(relPath) {
  return relPath === 'pnpm-lock.yaml' || relPath === 'pnpm-workspace.yaml'
}

/**
 * Root `package.json` changes only need all workspace suites when they touch dependencies,
 * toolchain/pnpm config, lifecycle/test/typecheck scripts, or cannot be compared to HEAD.
 * Adding or editing standalone helper scripts (such as `bench:*` or `desktop:*`) stays scoped
 * to registered SOURCE_SCANNERS (like manorNodeToolchain.test.ts) instead of running 7 suites.
 */
export function rootPackageRequiresFullSuite(root, prevManifestText) {
  if (typeof prevManifestText !== 'string' || prevManifestText.trim() === '') return true
  let prev
  let next
  try {
    prev = JSON.parse(prevManifestText)
    next = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  } catch {
    return true
  }
  if (!prev || typeof prev !== 'object' || Array.isArray(prev) || !next || typeof next !== 'object' || Array.isArray(next)) {
    return true
  }
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)])
  for (const key of keys) {
    if (key === 'scripts') continue
    if (JSON.stringify(prev[key]) !== JSON.stringify(next[key])) return true
  }
  const prevScripts = prev.scripts && typeof prev.scripts === 'object' && !Array.isArray(prev.scripts) ? prev.scripts : {}
  const nextScripts = next.scripts && typeof next.scripts === 'object' && !Array.isArray(next.scripts) ? next.scripts : {}
  const scriptKeys = new Set([...Object.keys(prevScripts), ...Object.keys(nextScripts)])
  for (const name of scriptKeys) {
    if (prevScripts[name] === nextScripts[name]) continue
    if (WORKSPACE_CRITICAL_SCRIPT_RE.test(name)) return true
  }
  return false
}

function isPackageDependentFallback(pkgDir, relPath) {
  const inner = relPath.slice(pkgDir.length + 1)
  return inner === 'package.json' || /^tsconfig(\..+)?\.json$/.test(inner)
}

function isPackageLocalFallback(pkgDir, relPath) {
  const inner = relPath.slice(pkgDir.length + 1)
  return /^vite\.config\./.test(inner)
    || /^vitest\.config\./.test(inner)
    || inner === 'hugeiconsDeepImports.ts'
    || inner === 'compilerCache.ts'
    || /^test\/setup\.[^/]+$/.test(inner)
}

/**
 * Computes which workspace packages and test files to run for `stagedFiles`.
 * Pure read-only analysis of `root`.
 */
export function planAffectedTests(root, rawStagedFiles, options = {}) {
  const stagedFiles = [...new Set(rawStagedFiles.map((f) => toPosix(f.trim())).filter(Boolean))]
  const { packages, byName, byDir } = loadWorkspacePackages(root)
  const testablePackages = packages.filter((pkg) => pkg.testScript !== '')

  if (stagedFiles.length === 0) {
    return { packages: [], changedFiles: [], reason: 'empty' }
  }

  const fullDirs = new Set()
  for (const rel of stagedFiles) {
    if (isWorkspaceWideFallback(rel) || (rel === 'package.json' && rootPackageRequiresFullSuite(root, options.headPackageJson))) {
      for (const pkg of testablePackages) fullDirs.add(pkg.dir)
      break
    }
    const pkg = packageOf(rel, byDir)
    if (!pkg) continue
    if (isPackageDependentFallback(pkg.dir, rel)) {
      for (const depDir of transitiveDependents([pkg.dir], byDir)) {
        if (byDir.get(depDir)?.testScript) fullDirs.add(depDir)
      }
    } else if (isPackageLocalFallback(pkg.dir, rel)) {
      if (pkg.testScript) fullDirs.add(pkg.dir)
    } else if (!pkg.isVitest && !rel.endsWith('.md')) {
      for (const depDir of transitiveDependents([pkg.dir], byDir)) {
        const dep = byDir.get(depDir)
        if (dep?.testScript && !dep.isVitest) fullDirs.add(depDir)
      }
    }
    // Non-Vitest dependents always run full when a dependency changes.
    if (!rel.endsWith('.md')) {
      for (const depDir of transitiveDependents([pkg.dir], byDir)) {
        const dep = byDir.get(depDir)
        if (dep?.testScript && !dep.isVitest) fullDirs.add(depDir)
      }
    }
  }

  // Index files and build reverse static-import graph.
  const allFiles = []
  for (const pkg of packages) walkFiles(pkg.absDir, allFiles)
  const fileSet = new Set(allFiles)

  const testsByPkg = new Map()
  for (const pkg of testablePackages) testsByPkg.set(pkg.dir, [])
  for (const absFile of allFiles) {
    const rel = toPosix(path.relative(root, absFile))
    if (!TEST_FILE_RE.test(rel)) continue
    const pkg = packageOf(rel, byDir)
    if (!pkg || !pkg.testScript) continue
    if (pkg.vitestDir && !rel.startsWith(`${pkg.dir}/${pkg.vitestDir}/`)) continue
    testsByPkg.get(pkg.dir)?.push(absFile)
  }

  const deletedNoExt = new Map()
  for (const rel of stagedFiles) {
    const abs = path.resolve(root, rel)
    if (!isFile(abs) && CODE_EXTS.has(path.extname(rel))) {
      deletedNoExt.set(stripExt(abs), abs)
    }
  }

  const coarseRevGraph = new Map()
  const pkgByFile = new Map()
  for (const absFile of allFiles) {
    const rel = toPosix(path.relative(root, absFile))
    const pkg = packageOf(rel, byDir)
    pkgByFile.set(absFile, pkg)
    const info = readCachedFile(absFile)
    if (!info) continue
    for (const spec of info.coarseSpecs) {
      const target = resolveSpecifier(absFile, pkg, spec, byName, fileSet, deletedNoExt)
      if (!target) continue
      let importers = coarseRevGraph.get(target)
      if (!importers) {
        importers = new Set()
        coarseRevGraph.set(target, importers)
      }
      importers.add(absFile)
    }
  }

  const ts = options.disableSymbolDiff ? null : loadTypeScript(root)
  const stagedSet = new Set(stagedFiles)
  const resolveFromFile = (fromFile, spec) => {
    const rel = toPosix(path.relative(root, fromFile))
    const pkg = pkgByFile.get(fromFile) ?? packageOf(rel, byDir)
    return resolveSpecifier(fromFile, pkg, spec, byName, fileSet, deletedNoExt)
  }
  const getCurrText = (absPath) => readCachedFile(absPath)?.src
  const getHeadText = (absPath) => {
    const rel = toPosix(path.relative(root, absPath))
    const fromHead = readHeadFile(rel, options)
    if (fromHead !== undefined) return fromHead
    if (!stagedSet.has(rel)) return getCurrText(absPath)
    return undefined
  }

  const runtimeEdgesOf = (absFile) => {
    const info = readCachedFile(absFile)
    if (!info) return { bailout: true, edges: [] }
    if (info.runtimeEdges === undefined) {
      info.runtimeEdges = parseRuntimeEdges(ts, absFile, info.src)
    }
    return info.runtimeEdges
  }

  const analysisOf = (absFile) => {
    const info = readCachedFile(absFile)
    if (!info) return { bailout: true }
    if (info.analysis === undefined) {
      info.analysis = analyzeModule(ts, absFile, info.src)
    }
    return info.analysis
  }

  // Walk reverse import edges from staged files, narrowing to changed runtime exports
  // when TypeScript AST analysis and HEAD baselines are available.
  /** @type {Map<string, 'ALL' | Set<string>>} */
  const dirtyState = new Map()
  const selectedTests = new Set()
  const queue = []
  const inQueue = new Set()

  const enqueue = (absFile) => {
    if (!inQueue.has(absFile)) {
      inQueue.add(absFile)
      queue.push(absFile)
    }
  }

  const markDirty = (absFile, incoming) => {
    const rel = toPosix(path.relative(root, absFile))
    if (TEST_FILE_RE.test(rel)) {
      if (incoming === ALL_SYMBOLS || incoming.size > 0) selectedTests.add(absFile)
    }
    const existing = dirtyState.get(absFile)
    if (existing === ALL_SYMBOLS) return
    if (incoming === ALL_SYMBOLS) {
      dirtyState.set(absFile, ALL_SYMBOLS)
      enqueue(absFile)
      return
    }
    if (incoming.size === 0) return
    if (!existing) {
      dirtyState.set(absFile, new Set(incoming))
      enqueue(absFile)
      return
    }
    let grew = false
    for (const sym of incoming) {
      if (!existing.has(sym)) {
        existing.add(sym)
        grew = true
      }
    }
    if (grew) enqueue(absFile)
  }

  for (const rel of stagedFiles) {
    const abs = path.resolve(root, rel)
    if (TEST_FILE_RE.test(rel)) {
      markDirty(abs, ALL_SYMBOLS)
      continue
    }
    if (ts && CODE_EXTS.has(path.extname(rel)) && isFile(abs)) {
      const headText = readHeadFile(rel, options)
      if (typeof headText === 'string') {
        const currText = getCurrText(abs)
        if (typeof currText === 'string') {
          const changed = diffChangedValueExports(ts, abs, headText, currText, {
            getHeadText,
            getCurrText,
            resolveSpec: resolveFromFile,
          })
          markDirty(abs, changed)
          continue
        }
      }
    }
    markDirty(abs, ALL_SYMBOLS)
  }

  const mayReferenceAnySymbol = (info, dirty) => {
    if (dirty === ALL_SYMBOLS || info.hasBroadHint || dirty.has('default')) return true
    for (const sym of dirty) {
      if (info.src.includes(sym)) return true
    }
    return false
  }

  while (queue.length > 0) {
    const cur = queue.shift()
    inQueue.delete(cur)
    const dirty = dirtyState.get(cur)
    if (!dirty || (dirty !== ALL_SYMBOLS && dirty.size === 0)) continue

    const importers = coarseRevGraph.get(cur)
    if (!importers) continue

    for (const importer of importers) {
      if (dirtyState.get(importer) === ALL_SYMBOLS) continue
      const ext = path.extname(importer)
      if (!ts || !CODE_EXTS.has(ext)) {
        markDirty(importer, ALL_SYMBOLS)
        continue
      }
      const info = readCachedFile(importer)
      if (!info) {
        markDirty(importer, ALL_SYMBOLS)
        continue
      }
      if (!mayReferenceAnySymbol(info, dirty)) continue

      const parsed = runtimeEdgesOf(importer)
      if (parsed.bailout) {
        markDirty(importer, ALL_SYMBOLS)
        continue
      }

      let hitAll = false
      const matchedLocals = new Set()
      const reexported = new Set()
      let importerIsTest = TEST_FILE_RE.test(toPosix(path.relative(root, importer)))

      for (const edge of parsed.edges) {
        const target = resolveFromFile(importer, edge.spec)
        if (target !== cur) continue
        if (edge.kind === 'all') {
          hitAll = true
          break
        }
        if (edge.kind === 'named') {
          for (const binding of edge.bindings) {
            if (dirty === ALL_SYMBOLS || dirty.has(binding.imported)) {
              matchedLocals.add(binding.local)
            }
          }
        } else if (edge.kind === 'reexport-named') {
          for (const pair of edge.pairs) {
            if (dirty === ALL_SYMBOLS || dirty.has(pair.imported)) {
              reexported.add(pair.exported)
            }
          }
        } else if (edge.kind === 'reexport-ns') {
          reexported.add(edge.exported)
        } else if (edge.kind === 'reexport-star') {
          if (dirty === ALL_SYMBOLS) {
            hitAll = true
            break
          }
          for (const sym of dirty) reexported.add(sym)
        }
      }

      if (hitAll) {
        markDirty(importer, ALL_SYMBOLS)
        continue
      }
      if (reexported.size > 0) markDirty(importer, reexported)
      if (matchedLocals.size > 0) {
        if (importerIsTest) {
          markDirty(importer, ALL_SYMBOLS)
        } else {
          const propagated = propagateThroughModule(analysisOf(importer), matchedLocals)
          markDirty(importer, propagated)
        }
      }
    }
  }

  // Collect selected tests per package from import graph + source scanners.
  const selectedByPkg = new Map()
  const addSelected = (pkgDir, absTest) => {
    if (!isFile(absTest)) return
    let set = selectedByPkg.get(pkgDir)
    if (!set) {
      set = new Set()
      selectedByPkg.set(pkgDir, set)
    }
    set.add(absTest)
  }

  for (const [pkgDir, tests] of testsByPkg) {
    for (const absTest of tests) {
      if (selectedTests.has(absTest)) addSelected(pkgDir, absTest)
    }
  }

  const hasTestFileChange = stagedFiles.some((rel) => TEST_FILE_RE.test(rel))
  for (const scanner of SOURCE_SCANNERS) {
    const absTest = path.resolve(root, scanner.test)
    if (!isFile(absTest)) continue
    const triggered = (scanner.watchTestFiles === true && hasTestFileChange)
      || stagedFiles.some((rel) => rel === scanner.test || scanner.watches.some((pattern) => matchesWatch(rel, pattern)))
    if (!triggered) continue
    const pkg = packageOf(scanner.test, byDir)
    if (pkg?.testScript) addSelected(pkg.dir, absTest)
  }

  // Build final package execution plan, fastest/smallest first for quick failure feedback.
  const planPackages = []
  for (const pkg of testablePackages) {
    const allPkgTests = testsByPkg.get(pkg.dir) ?? []
    const picked = selectedByPkg.get(pkg.dir)
    const forceFull = fullDirs.has(pkg.dir)
    if (!forceFull && (!picked || picked.size === 0)) continue

    if (forceFull || !pkg.isVitest || (allPkgTests.length > 0 && picked && picked.size / allPkgTests.length >= FULL_SUITE_RATIO)) {
      planPackages.push({
        dir: pkg.dir,
        name: pkg.name,
        mode: 'full',
        files: [],
        weight: allPkgTests.length || 1,
      })
      continue
    }

    const files = [...picked]
      .map((absTest) => {
        const pkgRel = toPosix(path.relative(pkg.absDir, absTest))
        return pkg.vitestDir && pkgRel.startsWith(`${pkg.vitestDir}/`)
          ? pkgRel.slice(pkg.vitestDir.length + 1)
          : pkgRel
      })
      .sort()
    planPackages.push({
      dir: pkg.dir,
      name: pkg.name,
      mode: 'files',
      files,
      weight: files.length,
    })
  }

  planPackages.sort((left, right) => left.weight - right.weight || left.dir.localeCompare(right.dir))

  return {
    packages: planPackages.map(({ dir, name, mode, files }) => ({ dir, name, mode, files })),
    changedFiles: stagedFiles,
  }
}

/**
 * Finds test files under `apps/` and `packages/` that appear to read or spawn repo
 * paths using `import.meta.dirname`, `import.meta.url`, `__dirname`, or `fileURLToPath`,
 * and are not listed in `SOURCE_SCANNERS` or `PATH_READ_ALLOWLIST`.
 */
export function findUnregisteredPathReadingTests(root) {
  const registered = new Set(SOURCE_SCANNERS.map((entry) => entry.test))
  const allFiles = []
  walkFiles(path.join(root, 'apps'), allFiles)
  walkFiles(path.join(root, 'packages'), allFiles)
  const unregistered = []
  for (const absFile of allFiles) {
    const rel = toPosix(path.relative(root, absFile))
    if (!TEST_FILE_RE.test(rel)) continue
    if (registered.has(rel) || PATH_READ_ALLOWLIST.has(rel)) continue
    const src = readFileSync(absFile, 'utf8')
    const usesPathAnchor = /(import\.meta\.(dirname|url)|__dirname|fileURLToPath)/.test(src)
    const readsOrSpawns = /(readFile|readdir|stat|exists|execFile|spawn)/.test(src)
    if (!usesPathAnchor || !readsOrSpawns) continue
    // Ignore files that only use import.meta.url for createRequire(import.meta.url).
    const stripped = src.replace(/createRequire\(\s*import\.meta\.url\s*\)/g, '')
    if (!/(import\.meta\.(dirname|url)|__dirname|fileURLToPath)/.test(stripped)) continue
    unregistered.push(rel)
  }
  return unregistered.sort()
}

/** Keys for the pass record, over the import graph this planner reads. Null when the index cannot be read. */
export function snapshotKeys(root, rawIndex, changedFiles, options = {}) {
  const blobs = parseIndex(rawIndex)
  if (blobs === null) return null
  const { packages, byName, byDir } = loadWorkspacePackages(root)
  const allFiles = []
  for (const pkg of packages) walkFiles(pkg.absDir, allFiles)
  const fileSet = new Set(allFiles)
  const importsOf = (rel) => {
    const abs = path.join(root, rel)
    return (readCachedFile(abs)?.coarseSpecs ?? []).map((spec) => {
      const target = resolveSpecifier(abs, packageOf(rel, byDir), spec, byName, fileSet, new Map())
      return { spec, target: target === null ? null : toPosix(path.relative(root, target)) }
    })
  }
  const keys = createKeys({
    blobs,
    changedFiles,
    graph: { packages, importsOf, textOf: (rel) => readCachedFile(path.join(root, rel))?.src ?? readFileSync(path.join(root, rel), 'utf8') },
    scanners: SOURCE_SCANNERS.map((entry) => entry.test),
    ...options,
  })
  return { keys, byDir }
}

function readOptionalFile(filePath) {
  if (!filePath || !isFile(filePath)) return undefined
  try {
    return readFileSync(filePath, 'utf8')
  } catch {
    return undefined
  }
}

function parseFlags(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--head-package-json' && i + 1 < argv.length) {
      flags.headPackageJsonPath = argv[++i]
    } else if (arg === '--head-files-dir' && i + 1 < argv.length) {
      flags.headFilesDir = argv[++i]
    } else if (arg === '--summary-out' && i + 1 < argv.length) {
      flags.summaryOut = argv[++i]
    } else if (arg === '--index' && i + 1 < argv.length) {
      flags.indexPath = argv[++i]
    } else if (arg === '--passes' && i + 1 < argv.length) {
      flags.passesPath = argv[++i]
    } else {
      positional.push(arg)
    }
  }
  return { positional, flags }
}

function writeSummary(summaryPath, summary) {
  if (!summaryPath) return
  try {
    writeFileSync(summaryPath, JSON.stringify(summary), 'utf8')
  } catch {
    // Logging summary is best-effort and must never fail the hook.
  }
}

function runSuite(root, pkg, env) {
  const args = ['--stream', '--filter', pkg.name, 'test']
  if (pkg.mode === 'files') args.push(...pkg.files)
  const started = Date.now()
  return new Promise((resolve) => {
    const child = spawn('pnpm', args, {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let captured = ''
    const keep = (chunk) => {
      process.stderr.write(chunk)
      captured += chunk.toString('utf8')
      if (captured.length > 262_144) captured = captured.slice(-262_144)
    }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    child.on('error', (error) => {
      const msg = `pre-commit: failed to run pnpm for ${pkg.dir}: ${error.message}\n`
      process.stderr.write(msg)
      resolve({ code: 1, durationMs: Date.now() - started, output: captured + msg })
    })
    child.on('close', (code, signal) => {
      resolve({ code: code ?? (signal ? 1 : 0), durationMs: Date.now() - started, output: captured })
    })
  })
}

async function runPlan(root, stagedPathFile, flags = {}) {
  const raw = readFileSync(stagedPathFile, 'utf8')
  const stagedFiles = raw.split('\0').filter(Boolean)
  const headPackageJson = readOptionalFile(flags.headPackageJsonPath)
  const plan = planAffectedTests(root, stagedFiles, { headPackageJson, headFilesDir: flags.headFilesDir })

  if (plan.packages.length === 0) {
    console.error('pre-commit: no affected tests for the staged files.')
    writeSummary(flags.summaryOut, { suites: [], failedTests: [], reason: 'no-affected-tests' })
    process.exit(0)
  }

  // A test that already passed on exactly these inputs is not run again. Any doubt runs it.
  let record = null
  if (flags.passesPath !== undefined) {
    try {
      record = snapshotKeys(root, readFileSync(flags.indexPath, 'utf8'), plan.changedFiles)
    } catch (error) {
      console.error(`pre-commit: no pass record for this run (${error instanceof Error ? error.message : String(error)}).`)
    }
  }
  const passes = record === null ? new Map() : loadPasses(flags.passesPath)
  const work = plan.packages.map((pkg) => record === null
    ? { pkg, run: pkg, passed: 0, record: [] }
    : { pkg, ...splitSuite(pkg, record.byDir.get(pkg.dir), record.keys, passes) })

  const open = work.flatMap((item) => (item.run === null ? [] : [item.run]))
  const fullCount = open.filter((pkg) => pkg.mode === 'full').length
  const fileCount = open.reduce((sum, pkg) => sum + pkg.files.length, 0)
  const passedCount = work.reduce((sum, item) => sum + item.passed, 0)
  const parts = []
  if (fileCount > 0) parts.push(`${fileCount} affected test file${fileCount === 1 ? '' : 's'}`)
  if (fullCount > 0) parts.push(`${fullCount} full suite${fullCount === 1 ? '' : 's'}`)
  if (passedCount > 0) console.error(`pre-commit: ${passedCount} already passed on exactly this code and are not run again.`)
  if (open.length > 0) console.error(`pre-commit: running ${parts.join(' and ')} across ${open.length} package${open.length === 1 ? '' : 's'}.`)

  const env = {
    ...testEnv(process.env),
    MANOR_HOOK_CHANGED_FILES: plan.changedFiles.join('\n'),
  }

  const suites = []
  for (const { pkg, run, passed, record: keys } of work) {
    const skipped = passed > 0 ? { alreadyPassed: passed } : {}
    if (run === null) {
      suites.push({ dir: pkg.dir, mode: pkg.mode, ...skipped, durationMs: 0, status: 'pass' })
      continue
    }
    const result = await runSuite(root, run, env)
    suites.push({
      dir: run.dir,
      mode: run.mode,
      ...(run.files.length > 0 ? { files: run.files } : {}),
      ...skipped,
      durationMs: result.durationMs,
      status: result.code === 0 ? 'pass' : 'fail',
    })
    if (result.code !== 0) {
      const failedTests = extractFailedTests(result.output)
      writeSummary(flags.summaryOut, { suites, failedTests })
      process.exit(result.code)
    }
    if (flags.passesPath !== undefined) savePasses(flags.passesPath, keys)
  }
  writeSummary(flags.summaryOut, { suites, failedTests: [] })
  process.exit(0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { positional, flags } = parseFlags(process.argv.slice(2))
  const mode = positional[0]
  if (mode === '--run' && positional[1] && positional[2]) {
    await runPlan(path.resolve(positional[1]), positional[2], flags)
  } else if (mode === '--plan' && positional[1]) {
    const root = path.resolve(positional[1])
    const raw = readFileSync(0, 'utf8')
    const files = raw.includes('\0') ? raw.split('\0') : raw.split('\n')
    const headPackageJson = readOptionalFile(flags.headPackageJsonPath)
    console.log(JSON.stringify(planAffectedTests(root, files, { headPackageJson, headFilesDir: flags.headFilesDir }), null, 2))
  } else {
    console.error('Usage: affected-tests.mjs --run <snapshotDir> <nulStagedFile> [--head-package-json <file>] [--head-files-dir <dir>] [--summary-out <file>] [--index <file> --passes <file>] | --plan <rootDir>')
    process.exit(2)
  }
}
