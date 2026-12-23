// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3-multiple-ciphers'
import { fsyncDirectory, fsyncFile } from './atomic.js'
import { isPlaintextSqlite, openEncrypted, restrictPermissions, unlock } from './cipher.js'
import { RaceFileError } from './errors.js'
import { closeQuietly, moveFile, moveWithSidecars, secureRemoveWithSidecars } from './plaintext-io.js'

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Crash points covered by tests. Production never sets the hooks. */
export type PlaintextStep = 'encrypting' | 'aside' | 'renamed'

/**
 * Test seam. `failAfter` throws once that step is durable.
 * `pauseAfter` writes `READY` and waits so a parent can SIGKILL.
 */
export const plaintextHooks: {
  failAfter?: PlaintextStep
  pauseAfter?: PlaintextStep
} = {}

function quoteIdent(name: string): string {
  if (!IDENT.test(name)) throw new Error('Plaintext race file has an unsupported table name')
  return `"${name}"`
}

function encryptingCandidates(filePath: string): string[] {
  const base = path.basename(filePath)
  return [`${filePath}.encrypting`, path.join(path.dirname(filePath), `.${base}.encrypting`)]
}

function asidePath(filePath: string): string {
  return `${filePath}.plaintext-old`
}

/** Drop an encrypting leftover this process created. Never used on an unrecognized file. */
function discardEncrypting(filePath: string): void {
  for (const candidate of encryptingCandidates(filePath)) secureRemoveWithSidecars(candidate)
}

function afterDurableStep(step: PlaintextStep, directory: string, base: string): void {
  if (plaintextHooks.pauseAfter === step) {
    fs.writeFileSync(path.join(directory, 'READY'), '1')
    const gate = new Int32Array(new SharedArrayBuffer(4))
    Atomics.wait(gate, 0, 0, 30_000)
  }
  if (plaintextHooks.failAfter === step) {
    throw new Error(`Plaintext race file ${base} paused after ${step}`)
  }
}

type MasterObject = { name: string; sql: string | null }

