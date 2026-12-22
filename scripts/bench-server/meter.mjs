/**
 * Loaded into the benchmarked server with `--import`: counts the processes it starts by
 * name, and on SIGUSR2 writes that count, its own CPU time and its heap to METER_FILE.
 */
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { basename } from 'node:path'
import { writeFileSync } from 'node:fs'

const childProcess = createRequire(import.meta.url)('node:child_process')
const started = {}
for (const name of ['spawn', 'execFile', 'execFileSync', 'spawnSync']) {
  const original = childProcess[name]
  const counted = function (command, ...rest) {
    const key = basename(String(command))
    started[key] = (started[key] ?? 0) + 1
    return original.call(this, command, ...rest)
  }
  // `promisify(execFile)` reads this symbol, so the copy must keep it.
  for (const symbol of Object.getOwnPropertySymbols(original)) {
    const custom = original[symbol]
    counted[symbol] = typeof custom === 'function' ? function (command, ...rest) {
      const key = basename(String(command))
      started[key] = (started[key] ?? 0) + 1
      return custom.call(this, command, ...rest)
    } : custom
  }
  childProcess[name] = counted
}
syncBuiltinESMExports()

const file = process.env.METER_FILE
delete process.env.METER_FILE
process.on('SIGUSR2', () => {
  const { user, system } = process.cpuUsage()
  const { heapUsed, heapTotal, external } = process.memoryUsage()
  writeFileSync(file, JSON.stringify({ at: Date.now(), cpuMs: Math.round((user + system) / 1000), heapUsed, heapTotal, external, started }))
})
