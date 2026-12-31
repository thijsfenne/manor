import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { backupSqlite, pruneBackups, snapshotBeforeMigration } from '../src/backupSqlite.js'
import { openSqlite, SQLITE_SCHEMA_VERSION } from '../src/stores/sqliteDatabase.js'
import { asOlderManor } from './olderDatabase.js'

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

describe('backupSqlite', () => {
  it('copies a live database and drops old copies', () => {
    const root = path.join(os.tmpdir(), `manor-backup-${Date.now()}`)
    mkdirSync(root, { recursive: true, mode: 0o700 })
    const source = path.join(root, 'manor.db')
    const destDir = path.join(root, 'backups')
    const db = new DatabaseSync(source)
    db.exec('CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES (\'keep\');')
    db.close()
    chmodSync(source, 0o600)

    const { file: dest } = backupSqlite(source, destDir, Date.parse('2026-09-09T16:00:00Z'))
    expect(dest).toContain('manor-2026-09-09T160000Z.db')

    const copy = new DatabaseSync(dest, { readOnly: true })
    expect(copy.prepare('SELECT body FROM notes').get()).toEqual({ body: 'keep' })
    copy.close()

    const stale = path.join(destDir, 'manor-old.db')
    writeFileSync(stale, 'x')
    utimesSync(stale, new Date(0), new Date(0))
    pruneBackups(destDir, Date.parse('2026-09-09T16:00:00Z'))
    expect(existsSync(stale)).toBe(false)
    expect(existsSync(dest)).toBe(true)
  })

  it('backs up the database named in the env file the package script loads', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'manor-backup-env-'))
    const source = path.join(root, 'custom', 'live.db')
    const destDir = path.join(root, 'custom-backups')
    mkdirSync(path.dirname(source), { recursive: true })
    const db = new DatabaseSync(source)
    db.exec("CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('nondefault');")
    db.close()
    writeFileSync(path.join(root, '.env'), `MANOR_SQLITE_PATH=${source}\nMANOR_BACKUP_DIR=${destDir}\n`)

    // The package script as launchd runs it, with the env file read from this disposable cwd.
    const serverDir = fileURLToPath(new URL('..', import.meta.url))
    const [bin, ...args] = (JSON.parse(readFileSync(path.join(serverDir, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
    }).scripts['backup:sqlite']!.split(' ')
    // HOME points into the sandbox too, so a script that skipped the env file fails here
    // instead of falling back to the real ~/.manor database.
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('MANOR_'))), HOME: root }
    const output = execFileSync(path.join(serverDir, 'node_modules/.bin', bin!),
      args.map((arg) => arg.startsWith('src/') ? path.join(serverDir, arg) : arg), { cwd: root, env, encoding: 'utf8' })

    expect(output).toContain(`source ${source}`)
    const copy = readdirSync(destDir).find((name) => !name.startsWith('manor-full-'))
    const backup = new DatabaseSync(path.join(destDir, copy!), { readOnly: true })
    expect(backup.prepare('SELECT body FROM notes').get()).toEqual({ body: 'nondefault' })
    backup.close()
  })
})

describe('backup retention from Settings', () => {
  it('prunes by the saved window and keeps every copy when it is set to keep all', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'manor-backup-window-'))
    const source = path.join(root, 'manor.db')
    const destDir = path.join(root, 'backups')
    const store = openSqlite(source)
    const save = (days: number | null) => store.prepare(`INSERT INTO records(collection, key, value) VALUES('settings', 'house', ?)
      ON CONFLICT(collection, key) DO UPDATE SET value = excluded.value`).run(JSON.stringify({ backupRetentionDays: days }))
    mkdirSync(destDir, { recursive: true })
    const twentyDaysOld = path.join(destDir, 'manor-old.db')
    const now = Date.parse('2026-10-09T03:00:00Z')
    const age = (file: string, days: number) => utimesSync(file, new Date(now - days * 86_400_000), new Date(now - days * 86_400_000))

    save(null)
    writeFileSync(twentyDaysOld, 'x')
    age(twentyDaysOld, 20)
    backupSqlite(source, destDir, now)
    expect(existsSync(twentyDaysOld)).toBe(true)

    save(30)
    backupSqlite(source, destDir, now + 1000)
    expect(existsSync(twentyDaysOld)).toBe(true)

    save(7)
    backupSqlite(source, destDir, now + 2000)
    expect(existsSync(twentyDaysOld)).toBe(false)
    store.close()
  })
})

