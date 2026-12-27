// SPDX-License-Identifier: AGPL-3.0-only
/* global console */
/**
 * macOS signature checks for the desktop smoke test.
 *
 * The smoke test launches the .app copied from the .dmg without re-signing it.
 * Before any xattr call it verifies the signature and reads
 * `codesign -dv --entitlements :- --xml` for the .app and for
 * Contents/MacOS/ert-server, once per architecture. It then compares the
 * CDHashes with those of the .app in the updater archive (.app.tar.gz).
 * Output that cannot be parsed fails the check.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ARCHITECTURES = ['arm64', 'x86_64']
const SIDECAR_ENTITLEMENTS = [
  'com.apple.security.cs.allow-jit',
  'com.apple.security.cs.disable-library-validation',
]
const FORBIDDEN_ENTITLEMENTS = [
  'com.apple.security.cs.allow-dyld-environment-variables',
  'com.apple.security.cs.disable-executable-page-protection',
  'com.apple.security.get-task-allow',
]
const RUNTIME_FLAG = 0x10000

function codesign(args) {
  const result = spawnSync('codesign', args, { encoding: 'utf8' })
  if (result.error || result.status !== 0) {
    throw new Error(`codesign ${args.join(' ')} failed: ${result.stderr || result.error?.message || result.status}`)
  }
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`
}

/** Entitlement keys in XML plist output. Empty output means no entitlements. Anything else is unparseable. */
export function entitlementKeys(output) {
  const start = output.indexOf('<?xml')
  if (start === -1) {
    if (/<|\[Dict\]|bplist|Entitlements/i.test(output)) throw new Error('codesign entitlements output is not an XML plist')
    return []
  }
  const plist = output.slice(start)
  if (!plist.includes('</plist>')) throw new Error('codesign entitlements plist is truncated')
  const entries = [...plist.matchAll(/<key>([^<]+)<\/key>\s*(<[^>]*>)/g)]
  const keys = [...plist.matchAll(/<key>/g)].length
  if (entries.length !== keys) throw new Error('codesign entitlements plist has a key without a value')
  const disabled = entries.filter((match) => match[2] !== '<true/>').map((match) => match[1].trim())
  if (disabled.length) throw new Error(`entitlements not set to true: ${disabled.join(', ')}`)
  return entries.map((match) => match[1].trim()).sort()
}

/** True when the CodeDirectory flags include Hardened Runtime. */
export function hasHardenedRuntime(output) {
  const match = output.match(/^CodeDirectory .*\bflags=0x([0-9a-f]+)\(([^)]*)\)/m)
  if (!match) throw new Error('codesign output has no CodeDirectory flags')
  return (Number.parseInt(match[1], 16) & RUNTIME_FLAG) !== 0 && match[2].split(',').includes('runtime')
}

export function cdHash(output) {
  const hashes = [...output.matchAll(/^CDHash=([0-9a-f]+)\s*$/gm)].map((match) => match[1])
  if (hashes.length !== 1) throw new Error(`codesign output has ${hashes.length} CDHash lines, expected 1`)
  return hashes[0]
}

function sameKeys(actual, expected) {
  return actual.length === expected.length && actual.every((key, index) => key === [...expected].sort()[index])
}

/**
 * role is 'app' (main binary, no entitlements) or 'sidecar' (exactly the sidecar plist keys).
 * Returns the CDHash.
 */
export function assertSignature(label, role, output) {
  if (!hasHardenedRuntime(output)) throw new Error(`${label}: Hardened Runtime flag is missing`)
  const keys = entitlementKeys(output)
  const forbidden = keys.filter((key) => FORBIDDEN_ENTITLEMENTS.includes(key))
  if (forbidden.length) throw new Error(`${label}: forbidden entitlements ${forbidden.join(', ')}`)
  if (role === 'app' && keys.length) throw new Error(`${label}: main binary has entitlements ${keys.join(', ')}`)
  if (role === 'sidecar' && !sameKeys(keys, SIDECAR_ENTITLEMENTS)) {
    throw new Error(`${label}: sidecar entitlements are [${keys.join(', ')}], expected exactly [${SIDECAR_ENTITLEMENTS.join(', ')}]`)
  }
  return cdHash(output)
}

function inspect(app, arch) {
  const sidecar = path.join(app, 'Contents', 'MacOS', 'ert-server')
  const display = ['-dv', '--verbose=4', '--entitlements', ':-', '--xml', '--arch', arch]
  const found = {}
  for (const [role, target] of [['app', app], ['sidecar', sidecar]]) {
    const output = codesign([...display, target])
    console.log(`codesign ${role} ${arch}:\n${output.trim()}`)
    found[role] = assertSignature(`${role} (${arch})`, role, output)
  }
  return found
}

/** Verify and inspect both architectures. Returns CDHashes keyed by architecture. */
export function checkMacSignatures(app) {
  codesign(['--verify', '--deep', '--strict', app])
  return Object.fromEntries(ARCHITECTURES.map((arch) => [arch, inspect(app, arch)]))
}

export function findApp(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const full = path.join(dir, entry.name)
    if (entry.name.endsWith('.app')) return full
    const nested = findApp(full)
    if (nested) return nested
  }
  return undefined
}

/** The updater archive must hold the same signed code as the .dmg. */
export function checkUpdaterArchive(archive, dmgHashes) {
  const work = mkdtempSync(path.join(os.tmpdir(), 'ert-smoke-tar-'))
  try {
    const extracted = spawnSync('tar', ['-xzf', archive, '-C', work], { encoding: 'utf8' })
    if (extracted.status !== 0) throw new Error(extracted.stderr || `failed to extract ${archive}`)
    const app = findApp(work)
    if (!app) throw new Error(`No .app in ${archive}`)
    const archiveHashes = checkMacSignatures(app)
    const pairs = ARCHITECTURES.flatMap((arch) => ['app', 'sidecar'].map((role) => ({ arch, role })))
    const changed = pairs.filter(({ arch, role }) => archiveHashes[arch][role] !== dmgHashes[arch][role])
    if (changed.length) {
      const labels = changed.map(({ arch, role }) => `${role} (${arch})`).join(', ')
      throw new Error(`CDHash differs between the .dmg and ${path.basename(archive)}: ${labels}`)
    }
    console.log('updater archive CDHashes match the .dmg')
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
