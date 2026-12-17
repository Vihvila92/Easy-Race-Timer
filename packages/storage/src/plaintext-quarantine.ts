// SPDX-License-Identifier: AGPL-3.0-only
import './sqlite-uri.js'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3-multiple-ciphers'
import { fsyncDirectory, secureRemove } from './atomic.js'
import { isPlaintextSqlite } from './cipher.js'
import { closeQuietly, lstatOrUndefined, moveWithSidecars } from './plaintext-io.js'

const QUARANTINE_DIR_NAME = 'plaintext-quarantine'
/** Quarantined plaintext is removed at startup once it is this old. */
export const QUARANTINE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** Retention starts when the file enters quarantine, recorded as its mtime. */
function stampMovedAt(file: string): void {
  const stat = lstatOrUndefined(file)
  if (!stat || stat.isSymbolicLink()) return
  const now = new Date()
  try {
    fs.utimesSync(file, now, now)
  } catch {
    // The filesystem timestamp is the fallback.
  }
}

function isRealDirectory(file: string): boolean {
  const stat = lstatOrUndefined(file)
  return Boolean(stat?.isDirectory() && !stat.isSymbolicLink())
}

function isRealFile(file: string): boolean {
  const stat = lstatOrUndefined(file)
  return Boolean(stat?.isFile() && !stat.isSymbolicLink())
}

/** True when the basename is one this app creates. The directory is one level only. */
function isRecognizedRaceFileName(name: string, inBackups: boolean): boolean {
  const database = name.endsWith('.bak') ? name.slice(0, -'.bak'.length) : name
  if (inBackups) {
    if (/^ert-.+\.sqlite$/.test(database)) return true
  } else if (/^ert.*\.sqlite$/.test(database)) return true
  if (/\.premigrate(?:-.+)?\.sqlite$/.test(database)) return true
  if (/\.sqlite\.v\d+\.bak$/.test(name)) return true
  return false
}

/**
 * Read-only URI for the original file. `immutable=1` does not create `-wal` or `-shm`.
 * The SQLCipher binding opens this with no key. A plaintext file is readable that way.
 */
function immutableReadUri(file: string): string {
  const absolute = path.resolve(file)
  const slash = process.platform === 'win32' ? absolute.replaceAll('\\', '/') : absolute
  const encoded = slash.split('/').map((part) => encodeURIComponent(part)).join('/')
  return `file:${encoded}?mode=ro&immutable=1`
}

function hasSchemaMeta(file: string): boolean {
  let raw: Database.Database | undefined
  try {
    raw = new Database(immutableReadUri(file), { readonly: true, fileMustExist: true })
    const row = raw.prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta' LIMIT 1`).get()
    return Boolean(row)
  } catch {
    return false
  } finally {
    closeQuietly(raw)
  }
}

function quarantineDirectory(dataDir: string): string {
  const quarantine = path.join(dataDir, QUARANTINE_DIR_NAME)
  fs.mkdirSync(quarantine, { recursive: true })
  try {
    fs.chmodSync(quarantine, 0o700)
  } catch {
    // Permissions are best-effort on filesystems that ignore them.
  }
  return quarantine
}

/** A recognized plaintext race file that `keepResolved` does not name. Other files are never opened. */
function isQuarantinable(full: string, name: string, inBackups: boolean, keepResolved: string | undefined): boolean {
  if (name === QUARANTINE_DIR_NAME || name === 'backups') return false
  if (!isRecognizedRaceFileName(name, inBackups)) return false
  if (keepResolved && path.resolve(full) === keepResolved) return false
  return isRealFile(full) && isPlaintextSqlite(full) && hasSchemaMeta(full)
}

