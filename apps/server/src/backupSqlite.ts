import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, statfsSync, unlinkSync, utimesSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { DEFAULT_HOUSE_SETTINGS, HouseSettingsSchema, daysToMs } from '@manor/contracts'
import { cloneFileSync } from './apfsClone.js'

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

const RETAIN_MS = daysToMs(DEFAULT_HOUSE_SETTINGS.backupRetentionDays ?? 14)

export function defaultSqlitePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.MANOR_SQLITE_PATH
    || path.join(env.MANOR_DATA_DIR || path.join(os.homedir(), '.manor'), 'sqlite', 'manor.db')
}

export function defaultBackupDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.MANOR_BACKUP_DIR
    || path.join(env.MANOR_DATA_DIR || path.join(os.homedir(), '.manor'), 'backups')
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

function stamp(now: number): string {
  return new Date(now).toISOString().replaceAll(':', '').replace(/\.\d+Z$/, 'Z')
}

/**
 * The backup window saved in Settings, read from the database being copied, since the
 * nightly job runs outside the server. A database without the record, or one this
 * build cannot read, keeps the default fourteen days. Null keeps every copy.
 */
function savedRetentionMs(db: InstanceType<typeof DatabaseSync>): number | null {
  try {
    const row = db.prepare("SELECT value FROM records WHERE collection = 'settings' AND key = 'house'").get()
    const saved = HouseSettingsSchema.safeParse(row === undefined ? {} : JSON.parse(String(row.value)))
    if (!saved.success) return RETAIN_MS
    return saved.data.backupRetentionDays === null ? null : daysToMs(saved.data.backupRetentionDays)
  } catch {
    return RETAIN_MS
  }
}

export interface BackupResult {
  /** Tonight's backup. */
  file: string
  /** A copy that shares no disk blocks with the live database, on the nights one was due. */
  full?: string
  /** Why the full copy that was due is missing. The nightly backup itself is fine. */
  fullProblem?: string
}

export interface BackupOptions {
  /** Replaces the file clone, so a test can make it fail or leave it out. */
  cloneFile?: (source: string, dest: string) => void
  /** Free bytes on the backup volume, for a test. */
  freeBytes?: (dir: string) => number
}

/** A clone shares its blocks with the live file, so one bad block would hit both. One copy a week does not. */
const FULL_EVERY_MS = daysToMs(7)
const FULL_PREFIX = 'manor-full-'
/** What a full copy leaves free, so the backup never fills the disk the server writes to. */
const SPARE_BYTES = 2 * 1024 ** 3

const freeOnVolume = (dir: string): number => {
  const { bavail, bsize } = statfsSync(dir)
  return bavail * bsize
}

/**
 * Clones a database another process is writing to. `reader` holds a read snapshot over
 * both clones: until it ends, SQLite neither overwrites a page that snapshot needs nor
 * restarts the WAL under it, so the two files always recover to one committed state. The
 * WAL is then folded in, which leaves a single file that opens on its own.
 */
function cloneLive(
  reader: InstanceType<typeof DatabaseSync>,
  source: string,
  dest: string,
  cloneFile: NonNullable<BackupOptions['cloneFile']>,
): void {
  reader.exec('BEGIN')
  try {
    // BEGIN alone takes no snapshot; the first read does.
    reader.prepare('SELECT count(*) FROM sqlite_schema').get()
    cloneFile(source, dest)
    if (existsSync(`${source}-wal`)) cloneFile(`${source}-wal`, `${dest}-wal`)
  } finally {
    reader.exec('COMMIT')
  }
  chmodSync(dest, 0o600)
  const copy = new DatabaseSync(dest)
  try {
    copy.exec('PRAGMA journal_mode = DELETE')
  } finally {
    copy.close()
  }
}

function assertSound(file: string): void {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const verdict = db.prepare('PRAGMA quick_check(1)').get()?.quick_check
    if (verdict !== 'ok') throw new Error(`The backup failed SQLite's own check: ${String(verdict)}`)
  } finally {
    db.close()
  }
}

const dropPartial = (file: string): void => {
  for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(`${file}${suffix}`, { force: true })
}