function copySchemaObjects(plain: Database.Database, encrypted: Database.Database): void {
  const tables = plain.prepare(
    `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid`,
  ).all() as { name: string; sql: string | null }[]
  const copy = encrypted.transaction(() => {
    for (const table of tables) {
      if (!table.sql || !IDENT.test(table.name)) throw new Error('Plaintext race file has an unsupported table name')
      encrypted.exec(table.sql)
      const columns = plain.prepare(`PRAGMA table_info(${quoteIdent(table.name)})`).all() as { name: string }[]
      const names = columns.map((column) => column.name).filter((name) => IDENT.test(name))
      if (!names.length) continue
      const rows = plain.prepare(`SELECT ${names.map(quoteIdent).join(', ')} FROM ${quoteIdent(table.name)}`).all() as Record<string, unknown>[]
      const insert = encrypted.prepare(
        `INSERT INTO ${quoteIdent(table.name)} (${names.map(quoteIdent).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
      )
      for (const row of rows) insert.run(...names.map((name) => row[name] ?? null))
    }
  })
  copy()
  const objects = plain.prepare(
    `SELECT name, sql FROM sqlite_master
     WHERE type IN ('index', 'trigger', 'view') AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
     ORDER BY rowid`,
  ).all() as MasterObject[]
  for (const object of objects) {
    if (!object.sql || !IDENT.test(object.name)) throw new Error('Plaintext race file has an unsupported table name')
    encrypted.exec(object.sql)
  }
}

/** Write the encrypted copy next to the original, check it and make it durable. Nothing is moved yet. */
function writeEncryptedCopy(plain: Database.Database, encrypting: string, dataKey: Buffer, base: string): void {
  const encrypted = openEncrypted(encrypting, dataKey)
  try {
    copySchemaObjects(plain, encrypted)
    encrypted.exec('VACUUM')
    const checkpoint = encrypted.pragma('wal_checkpoint(TRUNCATE)') as { busy: number }[]
    if (checkpoint[0]?.busy) throw new Error(`Plaintext race file ${base} could not be encrypted. Archive or delete it, then start again.`)
    const check = encrypted.pragma('integrity_check', { simple: true })
    if (check !== 'ok') throw new Error(`Plaintext race file ${base} failed integrity check`)
    encrypted.close()
  } finally {
    closeQuietly(encrypted)
  }
  for (const suffix of ['-wal', '-shm']) fs.rmSync(`${encrypting}${suffix}`, { force: true })
  fsyncFile(encrypting)
  fsyncDirectory(path.dirname(encrypting))
}

/**
 * Encrypt a plaintext race file without a window where neither copy exists.
 * Order: `<file>.encrypting` (fsync, integrity check), rename the original to
 * `<file>.plaintext-old`, rename the encrypted copy into place, fsync the directory,
 * and only then overwrite the set-aside original where the filesystem allows.
 */
export function migratePlaintextFile(filePath: string, dataKey: Buffer): void {
  const base = path.basename(filePath)
  const directory = path.dirname(filePath)
  const encrypting = `${filePath}.encrypting`
  const aside = asidePath(filePath)
  const plain = new Database(filePath, { readonly: true, fileMustExist: true })
  let encryptingDurable = false
  try {
    writeEncryptedCopy(plain, encrypting, dataKey, base)
    encryptingDurable = true
    plain.close()
    afterDurableStep('encrypting', directory, base)

    moveWithSidecars(filePath, aside)
    afterDurableStep('aside', directory, base)

    moveFile(encrypting, filePath)
    fsyncDirectory(directory)
    restrictPermissions(filePath)
    afterDurableStep('renamed', directory, base)

    secureRemoveWithSidecars(aside)
    console.warn(`Encrypted plaintext race file ${base}. The previous plaintext bytes were overwritten where the filesystem allows.`)
  } catch (error) {
    closeQuietly(plain)
    if (!encryptingDurable) discardEncrypting(filePath)
    if (error instanceof Error && error.message.startsWith('Plaintext race file')) throw error
    throw new Error(`Plaintext race file ${base} could not be encrypted. Archive or delete it, then start again.`, { cause: error })
  }
}

function encryptedIntegrityOk(file: string, dataKey: Buffer): boolean {
  if (!fs.existsSync(file) || isPlaintextSqlite(file)) return false
  const hadWal = fs.existsSync(`${file}-wal`) || fs.existsSync(`${file}-shm`)
  let raw: Database.Database | undefined
  try {
    raw = new Database(file, { readonly: true, fileMustExist: true })
    unlock(raw, dataKey)
    return raw.pragma('integrity_check', { simple: true }) === 'ok'
  } catch {
    return false
  } finally {
    closeQuietly(raw)
    if (!hadWal) {
      fs.rmSync(`${file}-wal`, { force: true })
      fs.rmSync(`${file}-shm`, { force: true })
    }
  }
}

function restoreAside(filePath: string): void {
  const aside = asidePath(filePath)
  if (!fs.existsSync(filePath) && fs.existsSync(aside)) moveFile(aside, filePath)
  for (const suffix of ['-wal', '-shm']) {
    const from = `${aside}${suffix}`
    const to = `${filePath}${suffix}`
    if (fs.existsSync(from) && !fs.existsSync(to)) moveFile(from, to)
  }
  fsyncDirectory(path.dirname(filePath))
}

function replaceTargetWithAside(filePath: string): void {
  const rejected = `${filePath}.rejected`
  moveWithSidecars(filePath, rejected)
  try {
    restoreAside(filePath)
  } catch (error) {
    if (!fs.existsSync(filePath) && fs.existsSync(rejected)) moveWithSidecars(rejected, filePath)
    throw error
  }
  secureRemoveWithSidecars(rejected)
}

function hasEncryptingLeftover(filePath: string): boolean {
  return encryptingCandidates(filePath).some((candidate) => fs.existsSync(candidate))
}

/** What the recovery found on disk. Gathered once, before any branch runs. */
type RecoveryFacts = { asideExists: boolean; validEncrypting: string | undefined; anyEncrypting: boolean }

/** No target file: put the set-aside original back, or finish the encrypted copy, or stop. */
function recoverMissingTarget(filePath: string, facts: RecoveryFacts): void {
  if (facts.asideExists) {
    restoreAside(filePath)
    discardEncrypting(filePath)
    return
  }
  if (facts.validEncrypting) {
    moveWithSidecars(facts.validEncrypting, filePath)
    fsyncDirectory(path.dirname(filePath))
    restrictPermissions(filePath)
    discardEncrypting(filePath)
    return
  }
  if (facts.anyEncrypting) throw new RaceFileError(path.basename(filePath), 'open')
}

/** A target file exists: drop leftovers of the step that stopped, or fall back to the set-aside original. */
function recoverExistingTarget(filePath: string, dataKey: Buffer, facts: RecoveryFacts): void {
  if (isPlaintextSqlite(filePath)) {
    if (facts.anyEncrypting) discardEncrypting(filePath)
    return
  }
  if (!facts.asideExists) return
  const aside = asidePath(filePath)
  if (encryptedIntegrityOk(filePath, dataKey)) {
    secureRemoveWithSidecars(aside)
    console.warn(`Removed leftover plaintext race file ${path.basename(aside)}. The bytes were overwritten where the filesystem allows.`)
    return
  }
  replaceTargetWithAside(filePath)
  discardEncrypting(filePath)
}

/**
 * Finish or undo a plaintext migration that stopped between steps.
 * A set-aside plaintext original wins when the encrypted target is missing or fails its integrity check.
 */
export function recoverPlaintextMigration(filePath: string, dataKey: Buffer): void {
  const targetExists = fs.existsSync(filePath)
  const facts: RecoveryFacts = {
    asideExists: fs.existsSync(asidePath(filePath)),
    validEncrypting: encryptingCandidates(filePath).find((candidate) => encryptedIntegrityOk(candidate, dataKey)),
    anyEncrypting: hasEncryptingLeftover(filePath),
  }
  if (targetExists) recoverExistingTarget(filePath, dataKey, facts)
  else recoverMissingTarget(filePath, facts)
}
