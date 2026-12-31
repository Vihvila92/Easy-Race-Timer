// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const release = readFileSync('.github/workflows/release.yml', 'utf8')
const ci = readFileSync('.github/workflows/ci.yml', 'utf8')

function job(name: string): string {
  const match = release.split(new RegExp(`^ {2}${name}:`, 'm'))
  return match[1]?.split(/^ {2}[a-z]+:/m)[0] ?? ''
}

const tagRelease = "github.event_name == 'push' && github.ref_type == 'tag'"

const pullRequestPaths = [
  'package.json',
  '.nvmrc',
  'rust-toolchain.toml',
  'scripts/build-sidecar.ts',
  'scripts/sidecar-*.ts',
  'scripts/argon-smoke.mjs',
  'scripts/desktop-smoke*.mjs',
  'scripts/release-*.ts',
  'packages/**',
  "'!packages/**/*.test.ts'",
  "'!packages/**/*.test.tsx'",
  "'!packages/**/*.md'",
  'pnpm-lock.yaml',
  'src-tauri/**',
  '.github/workflows/release.yml',
]

function expectPullRequestJob(body: string): void {
  expect(body).not.toContain('github.event_name')
  expect(body).not.toContain('secrets.')
  expect(body).not.toContain('environment:')
  expect(body).not.toContain('github.token')
}

function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  return from === -1 || to === -1 ? '' : source.slice(from, to)
}