const fullBackups = (destDir: string): { file: string; at: number }[] => readdirSync(destDir)
  .filter((name) => name.startsWith(FULL_PREFIX) && name.endsWith('.db'))
  .map((name) => ({ file: path.join(destDir, name), at: statSync(path.join(destDir, name)).mtimeMs }))
  .sort((left, right) => right.at - left.at)

/**
 * Tonight's backup of a database that may be in use. On a Mac it is a file clone, which
 * costs only the blocks that change afterwards, and once a week a full copy lands beside
 * it. Elsewhere, or when the clone fails, `VACUUM INTO` writes the nightly one in full.
 *
 * Every copy is checked under a temporary name first, and one that fails the check throws,
 * because the live database may be damaged. Older copies go only after that:
 * nightly copies past the window set in Settings, and the previous full copy once a newer
 * one is in place.
 */
export function backupSqlite(
  source: string,
  destDir: string,
  now = Date.now(),
  options: BackupOptions = {},
): BackupResult {
  mkdirSync(destDir, { recursive: true, mode: 0o700 })
  const cloneFile = options.cloneFile ?? (process.platform === 'darwin' ? cloneFileSync : undefined)
  const dest = path.join(destDir, `manor-${stamp(now)}.db`)
  const db = new DatabaseSync(source, { readOnly: true })
  const place = (target: string, write: (partial: string) => void): void => {
    const partial = `${target}.partial`
    dropPartial(partial)
    try {
      write(partial)
      chmodSync(partial, 0o600)
      assertSound(partial)
      // A clone may carry the source's file time, and the window counts from this one.
      utimesSync(partial, new Date(now), new Date(now))
      renameSync(partial, target)
    } catch (error) {
      dropPartial(partial)
      throw error
    }
  }
  const vacuumInto = (partial: string) => db.exec(`VACUUM INTO ${sqlString(partial)}`)
  const result: BackupResult = { file: dest }
  let retainMs: number | null
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    let cloned = false
    place(dest, (partial) => {
      if (cloneFile !== undefined) {
        try {
          cloneLive(db, source, partial, cloneFile)
          cloned = true
          return
        } catch {
          // Another volume or file system: written in full instead.
          dropPartial(partial)
        }
      }
      vacuumInto(partial)
    })
    retainMs = savedRetentionMs(db)

    const newestFull = fullBackups(destDir)[0]
    if (cloned && (newestFull === undefined || now - newestFull.at >= FULL_EVERY_MS)) {
      const full = path.join(destDir, `${FULL_PREFIX}${stamp(now)}.db`)
      if ((options.freeBytes ?? freeOnVolume)(destDir) < statSync(source).size + SPARE_BYTES) {
        result.fullProblem = 'not enough free disk space'
      } else {
        place(full, vacuumInto)
        result.full = full
      }
    }
  } finally {
    db.close()
  }
  if (retainMs !== null) pruneBackups(destDir, now, retainMs)
  return result
}

/** Pre-migration copies kept beside the database; older ones go when a new one lands. */
const PRE_MIGRATION_KEEP = 2

export interface SnapshotOptions {
  /** Replaces the file clone, so a test can make it fail. */
  cloneFile?: (source: string, dest: string) => void
  /** Free bytes on the database's volume, for a test. */
  freeBytes?: (dir: string) => number
}

/**
 * Refuses an upgrade the disk has no room for. The copy and the WAL together can take one
 * and a half times the database: a file clone starts free, but every page the upgrade
 * rewrites then exists twice.
 */
function assertRoom(filename: string, dir: string, freeBytes: (dir: string) => number): void {
  const needed = Math.ceil(statSync(filename).size * 1.5) + 100 * 1024 ** 2
  const free = freeBytes(dir)
  if (free >= needed) return
  const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1)
  throw new Error(`the update needs ${gb(needed)} GB of free disk space and ${gb(free)} GB is free. Free up space and start Manor again.`)
}

/**
 * Moves every WAL frame into the main database file and empties the WAL, so that file
 * alone is the whole database. False when a reader kept the checkpoint from finishing.
 */
function checkpointFully(db: InstanceType<typeof DatabaseSync>, filename: string): boolean {
  const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
  if (row === undefined || Number(row.busy) !== 0 || Number(row.log) !== Number(row.checkpointed)) return false
  const wal = `${filename}-wal`
  return !existsSync(wal) || statSync(wal).size === 0
}