describe('nightly clones and the weekly full copy', () => {
  const DAY = 86_400_000
  const START = Date.parse('2026-12-01T03:00:00Z')
  const setup = () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'manor-backup-clone-'))
    const source = path.join(root, 'manor.db')
    const live = new DatabaseSync(source)
    live.exec('PRAGMA journal_mode = WAL; CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT);')
    return { root, source, destDir: path.join(root, 'backups'), live, names: () => readdirSync(path.join(root, 'backups')).sort() }
  }
  const rows = (file: string) => {
    const db = new DatabaseSync(file, { readOnly: true })
    try { return Number(db.prepare('SELECT count(*) AS n FROM items').get()?.n) } finally { db.close() }
  }

  it('clones a database that is open and has committed rows only in its WAL, as one file that restores', () => {
    const { root, source, destDir, live, names } = setup()
    try {
      live.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO items(body) VALUES ('wal-a'), ('wal-b');")
      const { file, full, fullProblem } = backupSqlite(source, destDir, START, { freeBytes: () => Infinity, cloneFile: copyFileSync })
      live.exec('DELETE FROM items')

      expect(fullProblem).toBeUndefined()
      expect(names()).toEqual(['manor-2026-12-01T030000Z.db', 'manor-full-2026-12-01T030000Z.db'])
      expect(statSync(file).mode & 0o777).toBe(0o600)
      const restored = path.join(root, 'restored.db')
      copyFileSync(file, restored)
      expect(rows(restored)).toBe(2)
      expect(rows(full!)).toBe(2)
    } finally {
      live.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('stays consistent while another process commits and checkpoints', async () => {
    const { root, source, destDir, live } = setup()
    live.exec('CREATE TABLE pair (id INTEGER PRIMARY KEY, a INTEGER, b INTEGER); INSERT INTO pair VALUES (1, 0, 0);')
    live.close()
    // Both columns move in one commit on different rows' pages; a torn copy would show them apart.
    const writer = spawn(process.execPath, ['--no-warnings', '-e', `
      const { DatabaseSync } = require('node:sqlite')
      const db = new DatabaseSync(process.argv[1])
      db.exec('PRAGMA busy_timeout = 5000; PRAGMA wal_autocheckpoint = 5')
      process.stdout.write('ready')
      for (let n = 1; ; n += 1) {
        db.exec('BEGIN')
        db.prepare('INSERT INTO items(body) VALUES (?)').run('x'.repeat(3000))
        db.exec('UPDATE pair SET a = a + 1, b = (SELECT count(*) FROM items)')
        db.exec('COMMIT')
        if (n % 7 === 0) db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      }`, source], { stdio: ['ignore', 'pipe', 'inherit'] })
    try {
      await new Promise((resolve) => writer.stdout.once('data', resolve))
      for (let night = 0; night < 12; night += 1) {
        const { file } = backupSqlite(source, destDir, START + night * DAY, { freeBytes: () => 0 })
        const copy = new DatabaseSync(file, { readOnly: true })
        const pair = copy.prepare('SELECT a, b, (SELECT count(*) FROM items) AS n FROM pair').get()!
        copy.close()
        expect(pair.a).toBe(pair.n)
        expect(pair.b).toBe(pair.n)
        // The writer goes on after every backup. Waited for, since its checkpoint may still sleep off the backup's lock.
        await vi.waitFor(() => expect(rows(source)).toBeGreaterThan(Number(pair.n)), { timeout: 10_000, interval: 20 })
      }
    } finally {
      writer.kill('SIGKILL')
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps fourteen nights and one full copy, which a newer full copy replaces after a week', () => {
    const { root, source, destDir, live, names } = setup()
    try {
      const fulls: string[] = []
      for (let night = 0; night < 30; night += 1) {
        live.exec("INSERT INTO items(body) VALUES ('night')")
        const { full } = backupSqlite(source, destDir, START + night * DAY, { freeBytes: () => Infinity, cloneFile: copyFileSync })
        if (full !== undefined) fulls.push(path.basename(full))
      }
      expect(fulls.map((name) => name.slice(11, 21))).toEqual(['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29'])
      expect(names().filter((name) => name.startsWith('manor-full-'))).toEqual([fulls.at(-1)])
      const nightly = names().filter((name) => !name.startsWith('manor-full-'))
      // Fourteen whole days back from the newest, which is itself the fifteenth file.
      expect(nightly).toHaveLength(15)
      expect(nightly.map((name) => rows(path.join(destDir, name)))).toEqual(Array.from({ length: 15 }, (_, index) => index + 16))
    } finally {
      live.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('never removes the only full copy, an older copy when tonight failed, or a file it did not write', () => {
    const { root, source, destDir, live, names } = setup()
    const options = { freeBytes: () => Infinity, cloneFile: copyFileSync }
    try {
      backupSqlite(source, destDir, START, options)
      for (const name of ['before-something.db', 'hosted.json', 'notes.txt']) {
        writeFileSync(path.join(destDir, name), 'x')
        utimesSync(path.join(destDir, name), new Date(0), new Date(0))
      }
      // No room for a new full copy: the old one stays, however old, and the night still counts.
      const later = backupSqlite(source, destDir, START + 60 * DAY, { ...options, freeBytes: () => 0 })
      expect(later.fullProblem).toBe('not enough free disk space')
      expect(names()).toEqual(['before-something.db', 'hosted.json', 'manor-2027-01-30T030000Z.db', 'manor-full-2026-12-01T030000Z.db', 'notes.txt'])

      // A copy that fails SQLite's check is dropped and prunes nothing.
      live.exec("INSERT INTO items(body) VALUES ('a'); PRAGMA wal_checkpoint(TRUNCATE);")
      const before = names()
      expect(() => backupSqlite(source, destDir, START + 120 * DAY, { ...options, cloneFile: (from, to) => {
        const bytes = readFileSync(from)
        if (!to.endsWith('-wal')) bytes.fill(0xff, 4096, 8192)
        writeFileSync(to, bytes)
      } })).toThrow(/malformed|SQLite's own check/)
      expect(names()).toEqual(before)
    } finally {
      live.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('writes the nightly copy in full where files cannot be cloned', () => {
    const { root, source, destDir, live, names } = setup()
    try {
      live.exec("INSERT INTO items(body) VALUES ('a')")
      const result = backupSqlite(source, destDir, START, { freeBytes: () => Infinity, cloneFile: (_from, to) => {
        writeFileSync(to, 'half a file')
        throw new Error('ENOTSUP')
      } })
      expect(names()).toEqual([path.basename(result.file)])
      expect(rows(result.file)).toBe(1)
    } finally {
      live.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('pre-migration snapshot', () => {
  it('copies an existing database before migrating it, keeps the last two and skips a fresh one', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'manor-premigrate-'))
    const filename = path.join(root, 'manor.db')
    const snapshots = () => readdirSync(path.join(root, 'pre-migration')).sort()

    openSqlite(filename).close()
    expect(existsSync(path.join(root, 'pre-migration'))).toBe(false)

    for (const version of [8, 7, 6]) {
      const db = new DatabaseSync(filename)
      asOlderManor(db, version)
    db.exec(`INSERT INTO records(collection, key, value) VALUES('notes', 'v${version}', '{}');`)
      db.close()
      openSqlite(filename).close()
      // Distinct mtimes, so "the last two" is decided by age and not by name.
      for (const name of snapshots()) utimesSync(path.join(root, 'pre-migration', name), new Date(), new Date(Date.now() - 60_000))
    }

    const kept = snapshots()
    expect(kept).toHaveLength(2)
    const newest = kept.find((name) => name.startsWith('manor-v6-'))
    expect(newest).toBeDefined()
    const copy = new DatabaseSync(path.join(root, 'pre-migration', newest!), { readOnly: true })
    expect(copy.prepare('PRAGMA user_version').get()?.user_version).toBe(6)
    expect(copy.prepare("SELECT key FROM records WHERE collection = 'notes' ORDER BY key").all().map((row) => row.key)).toEqual(['v6', 'v7', 'v8'])
    copy.close()
  })

  it('refuses to start, and changes nothing, when the copy cannot be made', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'manor-premigrate-fail-'))
    const filename = path.join(root, 'manor.db')
    openSqlite(filename).close()
    const db = new DatabaseSync(filename)
    asOlderManor(db, 8)
    db.close()
    // A file where the snapshot folder should be makes the copy fail.
    writeFileSync(path.join(root, 'pre-migration'), 'not a folder')

    expect(() => openSqlite(filename)).toThrow('Could not copy the database before migrating it')
    const after = new DatabaseSync(filename, { readOnly: true })
    expect(after.prepare('PRAGMA user_version').get()?.user_version).toBe(8)
    after.close()
  })

  it('names the schema version of the newest migration file', () => {
    const files = readdirSync(fileURLToPath(new URL('../sqlite/migrations/', import.meta.url)))
    const newest = Math.max(...files.map((name) => Number.parseInt(name, 10)).filter(Number.isFinite))
    expect(SQLITE_SCHEMA_VERSION).toBe(newest)
  })

  it('clones a consistent, restorable copy including uncheckpointed WAL content', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'manor-premigrate-wal-'))
    try {
      const filename = path.join(root, 'manor.db')
      const db = new DatabaseSync(filename)
      db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA wal_autocheckpoint = 0;')
      db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT);')
      db.exec("INSERT INTO items VALUES (1, 'base-row');")
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
      // Write rows that remain uncheckpointed in the WAL file.
      db.exec("INSERT INTO items VALUES (2, 'wal-row-a'), (3, 'wal-row-b');")
      expect(existsSync(`${filename}-wal`)).toBe(true)
      expect(statSync(`${filename}-wal`).size).toBeGreaterThan(0)

      const dest = snapshotBeforeMigration(db, filename, 12, Date.parse('2026-12-15T12:00:00Z'))
      // Mutate the live database after snapshot to verify copy-on-write isolation.
      db.exec("DELETE FROM items WHERE id = 2; INSERT INTO items VALUES (4, 'after-migration');")
      expect(db.prepare('PRAGMA synchronous').get()?.synchronous).toBe(2)
      db.close()

      // Copy only the single snapshot file to a clean directory with no -wal or -shm.
      const restoreDir = path.join(root, 'restored')
      mkdirSync(restoreDir, { recursive: true })
      const restoredPath = path.join(restoreDir, 'manor.db')
      copyFileSync(dest, restoredPath)
      if (process.platform === 'darwin') {
        // A file clone keeps WAL format byte 2 in the SQLite header; VACUUM INTO resets it to 1.
        expect(readFileSync(restoredPath)[18]).toBe(2)
      }

      const readOnly = new DatabaseSync(restoredPath, { readOnly: true })
      expect(readOnly.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
      expect(readOnly.prepare('SELECT id, body FROM items ORDER BY id').all()).toEqual([
        { id: 1, body: 'base-row' },
        { id: 2, body: 'wal-row-a' },
        { id: 3, body: 'wal-row-b' },
      ])
      readOnly.close()

      // Also verify the restored copy opens read-write and accepts new writes cleanly.
      const restored = new DatabaseSync(restoredPath)
      restored.exec("INSERT INTO items VALUES (5, 'post-restore');")
      expect(restored.prepare('SELECT count(*) AS count FROM items').get()).toEqual({ count: 4 })
      restored.close()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('falls back to VACUUM INTO when cloning is unsupported or WAL checkpoint is blocked', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'manor-premigrate-fallback-'))
    try {
      const filename = path.join(root, 'manor.db')
      const db = new DatabaseSync(filename)
      db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA wal_autocheckpoint = 0;')
      db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT);')
      db.exec("INSERT INTO items VALUES (1, 'before-fallback'), (2, 'in-wal');")

      // Case 1: filesystem clone fails after creating a partial destination file.
      let cloneCalls = 0
      const fromCloneFailure = snapshotBeforeMigration(db, filename, 10, Date.parse('2026-12-15T12:00:00Z'), {
        cloneFile: (_source, dest) => {
          cloneCalls += 1
          writeFileSync(dest, 'partial-garbage')
          throw Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' })
        },
      })
      expect(cloneCalls).toBe(1)
      expect(readFileSync(fromCloneFailure)[18]).toBe(1)
      const firstCopy = new DatabaseSync(fromCloneFailure, { readOnly: true })
      expect(firstCopy.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
      expect(firstCopy.prepare('SELECT id, body FROM items ORDER BY id').all()).toEqual([
        { id: 1, body: 'before-fallback' },
        { id: 2, body: 'in-wal' },
      ])
      firstCopy.close()

      // Case 2: an active reader blocks TRUNCATE checkpoint, so clone is skipped and VACUUM INTO runs.
      const reader = new DatabaseSync(filename, { readOnly: true })
      reader.exec('BEGIN DEFERRED')
      reader.prepare('SELECT count(*) FROM items').get()
      db.exec("INSERT INTO items VALUES (3, 'while-reader-open');")
      let cloneCallsWhenBusy = 0
      const fromBusyWal = snapshotBeforeMigration(db, filename, 11, Date.parse('2026-12-15T12:01:00Z'), {
        cloneFile: () => {
          cloneCallsWhenBusy += 1
        },
      })
      reader.exec('COMMIT')
      reader.close()
      db.close()

      expect(cloneCallsWhenBusy).toBe(0)
      const secondCopy = new DatabaseSync(fromBusyWal, { readOnly: true })
      expect(secondCopy.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
      expect(secondCopy.prepare('SELECT id, body FROM items ORDER BY id').all()).toEqual([
        { id: 1, body: 'before-fallback' },
        { id: 2, body: 'in-wal' },
        { id: 3, body: 'while-reader-open' },
      ])
      secondCopy.close()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