describe('release workflow pins and triggers', () => {
  it('defaults to contents read and pins every action to a commit SHA', () => {
    expect(release).toMatch(/^permissions:\n {2}contents: read\n/m)
    const uses = release.split('\n').filter((line) => line.includes('uses:'))
    expect(uses.length).toBeGreaterThan(0)
    for (const line of uses) {
      expect(line).toMatch(/uses: \S+@[0-9a-f]{40} # /)
    }
    // Assert the pin format, not a SHA, so Dependabot bumps pass without editing this test.
    const pins = [release, ci].flatMap((source) => source.match(/dtolnay\/rust-toolchain@\S+ # .*/g) ?? [])
    expect(pins.length).toBeGreaterThan(0)
    for (const pin of pins) {
      expect(pin).toMatch(/^dtolnay\/rust-toolchain@[0-9a-f]{40} # master @ \d{4}-\d{2}-\d{2}$/)
    }
    expect(new Set(pins).size).toBe(1)
  })

  it('builds on tags and workflow_dispatch, and only publish can write', () => {
    expect(release).toContain('workflow_dispatch:')
    expect(release).not.toContain('workflow_call:')
    expect(release).toMatch(/tags:\n\s+- ['"]v\*['"]/)
    expect(release).toMatch(/toolchain: ['"]1\.90\.0['"]/)
    expect(release).toContain('node-version: "22.23.3"')
    expect(release).toContain('pnpm rebuild esbuild')
    expect(release).toContain('better-sqlite3-multiple-ciphers')
    expect(release).toContain('argon2')
    expect(release).toContain('scripts/argon-smoke.mjs')
    expect(release).toContain('argon2 smoke ok')
    expect(job('installers')).toContain('ERT_ARGON2_SMOKE')
    const plainModule = ['better', 'sqlite3'].join('-')
    expect(release).not.toContain(`pnpm rebuild ${plainModule} `)
    expect(release).toContain('pnpm build:sidecar')
    expect(release).toContain('rm -rf dist/sidecar')
    expect(release).toContain("cancel-in-progress: ${{ github.event_name != 'push' || github.ref_type != 'tag' }}")
    expect(release).toContain('TAURI_ENV_TARGET_TRIPLE: ${{ matrix.target }}')
    expect(release).toContain('ert-server-')
    expect(release).toContain('lipo -info')
    expect(release).toContain('file ')
    expect(job('installers')).toContain('lipo -info')
    expect(job('smoke')).toContain('desktop-smoke.mjs')
    expect(job('smoke')).toContain('macos-15')
    expect(job('smoke')).toContain('windows-2022')
    expect(job('smoke')).toContain('ubuntu-22.04')
    expect(job('smoke')).not.toContain('secrets.')
    const publish = job('publish')
    expect(publish).toContain('contents: write')
    expect(publish).toContain('id-token: write')
    expect(publish).toContain('attestations: write')
    expect(release).not.toMatch(/^ {2}check:/m)
    expect(job('installers')).not.toContain('secrets.')
    expect(job('sbom')).not.toContain('secrets.')
    expect(job('bundle')).not.toContain('secrets.')
  })
})

describe('release workflow checkout and runners', () => {
  it('checks out without credentials and disables the pnpm cache on tags', () => {
    const checkouts = release.match(/actions\/checkout@/g) ?? []
    const persisted = release.match(/persist-credentials: false/g) ?? []
    expect(checkouts.length).toBeGreaterThan(0)
    expect(persisted.length).toBe(checkouts.length)
    expect(release).not.toMatch(/^\s+cache: pnpm\s*$/m)
    expect(release).toContain("cache: ${{ github.ref_type != 'tag' && 'pnpm' || '' }}")
    expect(release).toContain("package-manager-cache: ${{ github.ref_type != 'tag' && 'true' || 'false' }}")
    expect(job('sign')).toContain('package-manager-cache: false')
  })

  it('pins runner images and ignores dependency scripts in the bundle job', () => {
    expect(release).not.toMatch(/ubuntu-latest|macos-latest|windows-latest/)
    expect(release).toContain('ubuntu-22.04')
    expect(release).toContain('ubuntu-24.04')
    expect(release).toContain('macos-15')
    expect(release).toContain('bundles: app\n')
    expect(release).not.toContain('bundles: app,dmg')
    expect(release).toContain('windows-2022')
    expect(job('bundle')).toContain('pnpm install --frozen-lockfile --ignore-scripts')
    expect(job('bundle')).toContain('pnpm rebuild esbuild')
    const sbom = job('sbom')
    expect(sbom).toContain('pnpm install --frozen-lockfile --ignore-scripts')
    expect(sbom).not.toContain('pnpm dlx')
    expect(sbom).toContain('pnpm exec cdxgen')
    expect(readFileSync('package.json', 'utf8')).toContain('"@cyclonedx/cdxgen": "12.9.3"')
  })
})

describe('release workflow publish and sign', () => {
  it('refuses to replace an existing release and attests updater files', () => {
    const publish = job('publish')
    expect(publish).not.toContain('--clobber')
    expect(publish).toContain('already exists')
    expect(publish).not.toContain('release upload')
    for (const subject of ['release/*.sig', 'release/latest.json', 'release/*.tar.gz', 'release/*.zip']) {
      expect(publish).toContain(subject)
    }
    const signatureCheck = publish.indexOf('verify-signatures --dir release')
    const releaseCreate = publish.indexOf('gh release create')
    expect(signatureCheck).toBeGreaterThan(-1)
    expect(releaseCreate).toBeGreaterThan(signatureCheck)
    expect(publish).not.toContain('TAURI_SIGNING')
    expect(publish).not.toMatch(/subject-path: release\/sbom-/)
    expect(publish).toContain('sbom-path: release/sbom-npm.cdx.json')
    expect(publish).toContain('sbom-path: release/sbom-cargo.cdx.json')
    const verify = job('verify')
    expect(verify).toContain('--clobber')
    expect(verify).toContain('assets/*.sig')
    expect(verify).toContain('assets/latest.json')
    expect(verify).toContain('assets/*.tar.gz')
    expect(verify).toContain('assets/checksums.txt')
    expect(verify).toContain('assets/sbom-npm.cdx.json')
    expect(verify).toContain('assets/sbom-cargo.cdx.json')
    expect(verify).toContain('--predicate-type https://cyclonedx.org/bom')
    expect(verify).toContain('verify-signatures')
    expect(verify).toContain('--signer-workflow Vihvila92/Easy-Race-Timer/.github/workflows/release.yml')
  })

  it('signs only on a tag push, from the release environment', () => {
    const sign = job('sign')
    expect(sign).toContain('environment: release')
    expect(sign).toContain("github.event_name == 'push' && github.ref_type == 'tag' && startsWith(github.ref, 'refs/tags/v')")
    expect(sign).toContain('TAURI_SIGNING_PRIVATE_KEY')
    expect(sign).toContain('TAURI_SIGNING_PRIVATE_KEY_PASSWORD')
    expect(sign).not.toContain('TAURI_SIGNING_PUBLIC_KEY')
    expect(sign).toContain('merge-base --is-ancestor')
    expect(sign).toContain('GIT_CONFIG_COUNT=1')
    expect(sign).toContain('GIT_CONFIG_KEY_0=http.extraheader')
    expect(sign).toContain('GIT_CONFIG_VALUE_0="AUTHORIZATION: bearer ${GITHUB_TOKEN}"')
    expect(sign).not.toContain('git -c')
    expect(sign).toContain('tag="$GITHUB_REF_NAME"')
    expect(sign).toContain('signer sign')
    expect(sign).toContain('npm ci --ignore-scripts --no-audit --no-fund')
    expect(sign).not.toContain('npm install')
    expect(sign).not.toContain('pnpm install')
    const signerLock = JSON.parse(readFileSync('tools/tauri-signer/package-lock.json', 'utf8')) as {
      packages: Record<string, { version?: string; integrity?: string }>
    }
    const signerCli = signerLock.packages['node_modules/@tauri-apps/cli']
    expect(signerCli?.version).toBe('2.12.3')
    expect(signerCli?.integrity).toMatch(/^sha512-/)
    expect(release).not.toContain('TAURI_SIGNING_PUBLIC_KEY')
    const outside = release.replace(sign, '')
    expect(outside).not.toContain('TAURI_SIGNING_PRIVATE_KEY')
  })
})

describe('release workflow pull requests', () => {
  it('runs the installer matrix and sidecar smoke test on sidecar paths', () => {
    const trigger = between(release, 'pull_request:', 'concurrency:')
    expect(trigger).toContain('paths:')
    for (const entry of pullRequestPaths) {
      expect(trigger).toContain(`- ${entry}`)
    }
    const packages = trigger.indexOf('- packages/**')
    expect(packages).toBeGreaterThanOrEqual(0)
    expect(packages).toBeLessThan(trigger.indexOf("- '!packages/**/*.test.ts'"))
    expect(trigger.indexOf("- '!packages/**/*.test.ts'")).toBeLessThan(trigger.indexOf("- '!packages/**/*.test.tsx'"))
    expect(trigger.indexOf("- '!packages/**/*.test.tsx'")).toBeLessThan(trigger.indexOf("- '!packages/**/*.md'"))
    expect(release).not.toContain('pull_request_target')
    expect(release).not.toContain('workflow_call:')
    expect(readdirSync('.github/workflows').some((name) => name.includes('smoke'))).toBe(false)
    const installers = job('installers')
    expect(installers).toContain('platform: linux')
    expect(installers).toContain('platform: macos')
    expect(installers).toContain('universal-apple-darwin')
    expect(installers).toContain('platform: windows')
    expectPullRequestJob(installers)
    const smoke = job('smoke')
    expect(smoke).toContain('desktop-smoke.mjs')
    expectPullRequestJob(smoke)
  })

  it('gates sign, publish, and release jobs to a tag push or a dry run', () => {
    for (const name of ['sign', 'publish', 'verify', 'sbom', 'bundle']) {
      expect(job(name)).toContain(tagRelease)
    }
    for (const name of ['sbom', 'bundle']) {
      expect(job(name)).toContain("github.event_name == 'workflow_dispatch'")
    }
    expect(job('sign')).toContain('environment: release')
    const environments = release.split('\n').filter((line) => line.includes('environment:'))
    expect(environments).toEqual(['    environment: release'])
    const secretUses = release.split('\n').filter((line) => line.includes('secrets.'))
    expect(secretUses.length).toBeGreaterThan(0)
    for (const line of secretUses) {
      expect(job('sign')).toContain(line.trim())
    }
    expect(release).toMatch(/^permissions:\n {2}contents: read\n/m)
    expect(release).toContain(
      'group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}',
    )
    expect(release).toContain(
      "cancel-in-progress: ${{ github.event_name != 'push' || github.ref_type != 'tag' }}",
    )
  })
})

describe('check job', () => {
  it('does not build installers', () => {
    expect(ci).toMatch(/^ {2}check:/m)
    expect(ci).not.toContain('tauri build')
    expect(ci).not.toContain('pnpm tauri')
    expect(ci).not.toContain('tauri-apps')
    expect(ci).not.toContain('build:sidecar')
    expect(ci).not.toContain('attest')
    expect(ci).toContain('cargo clippy --all-targets --locked -- -D warnings')
  })
})

describe('macOS signing order', () => {
  it('builds the app, signs it and builds the dmg, then packs and collects', () => {
    const installers = job('installers')
    const steps = [
      '- name: Build Tauri bundles',
      '- name: Sign the macOS app and build the dmg',
      '- name: Pack unsigned updater archives',
      '- name: Collect installers',
    ].map((name) => installers.indexOf(name))
    expect(steps.every((index) => index >= 0)).toBe(true)
    expect([...steps].sort((a, b) => a - b)).toEqual(steps)
    const sign = installers.slice(steps[1], steps[2])
    expect(sign).toContain("if: matrix.platform == 'macos'")
    expect(sign).toContain('scripts/release-macos-sign.ts')
    expect(sign).toContain('universal-apple-darwin/release/bundle/macos/Easy Race Timer.app')
    expect(installers).not.toContain('tauri bundle')
  })
})

describe('Windows sidecar signature check', () => {
  it('requires NotSigned on Windows and fails when no sidecar was built', () => {
    const installers = job('installers')
    const order = [
      '- name: Build the Node sidecar',
      '- name: Build Tauri bundles',
      '- name: Check the Windows sidecar signature',
      '- name: Sign the macOS app and build the dmg',
      '- name: Pack unsigned updater archives',
    ].map((name) => installers.indexOf(name))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    const authenticode = between(installers, 'Check the Windows sidecar signature', 'Sign the macOS app and build the dmg')
    expect(authenticode).toContain("if: matrix.platform == 'windows'")
    expect(authenticode).toContain('shell: pwsh')
    expect(authenticode).toContain('Get-AuthenticodeSignature')
    expect(authenticode).toContain("-ne 'NotSigned'")
    // An empty match must fail the step instead of passing with nothing checked.
    expect(authenticode).toContain("if ($sidecars.Count -eq 0) { throw 'sidecar binary was not built' }")
  })
})