/** Clones the checkpointed database to `dest`. False, with nothing left behind, when it cannot. */
function cloneDatabase(
  db: InstanceType<typeof DatabaseSync>,
  filename: string,
  dest: string,
  cloneFile: NonNullable<SnapshotOptions['cloneFile']>,
): boolean {
  if (!checkpointFully(db, filename)) return false
  try {
    cloneFile(filename, dest)
    return true
  } catch {
    rmSync(dest, { force: true })
    return false
  }
}

/**
 * Copies the database before a schema upgrade touches it. Each migration runs in a
 * transaction, so a crash mid-migration already rolls back; this covers the other
 * case, a migration that commits and turns out to have reshaped data wrongly. The
 * nightly backup can be up to a day old by then, and that day is usually release day.
 *
 * On macOS the copy is a file clone of the fully checkpointed database, which takes
 * milliseconds whatever its size. `VACUUM INTO` writes it instead on another platform,
 * while a reader holds the WAL open, or when the clone fails. Either way the copy passes
 * SQLite's own check before it gets its name, so the way back is known to work.
 */
export function snapshotBeforeMigration(
  db: InstanceType<typeof DatabaseSync>,
  filename: string,
  fromVersion: number,
  now = Date.now(),
  options: SnapshotOptions = {},
): string {
  const dir = path.join(path.dirname(filename), 'pre-migration')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // A start that was cut off leaves its half copy under this name, and that space counts again below.
  for (const name of readdirSync(dir)) if (name.includes('.db.partial')) rmSync(path.join(dir, name), { force: true })
  assertRoom(filename, dir, options.freeBytes ?? freeOnVolume)
  const dest = path.join(dir, `manor-v${fromVersion}-${stamp(now)}.db`)
  const partial = `${dest}.partial`
  const cloneFile = options.cloneFile ?? (process.platform === 'darwin' ? cloneFileSync : undefined)
  try {
    const cloned = cloneFile !== undefined && cloneDatabase(db, filename, partial, cloneFile)
    if (!cloned) db.exec(`VACUUM INTO ${sqlString(partial)}`)
    chmodSync(partial, 0o600)
    assertSound(partial)
    renameSync(partial, dest)
  } finally {
    // The check leaves an empty WAL beside a copy that is in WAL mode.
    dropPartial(partial)
  }
  const copies = readdirSync(dir)
    .filter((name) => name.startsWith('manor-v') && name.endsWith('.db'))
    .map((name) => path.join(dir, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  for (const stale of copies.slice(PRE_MIGRATION_KEEP)) unlinkSync(stale)
  return dest
}

/**
 * Drops nightly copies past the window, and every full copy but the newest. That one stays
 * whatever its age: it is the only backup that shares nothing with the live database.
 */
export function pruneBackups(destDir: string, now = Date.now(), retainMs = RETAIN_MS): void {
  for (const { file } of fullBackups(destDir).slice(1)) unlinkSync(file)
  for (const name of readdirSync(destDir)) {
    if (!name.startsWith('manor-') || name.startsWith(FULL_PREFIX) || !name.endsWith('.db')) continue
    const file = path.join(destDir, name)
    if (now - statSync(file).mtimeMs > retainMs) unlinkSync(file)
  }
}

// By name, not by comparing this module's location with the script that was started:
// folded into the server bundle, every module's location is the bundle's entry file,
// and the server would run a backup of a database that does not exist yet and stop.
const invoked = process.argv[1] !== undefined && /backupSqlite\.(?:ts|mjs|js)$/.test(process.argv[1])

// `pnpm backup:sqlite` loads apps/server/.env the way `start` does, so the nightly
// LaunchAgent backs up the database the server actually opens.
if (invoked) {
  const source = defaultSqlitePath()
  process.stdout.write(`source ${source}\n`)
  const { file, full, fullProblem } = backupSqlite(source, defaultBackupDir())
  process.stdout.write(`${file}\n${full === undefined ? '' : `full copy ${full}\n`}`)
  if (fullProblem !== undefined) {
    process.stderr.write(`weekly full copy failed: ${fullProblem}\n`)
    process.exitCode = 1
  }
}
