import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import {
  computeNativeFingerprint,
  extractMobileLockSection,
  findCachedApp,
  fingerprintMatches,
  readInstalledRecord,
  saveCachedApp,
  writeInstalledRecord,
} from './native-fingerprint.mjs'

const folders = []
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'verify-mobile-fp-'))
  folders.push(root)
  mkdirSync(join(root, 'apps/mobile/src'), { recursive: true })
  mkdirSync(join(root, 'apps/mobile/plugins/notif'), { recursive: true })
  mkdirSync(join(root, 'apps/mobile/modules/paste/ios'), { recursive: true })
  mkdirSync(join(root, 'apps/mobile/assets/images'), { recursive: true })
  writeFileSync(
    join(root, 'apps/mobile/package.json'),
    JSON.stringify({
      name: '@manor/mobile',
      dependencies: { expo: '~57.0.32', 'react-native': '0.86.3' },
      devDependencies: { vitest: '^4.1.11' },
      scripts: { test: 'vitest run' },
    }, null, 2),
  )
  writeFileSync(
    join(root, 'pnpm-lock.yaml'),
    [
      'importers:',
      '  apps/mobile:',
      '    dependencies:',
      '      expo:',
      '        specifier: ~57.0.32',
      '        version: 57.0.32',
      '    devDependencies:',
      '      vitest:',
      '        specifier: ^4.1.11',
      '        version: 4.1.11',
      '  apps/web:',
      '    dependencies:',
      '      react:',
      '        version: 19.2.3',
    ].join('\n') + '\n',
  )
  writeFileSync(
    join(root, 'apps/mobile/app.json'),
    JSON.stringify({ expo: { name: 'Manor', icon: './assets/images/icon.png' } }, null, 2),
  )
  writeFileSync(join(root, 'apps/mobile/assets/images/icon.png'), 'png-v1')
  writeFileSync(join(root, 'apps/mobile/plugins/notif/plugin.js'), 'module.exports = () => {}')
  writeFileSync(join(root, 'apps/mobile/modules/paste/ios/Paste.swift'), 'class Paste {}')
  writeFileSync(join(root, 'apps/mobile/src/App.tsx'), 'export const App = () => null')
  return root
}

