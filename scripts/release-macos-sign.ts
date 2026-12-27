// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Give the bundled macOS sidecar its Hardened Runtime entitlements, then build the .dmg.
 *
 * tauri-bundler 2.10.3 signs every externalBin with one entitlements setting
 * (bundle.macOS.entitlements), so a sidecar signature written earlier is replaced
 * and the bundled ert-server has no entitlements. This script runs after
 * `tauri build --bundles app`: it signs Contents/MacOS/ert-server with
 * src-tauri/sidecar-entitlements.plist, seals the .app again without entitlements,
 * and creates the .dmg from that same .app. The updater archive is packed later
 * from the same .app. A second `tauri bundle` would rebuild and re-sign the .app.
 *
 * Usage: tsx scripts/release-macos-sign.ts [--sign-only] <path to .app>
 * --sign-only stops after signing and verification, for builds that ship no .dmg.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENTITLEMENTS = path.join(root, 'src-tauri', 'sidecar-entitlements.plist')
const SIDECAR = path.join('Contents', 'MacOS', 'ert-server')

type MacConfig = { bundle?: { macOS?: { signingIdentity?: string; entitlements?: unknown } } }

export type Command = { command: string; args: string[] }

/** The script only knows the ad-hoc identity, and a shared entitlements file would reach the main binary. */
export function assertAdHocWithoutSharedEntitlements(config: MacConfig): void {
  const mac = config.bundle?.macOS
  if (mac?.signingIdentity !== '-') {
    throw new Error('bundle.macOS.signingIdentity must be "-"; this script signs ad hoc only')
  }
  if (mac.entitlements !== undefined) {
    throw new Error('bundle.macOS.entitlements must not be set; entitlements belong to the sidecar only')
  }
}

/** Inside out: the sidecar first, then the .app without --deep, so the outer seal covers the new sidecar signature. */
export function signingCommands(app: string, entitlements: string = ENTITLEMENTS): Command[] {
  const sidecar = path.join(app, SIDECAR)
  return [
    { command: 'codesign', args: ['--force', '--sign', '-', '--options', 'runtime', '--entitlements', entitlements, sidecar] },
    { command: 'codesign', args: ['--force', '--sign', '-', '--options', 'runtime', app] },
    { command: 'codesign', args: ['--verify', '--deep', '--strict', app] },
  ]
}

export function parseArgs(argv: string[]): { app: string; signOnly: boolean } {
  const signOnly = argv.includes('--sign-only')
  const rest = argv.filter((arg) => arg !== '--sign-only')
  const usage = 'Usage: tsx scripts/release-macos-sign.ts [--sign-only] <path to .app>'
  if (rest.length !== 1 || rest[0].startsWith('--')) throw new Error(usage)
  return { app: rest[0], signOnly }
}

/** The .dmg goes to bundle/dmg, so the .app must be in bundle/macos. Returns the bundle folder. */
export function bundleRootOf(app: string): string {
  const macosDir = path.dirname(app)
  if (path.basename(macosDir) !== 'macos' || path.basename(path.dirname(macosDir)) !== 'bundle') {
    throw new Error(`expected the .app in a bundle/macos folder: ${app}`)
  }
  return path.dirname(macosDir)
}

/** Product name from the .app file name, version from the built Info.plist (a tag build overlays the version). */
export function dmgFileName(app: string, version: string): string {
  const product = path.basename(app, '.app')
  if (!product || !/^\d+\.\d+\.\d+/.test(version)) throw new Error(`cannot name the .dmg for ${app} with version "${version}"`)
  return `${product}_${version}_universal.dmg`
}

function run(step: Command): string {
  return execFileSync(step.command, step.args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function bundleVersion(app: string): string {
  const plist = path.join(app, 'Contents', 'Info.plist')
  return run({ command: 'plutil', args: ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist] }).trim()
}

function removeOldDmgs(dmgDir: string): void {
  if (!existsSync(dmgDir)) return
  for (const entry of readdirSync(dmgDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.dmg')) rmSync(path.join(dmgDir, entry.name))
  }
}

function assertNoFinderInfo(app: string): void {
  const attributes = run({ command: 'xattr', args: [app] })
  if (attributes.split(/\r?\n/).includes('com.apple.FinderInfo')) {
    throw new Error(`${app} has a com.apple.FinderInfo attribute`)
  }
}

/** bundle/macos/<app>.app -> bundle/dmg/<product>_<version>_universal.dmg, the folder and name Tauri uses. */
function createDmg(app: string): string {
  const dmgDir = path.join(bundleRootOf(app), 'dmg')
  removeOldDmgs(dmgDir)
  mkdirSync(dmgDir, { recursive: true })
  const dmg = path.join(dmgDir, dmgFileName(app, bundleVersion(app)))
  const stage = mkdtempSync(path.join(tmpdir(), 'ert-dmg-'))
  try {
    // ditto keeps symlinks and the code signature. hdiutil does not drive Finder, so no FinderInfo is added.
    const staged = path.join(stage, path.basename(app))
    run({ command: 'ditto', args: [app, staged] })
    symlinkSync('/Applications', path.join(stage, 'Applications'))
    assertNoFinderInfo(staged)
    run({ command: 'hdiutil', args: ['create', '-volname', path.basename(app, '.app'), '-srcfolder', stage, '-ov', '-format', 'UDZO', dmg] })
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  return dmg
}

export function signAndPackage(app: string, signOnly = false): string | undefined {
  if (!app.endsWith('.app') || !existsSync(path.join(app, SIDECAR))) {
    throw new Error(`expected a bundled .app that contains ${SIDECAR}: ${app}`)
  }
  if (!signOnly) bundleRootOf(app)
  const config = JSON.parse(readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')) as MacConfig
  assertAdHocWithoutSharedEntitlements(config)
  for (const step of signingCommands(app)) run(step)
  return signOnly ? undefined : createDmg(app)
}

const entry = process.argv[1] ?? ''
if (entry.endsWith('release-macos-sign.ts') || entry.endsWith('release-macos-sign.js')) {
  try {
    const { app, signOnly } = parseArgs(process.argv.slice(2))
    const dmg = signAndPackage(path.resolve(app), signOnly)
    console.log(dmg ? `Signed ${app} and wrote ${dmg}` : `Signed ${app}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