function moveToQuarantine(directory: string, full: string, name: string): void {
  const quarantine = quarantineDirectory(directory)
  let dest = path.join(quarantine, name)
  if (lstatOrUndefined(dest)) dest = path.join(quarantine, `${name}.${Date.now()}`)
  moveWithSidecars(full, dest)
  stampMovedAt(dest)
  for (const suffix of ['-wal', '-shm']) stampMovedAt(`${dest}${suffix}`)
  console.warn(`Quarantined plaintext race file ${name}. It is in plaintext-quarantine and was not deleted.`)
}

/**
 * Move recognized plaintext race files into `plaintext-quarantine/`.
 * Unrecognized files, including another program's database, are not opened and not moved.
 * Returns the basenames that were moved. Nothing here is deleted.
 */
export function quarantinePlaintextCopies(directory: string, keep: string | undefined): string[] {
  const moved: string[] = []
  const backups = path.join(directory, 'backups')
  const keepResolved = keep ? path.resolve(keep) : undefined
  for (const root of [directory, backups].filter(isRealDirectory)) {
    const inBackups = path.resolve(root) === path.resolve(backups)
    for (const name of fs.readdirSync(root)) {
      const full = path.join(root, name)
      if (!isQuarantinable(full, name, inBackups, keepResolved)) continue
      moveToQuarantine(directory, full, name)
      moved.push(name)
    }
  }
  return moved
}

function quarantinePath(dataDir: string): string {
  return path.join(dataDir, QUARANTINE_DIR_NAME)
}

function dataDirOf(databasePath: string): string | undefined {
  if (!databasePath || databasePath === ':memory:') return undefined
  return path.dirname(path.resolve(databasePath))
}

type QuarantineEntry = { name: string; full: string; stat: fs.Stats }

/** Files and symlinks directly in `dir`. Nothing when `dir` is missing, a symlink or not a directory. */
function quarantineEntries(dir: string): QuarantineEntry[] {
  if (!isRealDirectory(dir)) return []
  const entries: QuarantineEntry[] = []
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    const stat = lstatOrUndefined(full)
    if (stat && !stat.isDirectory()) entries.push({ name, full, stat })
  }
  return entries
}

/** True when plaintext-quarantine/ contains a file or a symlink. Empty after a restart still counts. */
export function plaintextQuarantinePending(databasePath: string): boolean {
  const dataDir = dataDirOf(databasePath)
  if (!dataDir) return false
  return quarantineEntries(quarantinePath(dataDir)).length > 0
}

function removeQuarantineEntry(full: string): void {
  const stat = lstatOrUndefined(full)
  if (!stat || stat.isDirectory()) return
  if (stat.isSymbolicLink()) {
    fs.unlinkSync(full)
    return
  }
  secureRemove(full)
}

/**
 * Overwrite quarantined files where the filesystem allows, unlink them, and fsync the directory.
 * Symlinks are unlinked and not followed. Returns basenames only.
 */
export function deleteQuarantinedPlaintext(databasePath: string): string[] {
  const dataDir = dataDirOf(databasePath)
  if (!dataDir) return []
  const dir = quarantinePath(dataDir)
  const removed: string[] = []
  for (const { name, full } of quarantineEntries(dir)) {
    removeQuarantineEntry(full)
    removed.push(name)
    console.warn(`Removed quarantined plaintext race file ${name}. The bytes were overwritten where the filesystem allows.`)
  }
  if (removed.length) fsyncDirectory(dir)
  return removed
}

/** Drop quarantined files whose mtime is older than the retention window. Checked at startup. */
export function purgeExpiredQuarantine(dataDir: string, nowMs = Date.now(), retentionMs = QUARANTINE_RETENTION_MS): string[] {
  const dir = quarantinePath(dataDir)
  const removed: string[] = []
  for (const { name, full, stat } of quarantineEntries(dir)) {
    if (nowMs - stat.mtimeMs < retentionMs) continue
    removeQuarantineEntry(full)
    removed.push(name)
    console.warn(`Removed quarantined plaintext race file ${name}. It was older than the retention period. The bytes were overwritten where the filesystem allows.`)
  }
  if (removed.length) fsyncDirectory(dir)
  return removed
}
