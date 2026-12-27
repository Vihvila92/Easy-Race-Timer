// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertAdHocWithoutSharedEntitlements, bundleRootOf, dmgFileName, parseArgs, signingCommands } from './release-macos-sign.ts'

const app = '/tmp/bundle/macos/Easy Race Timer.app'
const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'))

describe('macOS signing after bundling', () => {
  it('signs the sidecar with the sidecar plist, then the app without entitlements or --deep', () => {
    const [sidecar, bundle, verify] = signingCommands(app)
    expect(sidecar.args.at(-1)).toBe(path.join(app, 'Contents', 'MacOS', 'ert-server'))
    expect(sidecar.args).toContain('--options')
    expect(sidecar.args).toContain('runtime')
    expect(sidecar.args[sidecar.args.indexOf('--entitlements') + 1]?.replaceAll('\\', '/')).toMatch(/src-tauri\/sidecar-entitlements\.plist$/)
    expect(bundle.args).toEqual(['--force', '--sign', '-', '--options', 'runtime', app])
    expect(verify.args).toEqual(['--verify', '--deep', '--strict', app])
    for (const step of [sidecar, bundle]) {
      expect(step.command).toBe('codesign')
      expect(step.args).not.toContain('--deep')
      expect(step.args).not.toContain('--preserve-metadata')
    }
  })

  it('accepts the committed ad-hoc config and rejects another identity or shared entitlements', () => {
    expect(() => assertAdHocWithoutSharedEntitlements(config)).not.toThrow()
    expect(() => assertAdHocWithoutSharedEntitlements({ bundle: { macOS: { signingIdentity: 'Developer ID' } } })).toThrow('signingIdentity')
    expect(() => assertAdHocWithoutSharedEntitlements({ bundle: { macOS: {} } })).toThrow('signingIdentity')
    expect(() =>
      assertAdHocWithoutSharedEntitlements({ bundle: { macOS: { signingIdentity: '-', entitlements: 'sidecar-entitlements.plist' } } }),
    ).toThrow('entitlements')
  })

  it('names the dmg from the app file name and the version in the built app', () => {
    expect(dmgFileName(app, '0.1.0')).toBe('Easy Race Timer_0.1.0_universal.dmg')
    // A tag build overlays the version, so the built app can differ from tauri.conf.json.
    expect(dmgFileName(app, '0.2.0-beta.1')).toBe('Easy Race Timer_0.2.0-beta.1_universal.dmg')
    expect(dmgFileName('/tmp/bundle/macos/ERT Smoke.app', '0.3.0')).toBe('ERT Smoke_0.3.0_universal.dmg')
    expect(() => dmgFileName(app, '')).toThrow('cannot name')
    const script = readFileSync('scripts/release-macos-sign.ts', 'utf8')
    expect(script).toContain("'plutil', args: ['-extract', 'CFBundleShortVersionString', 'raw'")
    expect(script).not.toContain('config.version')
  })

  it('signs and builds the dmg by default, and --sign-only stops after signing', () => {
    expect(parseArgs([app])).toEqual({ app, signOnly: false })
    expect(parseArgs(['--sign-only', app])).toEqual({ app, signOnly: true })
    expect(parseArgs([app, '--sign-only'])).toEqual({ app, signOnly: true })
    expect(() => parseArgs([])).toThrow('Usage')
    expect(() => parseArgs(['--sign-only'])).toThrow('Usage')
    expect(() => parseArgs(['--other', app])).toThrow('Usage')
    expect(() => parseArgs([app, '/tmp/other.app'])).toThrow('Usage')
    const script = readFileSync('scripts/release-macos-sign.ts', 'utf8')
    expect(script).toContain('return signOnly ? undefined : createDmg(app)')
  })

})

describe('macOS dmg after signing', () => {
  it('requires the app in bundle/macos before it touches bundle/dmg', () => {
    expect(bundleRootOf('/work/target/universal-apple-darwin/release/bundle/macos/Easy Race Timer.app')).toBe(
      '/work/target/universal-apple-darwin/release/bundle',
    )
    expect(() => bundleRootOf('/work/out/Easy Race Timer.app')).toThrow('bundle/macos')
    expect(() => bundleRootOf('/work/macos/Easy Race Timer.app')).toThrow('bundle/macos')
    const script = readFileSync('scripts/release-macos-sign.ts', 'utf8')
    expect(script).not.toContain('removeDmgFiles')
  })

  it('checks FinderInfo on the staged copy before hdiutil create', () => {
    const script = readFileSync('scripts/release-macos-sign.ts', 'utf8')
    const check = script.indexOf('assertNoFinderInfo(staged)')
    expect(check).toBeGreaterThan(script.indexOf("'ditto'"))
    expect(check).toBeLessThan(script.indexOf("'hdiutil'"))
    expect(script.match(/assertNoFinderInfo\(/g)).toHaveLength(2)
  })

  it('ships only the two approved sidecar entitlements', () => {
    const plist = readFileSync('src-tauri/sidecar-entitlements.plist', 'utf8')
    const keys = [...plist.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1])
    expect(keys).toEqual(['com.apple.security.cs.allow-jit', 'com.apple.security.cs.disable-library-validation'])
    expect(plist.match(/<true\/>/g)).toHaveLength(2)
  })

  it('does not use a shell and does not change the sidecar build', () => {
    const script = readFileSync('scripts/release-macos-sign.ts', 'utf8')
    expect(script).not.toMatch(/shell:\s*true|execSync\(/)
    expect(script).toContain('hdiutil')
    expect(script).toContain('/Applications')
    expect(readFileSync('scripts/build-sidecar.ts', 'utf8')).not.toContain('entitlements')
  })
})
