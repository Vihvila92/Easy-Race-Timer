// SPDX-License-Identifier: AGPL-3.0-only
/* global Buffer, console */
/**
 * Checks and path rules shared by the desktop smoke script and its unit tests.
 * Most are pure. `assertEncryptedRaceFile` reads the first bytes of a file and logs.
 */
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import path from 'node:path'

export function chooseInstaller(platform, names) {
  if (platform === 'macos') {
    const dmg = names.find((name) => name.endsWith('.dmg'))
    if (!dmg) throw new Error('macOS dmg is missing')
    return dmg
  }
  if (platform === 'windows') {
    const setup = names.find((name) => name.toLowerCase().endsWith('-setup.exe'))
    if (!setup) throw new Error('Windows NSIS installer is missing')
    return setup
  }
  if (platform === 'linux') {
    const image = names.find((name) => name.toLowerCase().endsWith('.appimage'))
    if (!image) throw new Error('Linux AppImage is missing')
    return image
  }
  throw new Error(`No desktop smoke install for ${platform}`)
}

const PLAINTEXT_HEADER = Buffer.from('SQLite format 3\0')
const APP_ID = 'fi.easyracetimer.app'

/** A SQLCipher file does not start with the plaintext SQLite header. */
export function sqliteHeaderIsEncrypted(header) {
  return Buffer.isBuffer(header) && header.length >= PLAINTEXT_HEADER.length && !header.subarray(0, PLAINTEXT_HEADER.length).equals(PLAINTEXT_HEADER)
}

/** Race file the packaged shell opens. Tauri uses `data_dir` plus the bundle identifier. */
export function packagedRaceFile(platform, env) {
  const paths = platform === 'windows' ? path.win32 : path.posix
  if (platform === 'macos') return paths.join(env.HOME, 'Library', 'Application Support', APP_ID, 'ert.sqlite')
  if (platform === 'windows') {
    const base = env.APPDATA || paths.join(env.USERPROFILE || '', 'AppData', 'Roaming')
    return paths.join(base, APP_ID, 'ert.sqlite')
  }
  const base = env.XDG_DATA_HOME || paths.join(env.HOME, '.local', 'share')
  return paths.join(base, APP_ID, 'ert.sqlite')
}

function readFileHeader(file) {
  const fd = openSync(file, 'r')
  try {
    const header = Buffer.alloc(PLAINTEXT_HEADER.length)
    const read = readSync(fd, header, 0, header.length, 0)
    return header.subarray(0, read)
  } finally {
    closeSync(fd)
  }
}

/** True when a loopback capture saw the health request and its JSON body. */
export function healthCaptureProvesReady(capture) {
  return capture.includes('/api/v1/health') && capture.includes('"version":"0.1.0"')
}

export function redactSecrets(text) {
  return text
    .replace(/[0-9a-f]{64}/gi, '[redacted]')
    .replace(/(\?code=)[^&\s"']+/gi, '$1[redacted]')
    .replace(/(ert_launch=)[^;\s"']+/gi, '$1[redacted]')
}

export function tasklistShowsImage(output, image) {
  if (output.includes('No tasks')) return false
  return output.toLowerCase().includes(image.toLowerCase())
}

/**
 * NSIS silent flags. `/D=` is last and stays unquoted.
 * Spawn the setup exe directly. `cmd.exe /c` with a quoted path that contains
 * spaces produced `'"...\Easy Race Timer_...-setup.exe"' is not recognized`.
 */
export function windowsInstallerArgs(dest) {
  return ['/S', `/D=${dest}`]
}

export function assertEncryptedRaceFile(file) {
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`race file was not created at ${file}`)
  if (!sqliteHeaderIsEncrypted(readFileHeader(file))) throw new Error(`race file ${file} is not encrypted`)
  console.log('race file is encrypted')
}