describe('native-fingerprint', () => {
  it('ignores JS source edits, scripts, devDependencies and other workspace lockfile entries', () => {
    const root = makeRepo()
    const before = computeNativeFingerprint(root)
    assert.equal(before.iosHash, null)

    writeFileSync(join(root, 'apps/mobile/src/App.tsx'), 'export const App = () => "changed"')
    writeFileSync(
      join(root, 'apps/mobile/package.json'),
      JSON.stringify({
        name: '@manor/mobile',
        dependencies: { 'react-native': '0.86.3', expo: '~57.0.32' },
        devDependencies: { vitest: '^9.0.0' },
        scripts: { test: 'vitest run', extra: 'echo hi' },
      }, null, 2),
    )
    const afterEdit = computeNativeFingerprint(root)
    assert.deepEqual(afterEdit, before)
  })

  it('changes sourceHash on native dependency, lockfile, app.json, plugin or module edits', () => {
    const root = makeRepo()
    const base = computeNativeFingerprint(root)

    // Native dependency change
    writeFileSync(
      join(root, 'apps/mobile/package.json'),
      JSON.stringify({ dependencies: { expo: '~57.0.32', 'react-native': '0.86.3', 'expo-haptics': '~1.0.0' } }),
    )
    assert.notEqual(computeNativeFingerprint(root).sourceHash, base.sourceHash)

    // Lockfile resolved version change
    const root2 = makeRepo()
    writeFileSync(
      join(root2, 'pnpm-lock.yaml'),
      extractMobileLockSection('') + 'importers:\n  apps/mobile:\n    dependencies:\n      expo:\n        specifier: ~57.0.32\n        version: 57.0.34\n',
    )
    assert.notEqual(computeNativeFingerprint(root2).sourceHash, base.sourceHash)

    // app.json change
    const root3 = makeRepo()
    writeFileSync(join(root3, 'apps/mobile/app.json'), JSON.stringify({ expo: { name: 'Manor2', icon: './assets/images/icon.png' } }))
    assert.notEqual(computeNativeFingerprint(root3).sourceHash, base.sourceHash)

    // Local native module Swift edit
    const root4 = makeRepo()
    writeFileSync(join(root4, 'apps/mobile/modules/paste/ios/Paste.swift'), 'class Paste { func v2() {} }')
    assert.notEqual(computeNativeFingerprint(root4).sourceHash, base.sourceHash)
  })

  it('matches a worktree without ios/ against a build that recorded iosHash, and detects Podfile/ios edits', () => {
    const root = makeRepo()
    const pre = computeNativeFingerprint(root)
    mkdirSync(join(root, 'apps/mobile/ios/Manor'), { recursive: true })
    mkdirSync(join(root, 'apps/mobile/ios/Pods'), { recursive: true })
    mkdirSync(join(root, 'apps/mobile/ios/build'), { recursive: true })
    writeFileSync(join(root, 'apps/mobile/ios/Podfile'), 'platform :ios, "16.0"')
    writeFileSync(join(root, 'apps/mobile/ios/Podfile.lock'), 'PODS: v1')
    writeFileSync(join(root, 'apps/mobile/ios/Pods/ignored.swift'), 'ignored')
    writeFileSync(join(root, 'apps/mobile/ios/build/ignored.o'), 'ignored')
    const built = computeNativeFingerprint(root)

    assert.equal(built.sourceHash, pre.sourceHash)
    assert.ok(built.iosHash)
    // Worktree without ios/ matches built record
    assert.equal(fingerprintMatches(built, pre), true)
    // Same checkout with ios/ matches built record
    assert.equal(fingerprintMatches(built, built), true)

    // Editing Podfile invalidates match
    writeFileSync(join(root, 'apps/mobile/ios/Podfile'), 'platform :ios, "17.0"')
    const edited = computeNativeFingerprint(root)
    assert.equal(fingerprintMatches(built, edited), false)
  })

  it('caches built .app bundles, writes installed metadata, and prunes old entries', () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'verify-mobile-cache-'))
    const fakeApp = mkdtempSync(join(tmpdir(), 'verify-mobile-app-'))
    folders.push(cacheDir, fakeApp)
    const appBundle = join(fakeApp, 'Manor.app')
    mkdirSync(appBundle, { recursive: true })
    writeFileSync(join(appBundle, 'Manor'), 'binary')

    saveCachedApp(cacheDir, appBundle, { sourceHash: 'aaa111', iosHash: 'ios1' }, { maxEntries: 2 })
    saveCachedApp(cacheDir, appBundle, { sourceHash: 'bbb222', iosHash: 'ios2' }, { maxEntries: 2 })
    saveCachedApp(cacheDir, appBundle, { sourceHash: 'ccc333', iosHash: 'ios3' }, { maxEntries: 2 })

    assert.equal(findCachedApp(cacheDir, { sourceHash: 'ccc333', iosHash: null })?.meta.sourceHash, 'ccc333')
    assert.equal(findCachedApp(cacheDir, { sourceHash: 'ccc333', iosHash: 'ios-diff' }), null)

    // Two checkouts with the same sources and their own ios/ each keep their build.
    saveCachedApp(cacheDir, appBundle, { sourceHash: 'ccc333', iosHash: 'ios-other' }, { maxEntries: 3 })
    assert.equal(findCachedApp(cacheDir, { sourceHash: 'ccc333', iosHash: 'ios3' })?.meta.iosHash, 'ios3')
    assert.equal(findCachedApp(cacheDir, { sourceHash: 'ccc333', iosHash: 'ios-other' })?.meta.iosHash, 'ios-other')
    assert.equal(findCachedApp(cacheDir, { sourceHash: 'ccc333', iosHash: null })?.meta.sourceHash, 'ccc333')

    writeInstalledRecord(cacheDir, 'UDID-1', { sourceHash: 'ccc333', iosHash: 'ios3', appMtimeMs: 12345 })
    assert.deepEqual(readInstalledRecord(cacheDir, 'UDID-1'), { sourceHash: 'ccc333', iosHash: 'ios3', appMtimeMs: 12345 })
  })
})
