/**
 * Native build fingerprint and `.app` cache for verify-manor-mobile.
 *
 * A JS-only change never alters the native binary, so `launch` hashes the native inputs
 * (mobile dependencies + resolved lockfile versions, app.json / app.config, Expo config
 * plugins, local native modules, native assets, and any local ios/ native files) and reuses
 * the matching `Manor.app` already on the simulator or in `~/.manor/verify-mobile-cache`.
 *
 *   node --test .cursor/skills/verify-manor-mobile/native-fingerprint.test.mjs
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'

export const DEFAULT_CACHE_DIR = join(homedir(), '.manor', 'verify-mobile-cache')
const INSTALLED_FILE = 'installed.json'

const IGNORED_DIRS = new Set(['node_modules', 'build', 'DerivedData', 'Pods', 'xcuserdata', '.git'])
const IOS_NATIVE_EXTS = new Set(['.pbxproj', '.plist', '.entitlements', '.swift', '.m', '.mm', '.h', '.c', '.cpp', '.storyboard', '.xcconfig', '.xcprivacy', '.xcscheme', '.podspec', '.json', '.png'])

function safeReadFile(filePath) {
  try {
    return readFileSync(filePath)
  } catch {
    return null
  }
}

function collectFiles(rootDir, { baseDir = rootDir, filter = () => true } = {}) {
  if (!existsSync(rootDir)) return []
  const out = []
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || entry.name.endsWith('.xcuserdata')) continue
        walk(join(dir, entry.name))
      } else if (entry.isFile()) {
        const full = join(dir, entry.name)
        const rel = relative(baseDir, full).split(sep).join('/')
        if (filter(rel, entry.name)) out.push({ rel, full })
      }
    }
  }
  walk(rootDir)
  return out
}

/**
 * Extracts the `apps/mobile` importer block from `pnpm-lock.yaml`, so a lockfile native
 * dependency version bump invalidates the fingerprint even when `package.json` uses a range.
 */
export function extractMobileLockSection(lockfileText) {
  if (!lockfileText) return ''
  const lines = lockfileText.split('\n')
  const start = lines.findIndex((line) => /^  ['"]?apps\/mobile['"]?:\s*$/.test(line))
  if (start === -1) return ''
  const section = [lines[start]]
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.length > 0 && !line.startsWith('    ') && !line.startsWith('\t')) break
    section.push(line)
  }
  // Keep only dependencies (not devDependencies, which are JS/lint/test tools).
  const out = []
  let inDevDeps = false
  for (const line of section) {
    if (/^    devDependencies:\s*$/.test(line)) {
      inDevDeps = true
      continue
    }
    if (/^    [a-zA-Z]/.test(line)) inDevDeps = false
    if (!inDevDeps) out.push(line)
  }
  return out.join('\n')
}

function hashFileList(hash, files) {
  for (const { rel, full } of files) {
    const data = safeReadFile(full)
    if (data === null) continue
    hash.update(`file:${rel}\0`)
    hash.update(data)
    hash.update('\0')
  }
}

function collectAppJsonAssets(mobileDir, appJsonRaw) {
  if (!appJsonRaw) return []
  try {
    const parsed = JSON.parse(appJsonRaw.toString('utf8'))
    const paths = new Set()
    const walk = (value) => {
      if (typeof value === 'string' && value.startsWith('./assets/')) paths.add(value)
      else if (Array.isArray(value)) value.forEach(walk)
      else if (value && typeof value === 'object') Object.values(value).forEach(walk)
    }
    walk(parsed)
    return [...paths]
      .sort()
      .map((rel) => ({ rel, full: join(mobileDir, rel) }))
      .filter(({ full }) => existsSync(full))
  } catch {
    return []
  }
}

