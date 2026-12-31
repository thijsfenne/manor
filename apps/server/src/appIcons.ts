import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const APP_ICON_PREFIX = '/media/app-icon/'

/** Drawn at 20px at most, so this is sharp on any screen. */
const PIXELS = '64'

/** An installed app's icon as a PNG, about 20 ms of work. Fails for an app that ships no icon file of its own. */
async function readAppIcon(bundle: string): Promise<Buffer> {
  const { stdout } = await execFileAsync('/usr/bin/plutil', ['-extract', 'CFBundleIconFile', 'raw', path.join(bundle, 'Contents/Info.plist')], { timeout: 5_000 })
  const icon = path.join(bundle, 'Contents/Resources', `${path.basename(stdout.trim(), '.icns')}.icns`)
  const folder = await mkdtemp(path.join(tmpdir(), 'manor-app-icon-'))
  try {
    const out = path.join(folder, 'icon.png')
    await execFileAsync('/usr/bin/sips', ['-s', 'format', 'png', '-Z', PIXELS, icon, '--out', out], { timeout: 5_000 })
    return await readFile(out)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/**
 * Serves the icons of apps on this Mac under links this process handed out, so no link
 * reads any other file. An app is read once, when its icon is first asked for.
 */
export function createAppIcons(read: (bundle: string) => Promise<Buffer> = readAppIcon) {
  const links = new Map<string, string>()
  const icons = new Map<string, () => Promise<Buffer | undefined>>()

  return {
    src(bundle: string): string {
      let link = links.get(bundle)
      if (link === undefined) {
        const id = randomUUID()
        let icon: Promise<Buffer | undefined> | undefined
        icons.set(id, () => (icon ??= read(bundle).catch(() => undefined)))
        links.set(bundle, link = `${APP_ICON_PREFIX}${id}`)
      }
      return link
    },
    handle(request: IncomingMessage, response: ServerResponse): boolean {
      if (request.url?.startsWith(APP_ICON_PREFIX) !== true) return false
      const icon = request.method === 'GET' ? icons.get(request.url.slice(APP_ICON_PREFIX.length)) : undefined
      void Promise.resolve(icon?.()).then((bytes) => {
        if (bytes === undefined) {
          response.writeHead(404, { 'cache-control': 'no-store' }).end()
          return
        }
        response.writeHead(200, {
          'content-type': 'image/png',
          'content-length': String(bytes.byteLength),
          'x-content-type-options': 'nosniff',
          'cache-control': 'private, max-age=86400, immutable',
        }).end(bytes)
      })
      return true
    },
  }
}
