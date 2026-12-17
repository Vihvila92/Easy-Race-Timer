// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertEncryptedRaceFile, chooseInstaller, healthCaptureProvesReady, packagedRaceFile, redactSecrets, sqliteHeaderIsEncrypted, tasklistShowsImage, windowsInstallerArgs } from './desktop-smoke-checks.mjs'

// The smoke script starts processes only from main(). Importing it must not reach them.
const processes = vi.hoisted(() => ({ spawn: vi.fn(), spawnSync: vi.fn() }))
vi.mock('node:child_process', () => ({ ...processes, default: processes }))

const dirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ert-smoke-test-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('desktop smoke', () => {
  it('picks the dmg and the NSIS installer', () => {
    expect(chooseInstaller('macos', ['Easy Race Timer_0.1.0_universal.dmg', 'Easy Race Timer.app.tar.gz'])).toMatch(/\.dmg$/)
    expect(chooseInstaller('windows', ['Easy Race Timer_0.1.0_x64-setup.exe', 'Easy Race Timer_0.1.0_x64_en-US.msi'])).toMatch(/-setup\.exe$/)
    expect(chooseInstaller('linux', ['Easy Race Timer_0.1.0_amd64.AppImage', 'Easy Race Timer_0.1.0_amd64.deb'])).toMatch(/\.AppImage$/)
  })

  it('passes NSIS silent flags without a shell quote around the setup path', () => {
    expect(windowsInstallerArgs('C:\\ert-smoke')).toEqual(['/S', '/D=C:\\ert-smoke'])
  })

  it('treats the health JSON on the loopback capture as a 200 and hides tokens', () => {
    const token = 'ab'.repeat(32)
    const capture = `GET /auth?code=${token} HTTP/1.1\nHTTP/1.1 302\nSet-Cookie: ert_launch=${token}\nGET /api/v1/health HTTP/1.1\nHTTP/1.1 200 OK\n{"ok":true,"version":"0.1.0","pinConfigured":false}`
    expect(healthCaptureProvesReady(capture)).toBe(true)
    expect(healthCaptureProvesReady('GET /api/v1/health HTTP/1.1\nHTTP/1.1 401')).toBe(false)
    const hidden = redactSecrets(capture)
    expect(hidden).not.toContain(token)
    expect(hidden).toContain('/api/v1/health')
    expect(hidden).toContain('ert_launch=[redacted]')
  })

  it('reads tasklist output without treating the empty message as a process', () => {
    expect(tasklistShowsImage('INFO: No tasks are running which match the specified criteria.', 'ert-server.exe')).toBe(false)
    expect(tasklistShowsImage('"ert-server.exe","1234","Console","1","20 K"', 'ert-server.exe')).toBe(true)
  })

  it('recognises an encrypted race file and the packaged data path', () => {
    const plain = Buffer.from('SQLite format 3\0')
    expect(sqliteHeaderIsEncrypted(plain)).toBe(false)
    expect(sqliteHeaderIsEncrypted(Buffer.from('not a sqlite header!!'))).toBe(true)
    expect(packagedRaceFile('macos', { HOME: '/Users/runner' })).toBe('/Users/runner/Library/Application Support/fi.easyracetimer.app/ert.sqlite')
    expect(packagedRaceFile('windows', { APPDATA: 'C:\\Users\\runner\\AppData\\Roaming' })).toBe('C:\\Users\\runner\\AppData\\Roaming\\fi.easyracetimer.app\\ert.sqlite')
    expect(packagedRaceFile('linux', { HOME: '/home/runner' })).toBe('/home/runner/.local/share/fi.easyracetimer.app/ert.sqlite')
  })
})