function isIosNativeInput(rel, name) {
  if (name === 'Podfile' || name === 'Podfile.lock' || name === 'Podfile.properties.json') return true
  if (name === '.xcode.env.local' || name === '.gitignore') return false
  if (rel.includes('.xcassets/')) return true
  for (const ext of IOS_NATIVE_EXTS) {
    if (name.endsWith(ext)) return true
  }
  return false
}

/**
 * Computes two hashes for `apps/mobile`:
 * - `sourceHash`: package.json dependencies, resolved pnpm-lock mobile deps, app.json /
 *   app.config.*, local Expo config plugins, local native modules, and native assets.
 * - `iosHash`: Podfile, Podfile.lock, Xcode project and native sources under `apps/mobile/ios`,
 *   or `null` when `apps/mobile/ios` does not exist yet (e.g. a fresh worktree).
 */
export function computeNativeFingerprint(repoRoot) {
  const mobileDir = join(repoRoot, 'apps/mobile')
  const source = createHash('sha256')

  // 1. package.json dependencies (sorted so formatting or script edits never invalidate)
  const pkgRaw = safeReadFile(join(mobileDir, 'package.json'))
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw.toString('utf8'))
      const deps = Object.entries(pkg.dependencies ?? {}).sort(([a], [b]) => a.localeCompare(b))
      source.update(`deps:${JSON.stringify(deps)}\0`)
    } catch {
      source.update('pkg-raw:')
      source.update(pkgRaw)
      source.update('\0')
    }
  }

  // 2. pnpm-lock.yaml resolved versions for apps/mobile dependencies
  const lockRaw = safeReadFile(join(repoRoot, 'pnpm-lock.yaml'))
  if (lockRaw) {
    source.update(`lock:${extractMobileLockSection(lockRaw.toString('utf8'))}\0`)
  }

  // 3. app.json and app.config.*
  const appJsonRaw = safeReadFile(join(mobileDir, 'app.json'))
  if (appJsonRaw) {
    source.update('app.json:')
    source.update(appJsonRaw)
    source.update('\0')
  }
  for (const name of ['app.config.js', 'app.config.ts', 'app.config.mjs', 'app.config.cjs', 'app.config.json']) {
    const raw = safeReadFile(join(mobileDir, name))
    if (raw) {
      source.update(`${name}:`)
      source.update(raw)
      source.update('\0')
    }
  }

  // 4. Local Expo config plugins and local native modules
  hashFileList(source, collectFiles(join(mobileDir, 'plugins'), { baseDir: mobileDir, filter: (_rel, name) => !name.includes('.test.') }))
  hashFileList(source, collectFiles(join(mobileDir, 'modules'), { baseDir: mobileDir, filter: (_rel, name) => !name.includes('.test.') }))

  // 5. Native icon/splash assets referenced by app.json
  hashFileList(source, collectAppJsonAssets(mobileDir, appJsonRaw))

  const sourceHash = source.digest('hex').slice(0, 24)

  // 6. Local ios/ native inputs (when ios/ exists)
  const iosDir = join(mobileDir, 'ios')
  let iosHash = null
  if (existsSync(iosDir)) {
    const iosFiles = collectFiles(iosDir, { baseDir: iosDir, filter: isIosNativeInput })
    if (iosFiles.length > 0) {
      const iosHasher = createHash('sha256')
      hashFileList(iosHasher, iosFiles)
      iosHash = iosHasher.digest('hex').slice(0, 24)
    }
  }

  return { sourceHash, iosHash }
}

/**
 * Whether a built/installed app with `recorded` fingerprint satisfies `current` native inputs.
 * A worktree without `ios/` (`current.iosHash === null`) matches any build with the same
 * `sourceHash`; a checkout with `ios/` must also match `iosHash` so edits to `Podfile` or
 * native `ios/` sources trigger a rebuild.
 */
export function fingerprintMatches(recorded, current) {
  if (!recorded || !current) return false
  if (!recorded.sourceHash || recorded.sourceHash !== current.sourceHash) return false
  if (current.iosHash !== null && recorded.iosHash && recorded.iosHash !== current.iosHash) return false
  return true
}

function writeJsonAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n')
  renameSync(tmp, filePath)
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

export function readInstalledRecord(cacheDir, udid) {
  const all = readJsonSafe(join(cacheDir, INSTALLED_FILE))
  return all && typeof all === 'object' ? (all[udid] ?? null) : null
}

export function writeInstalledRecord(cacheDir, udid, record) {
  const path = join(cacheDir, INSTALLED_FILE)
  const existing = readJsonSafe(path)
  const next = existing && typeof existing === 'object' ? { ...existing, [udid]: record } : { [udid]: record }
  writeJsonAtomic(path, next)
}

export function appBinaryMtimeMs(appPath) {
  try {
    const bin = join(appPath, 'Manor')
    return Math.floor(statSync(existsSync(bin) ? bin : appPath).mtimeMs)
  } catch {
    return 0
  }
}

/**
 * One entry per source hash and `ios/` hash, so a checkout with its own `ios/` and another
 * with a different one each keep their build instead of rebuilding over each other's.
 */
function entryName(fingerprint) {
  return fingerprint.iosHash ? `${fingerprint.sourceHash}.${fingerprint.iosHash}` : fingerprint.sourceHash
}

/** The newest cached build that satisfies `current`; a checkout without `ios/` takes any build of its sources. */
export function findCachedApp(cacheDir, current) {
  if (!current?.sourceHash) return null
  let names
  try {
    names = readdirSync(cacheDir)
  } catch {
    return null
  }
  return names
    .filter((name) => (name === current.sourceHash || name.startsWith(`${current.sourceHash}.`)) && !name.endsWith('.tmp'))
    .map((name) => ({ appPath: join(cacheDir, name, 'Manor.app'), meta: readJsonSafe(join(cacheDir, name, 'meta.json')) }))
    .filter(({ appPath, meta }) => existsSync(appPath) && fingerprintMatches(meta, current))
    .sort((a, b) => Number(b.meta.builtAt ?? 0) - Number(a.meta.builtAt ?? 0))[0] ?? null
}

/**
 * Copies `appPath` into its own entry of `cacheDir` and prunes older cached builds so disk
 * stays bounded while switching between up to `maxEntries` native trees stays instant.
 */
export function saveCachedApp(cacheDir, appPath, fingerprint, { maxEntries = 3 } = {}) {
  mkdirSync(cacheDir, { recursive: true })
  const saved = entryName(fingerprint)
  const entryDir = join(cacheDir, saved)
  const staging = `${entryDir}.${process.pid}.tmp`
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  const destApp = join(staging, 'Manor.app')
  execFileSync('ditto', [appPath, destApp])
  const meta = {
    sourceHash: fingerprint.sourceHash,
    iosHash: fingerprint.iosHash ?? null,
    builtAt: Date.now(),
  }
  writeFileSync(join(staging, 'meta.json'), JSON.stringify(meta, null, 2) + '\n')
  rmSync(entryDir, { recursive: true, force: true })
  renameSync(staging, entryDir)

  // Prune old cache entries beyond maxEntries (never deleting the one just saved).
  try {
    const entries = readdirSync(cacheDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== saved && !d.name.endsWith('.tmp'))
      .map((d) => {
        const dir = join(cacheDir, d.name)
        const m = readJsonSafe(join(dir, 'meta.json'))
        const ts = Number(m?.builtAt ?? statSync(dir).mtimeMs)
        return { name: d.name, dir, ts }
      })
      .sort((a, b) => b.ts - a.ts)
    for (const stale of entries.slice(Math.max(0, maxEntries - 1))) {
      rmSync(stale.dir, { recursive: true, force: true })
    }
  } catch {
    /* best-effort prune */
  }
  return { appPath: join(entryDir, 'Manor.app'), meta }
}
