// SPDX-License-Identifier: AGPL-3.0-only
import './sqlite-uri.js'
import Database from 'better-sqlite3-multiple-ciphers'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { isPlaintextSqlite } from './cipher.js'
import { corruptHeader, KEY, listTree, readEmail, silenceWarnings, tempDir, writeRaceFile } from './plaintext-fixture.js'
import { migratePlaintextFile, recoverPlaintextMigration } from './plaintext.js'

const ASIDE_SET = ['ert.sqlite', 'ert.sqlite.plaintext-old', 'ert.sqlite.plaintext-old-shm', 'ert.sqlite.plaintext-old-wal']

/** Plain file at `ert.sqlite` plus the directory it lives in. */
function plainRaceDir(extraSql?: string): { dir: string; file: string } {
  const dir = tempDir()
  const file = path.join(dir, 'ert.sqlite')
  writeRaceFile(file, { extraSql })
  expect(isPlaintextSqlite(file)).toBe(true)
  expect(listTree(dir)).toEqual(['ert.sqlite'])
  return { dir, file }
}

function mockPragma(source: string, result: unknown): void {
  const real = Database.prototype.pragma
  vi.spyOn(Database.prototype, 'pragma').mockImplementation(function (this: Database.Database, text: string, options?: Database.PragmaOptions) {
    return text.startsWith(source) ? result : real.call(this, text, options)
  })
}

describe('migratePlaintextFile before the encrypted copy is durable', () => {
  const generic = 'Plaintext race file ert.sqlite could not be encrypted. Archive or delete it, then start again.'
  const failures: { name: string; extraSql?: string; arrange?: (dir: string) => void; message: string }[] = [
    { name: 'a table name the copy refuses', extraSql: 'CREATE TABLE "bad name" (id TEXT);', message: 'Plaintext race file has an unsupported table name' },
    { name: 'a failed integrity_check', arrange: () => mockPragma('integrity_check', 'row 1 missing from index'), message: 'Plaintext race file ert.sqlite failed integrity check' },
    { name: 'a checkpoint that stays busy', arrange: () => mockPragma('wal_checkpoint', [{ busy: 1 }]), message: generic },
    {
      name: 'an unexpected I/O error',
      arrange: (dir) => {
        vi.spyOn(fs, 'rmSync').mockImplementationOnce(() => {
          throw new Error(`disk problem at ${dir}`)
        })
      },
      message: generic,
    },
  ]

  it.each(failures)('leaves the original byte-identical and removes the encrypting copy after $name', ({ extraSql, arrange, message }) => {
    const { dir, file } = plainRaceDir(extraSql)
    const before = fs.readFileSync(file)
    arrange?.(dir)
    let error: unknown
    try {
      migratePlaintextFile(file, KEY)
    } catch (caught) {
      error = caught
    }
    expect((error as Error).message).toBe(message)
    expect((error as Error).message).not.toContain(dir)
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    expect(listTree(dir)).toEqual(['ert.sqlite'])
  })
})

describe('recoverPlaintextMigration with a set-aside plaintext original', () => {
  /** An encrypted `ert.sqlite` next to a plaintext `ert.sqlite.plaintext-old` and its fake sidecars. */
  function encryptedWithAside(): { dir: string; file: string; aside: string } {
    const dir = tempDir()
    const file = path.join(dir, 'ert.sqlite')
    const aside = `${file}.plaintext-old`
    writeRaceFile(file, { key: KEY, email: 'encrypted@example.test' })
    writeRaceFile(aside, { email: 'aside@example.test' })
    fs.writeFileSync(`${aside}-wal`, 'stale wal')
    fs.writeFileSync(`${aside}-shm`, 'stale shm')
    expect(isPlaintextSqlite(file)).toBe(false)
    expect(isPlaintextSqlite(aside)).toBe(true)
    expect(listTree(dir)).toEqual(ASIDE_SET)
    return { dir, file, aside }
  }

  it('removes the original and its sidecars when the encrypted file passes its integrity check', () => {
    const { dir, file } = encryptedWithAside()
    const warn = silenceWarnings()
    recoverPlaintextMigration(file, KEY)
    expect(listTree(dir)).toEqual(['ert.sqlite'])
    expect(readEmail(file, KEY)).toBe('encrypted@example.test')
    expect(warn).toHaveBeenCalledWith('Removed leftover plaintext race file ert.sqlite.plaintext-old. The bytes were overwritten where the filesystem allows.')
  })

  it('puts the original back and drops the rejected file when the encrypted file is damaged', () => {
    const { dir, file } = encryptedWithAside()
    corruptHeader(file)
    expect(isPlaintextSqlite(file)).toBe(false)
    recoverPlaintextMigration(file, KEY)
    expect(listTree(dir)).toEqual(['ert.sqlite', 'ert.sqlite-shm', 'ert.sqlite-wal'])
    expect(isPlaintextSqlite(file)).toBe(true)
    expect(fs.readFileSync(`${file}-wal`, 'utf8')).toBe('stale wal')
  })

  it('leaves the damaged file where it was when the original cannot be put back', () => {
    const { dir, file, aside } = encryptedWithAside()
    corruptHeader(file)
    const damaged = fs.readFileSync(file)
    const rename = fs.renameSync.bind(fs)
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (spy.mock.calls.length === 2) throw new Error('rename refused')
      rename(from, to)
    })
    expect(() => recoverPlaintextMigration(file, KEY)).toThrow('rename refused')
    expect(spy).toHaveBeenCalledTimes(3)
    expect(fs.readFileSync(file).equals(damaged)).toBe(true)
    expect(isPlaintextSqlite(aside)).toBe(true)
    expect(listTree(dir)).toEqual(ASIDE_SET)
  })
})

describe('recoverPlaintextMigration when the race file is missing', () => {
  function asideOnly(): { dir: string; file: string; aside: string; main: Buffer } {
    const dir = tempDir()
    const file = path.join(dir, 'ert.sqlite')
    const aside = `${file}.plaintext-old`
    writeRaceFile(aside)
    fs.writeFileSync(`${aside}-wal`, 'aside wal')
    fs.writeFileSync(`${aside}-shm`, 'aside shm')
    expect(listTree(dir)).toEqual(ASIDE_SET.slice(1))
    return { dir, file, aside, main: fs.readFileSync(aside) }
  }

  it('restores the original with its -wal and -shm files', () => {
    const { dir, file, main } = asideOnly()
    recoverPlaintextMigration(file, KEY)
    expect(listTree(dir)).toEqual(['ert.sqlite', 'ert.sqlite-shm', 'ert.sqlite-wal'])
    expect(fs.readFileSync(file).equals(main)).toBe(true)
    expect(fs.readFileSync(`${file}-wal`, 'utf8')).toBe('aside wal')
    expect(fs.readFileSync(`${file}-shm`, 'utf8')).toBe('aside shm')
  })

  it('does not overwrite a sidecar that already exists next to the race file', () => {
    const { dir, file } = asideOnly()
    fs.writeFileSync(`${file}-wal`, 'newer wal')
    recoverPlaintextMigration(file, KEY)
    expect(listTree(dir)).toEqual(['ert.sqlite', 'ert.sqlite-shm', 'ert.sqlite-wal', 'ert.sqlite.plaintext-old-wal'])
    expect(fs.readFileSync(`${file}-wal`, 'utf8')).toBe('newer wal')
    expect(fs.readFileSync(`${file}.plaintext-old-wal`, 'utf8')).toBe('aside wal')
  })
})