describe('desktop smoke check edge cases', () => {
  it('names what is missing for each platform and rejects an unknown platform', () => {
    expect(() => chooseInstaller('macos', ['app.tar.gz'])).toThrow('macOS dmg is missing')
    expect(() => chooseInstaller('windows', ['app_x64_en-US.msi'])).toThrow('Windows NSIS installer is missing')
    expect(() => chooseInstaller('linux', ['app_amd64.deb'])).toThrow('Linux AppImage is missing')
    expect(() => chooseInstaller('freebsd', ['app.dmg'])).toThrow('No desktop smoke install for freebsd')
  })

  it('finds the packaged race file from USERPROFILE on Windows and XDG_DATA_HOME on Linux', () => {
    expect(packagedRaceFile('windows', { USERPROFILE: 'C:\\Users\\runner' })).toBe('C:\\Users\\runner\\AppData\\Roaming\\fi.easyracetimer.app\\ert.sqlite')
    expect(packagedRaceFile('linux', { HOME: '/home/runner', XDG_DATA_HOME: '/data' })).toBe('/data/fi.easyracetimer.app/ert.sqlite')
  })

  it('does not call a missing header, a non-buffer or a header shorter than the SQLite header encrypted', () => {
    expect(sqliteHeaderIsEncrypted(undefined)).toBe(false)
    expect(sqliteHeaderIsEncrypted('SQLite format 3')).toBe(false)
    expect(sqliteHeaderIsEncrypted(Buffer.alloc(15, 0x01))).toBe(false)
    expect(sqliteHeaderIsEncrypted(Buffer.alloc(16, 0x01))).toBe(true)
  })

  describe('assertEncryptedRaceFile', () => {
    const header = Buffer.from('SQLite format 3\0')
    const cases: { name: string; bytes: Buffer | undefined; message: string | undefined }[] = [
      { name: 'a missing file', bytes: undefined, message: 'race file was not created at' },
      { name: 'a plaintext SQLite header', bytes: Buffer.concat([header, Buffer.alloc(64, 0x07)]), message: 'is not encrypted' },
      { name: 'a file shorter than the header', bytes: Buffer.alloc(header.length - 1, 0x01), message: 'is not encrypted' },
      { name: 'an empty file', bytes: Buffer.alloc(0), message: 'is not encrypted' },
      { name: 'a file that does not start with the header', bytes: Buffer.alloc(32, 0x5a), message: undefined },
    ]

    it.each(cases)('handles $name', ({ bytes, message }) => {
      const file = path.join(tempDir(), 'ert.sqlite')
      if (bytes) fs.writeFileSync(file, bytes)
      expect(fs.existsSync(file)).toBe(bytes !== undefined)
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      if (message) {
        expect(() => assertEncryptedRaceFile(file)).toThrow(message)
        expect(log).not.toHaveBeenCalled()
      } else {
        assertEncryptedRaceFile(file)
        expect(log).toHaveBeenCalledWith('race file is encrypted')
      }
    })

    it('rejects a directory at the race file path', () => {
      const dir = tempDir()
      expect(fs.statSync(dir).isDirectory()).toBe(true)
      expect(() => assertEncryptedRaceFile(dir)).toThrow('race file was not created at')
    })
  })
})

describe('desktop smoke script', () => {
  it('loads the smoke script without running it', async () => {
    const scratch = tempDir()
    const cwdBefore = fs.readdirSync(process.cwd()).sort()
    vi.stubEnv('TMPDIR', scratch)
    vi.stubEnv('TEMP', scratch)
    expect(os.tmpdir()).toBe(scratch)
    expect(processes.spawn).not.toHaveBeenCalled()
    expect(processes.spawnSync).not.toHaveBeenCalled()
    const exit = vi.spyOn(process, 'exit').mockImplementation((): never => {
      throw new Error('process.exit was called')
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {})

    await import('./desktop-smoke.mjs')

    expect(processes.spawn).not.toHaveBeenCalled()
    expect(processes.spawnSync).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    expect(logs).not.toHaveBeenCalled()
    expect(fs.readdirSync(scratch)).toEqual([])
    expect(fs.readdirSync(process.cwd()).sort()).toEqual(cwdBefore)
  })
})
