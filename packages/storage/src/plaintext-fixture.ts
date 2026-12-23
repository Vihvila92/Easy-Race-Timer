// SPDX-License-Identifier: AGPL-3.0-only
import './sqlite-uri.js'
import Database from 'better-sqlite3-multiple-ciphers'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, vi } from 'vitest'
import { openEncrypted, unlock } from './cipher.js'

/** Shared fixtures for the plaintext migration, recovery and quarantine tests. */
export const KEY = Buffer.alloc(32, 0x42)
const dirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

export function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ert-plaintext-'))
  dirs.push(dir)
  return dir
}

/** Hides the log lines of the code under test and lets the test read them. */
export function silenceWarnings() {
  return vi.spyOn(console, 'warn').mockImplementation(() => {})
}

/** A race file with a schema_meta table and one person row. Encrypted when `key` is given, plaintext otherwise. */
export function writeRaceFile(file: string, options: { key?: Buffer; email?: string; extraSql?: string } = {}): void {
  const raw = options.key ? openEncrypted(file, options.key) : new Database(file)
  raw.exec(`CREATE TABLE schema_meta (id INTEGER PRIMARY KEY CHECK (id = 1), installation_id TEXT NOT NULL);
    CREATE TABLE person (id TEXT PRIMARY KEY, email TEXT);${options.extraSql ?? ''}`)
  raw.prepare('INSERT INTO schema_meta (id, installation_id) VALUES (1, ?)').run('install')
  raw.prepare('INSERT INTO person (id, email) VALUES (?, ?)').run('kept', options.email ?? 'kept@example.test')
  raw.pragma('wal_checkpoint(TRUNCATE)')
  raw.close()
}

export function readEmail(file: string, key?: Buffer): string | undefined {
  const raw = new Database(file, { readonly: true, fileMustExist: true })
  try {
    if (key) unlock(raw, key)
    return (raw.prepare('SELECT email FROM person WHERE id = ?').get('kept') as { email: string } | undefined)?.email
  } finally {
    raw.close()
  }
}

/** Overwrite the first bytes so the file no longer opens with the key. */
export function corruptHeader(file: string): void {
  const fd = fs.openSync(file, 'r+')
  try {
    fs.writeSync(fd, Buffer.alloc(32, 0x5a), 0)
  } finally {
    fs.closeSync(fd)
  }
}

/** Sorted paths below `dir`, relative to it. Directories end with a slash. */
export function listTree(dir: string, prefix = ''): string[] {
  const found: string[] = []
  for (const entry of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
    const relative = path.posix.join(prefix, entry.name)
    if (entry.isDirectory()) found.push(`${relative}/`, ...listTree(dir, relative))
    else found.push(relative)
  }
  return found.sort()
}
