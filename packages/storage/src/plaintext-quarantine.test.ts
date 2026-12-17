// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { secureRemove } from './atomic.js'
import { SQLITE_PLAINTEXT_HEADER, isPlaintextSqlite } from './cipher.js'
import { listTree, readEmail, silenceWarnings, tempDir, writeRaceFile } from './plaintext-fixture.js'
import { deleteQuarantinedPlaintext, plaintextQuarantinePending, purgeExpiredQuarantine, quarantinePlaintextCopies } from './plaintext-quarantine.js'

const DAY_MS = 24 * 60 * 60 * 1000
// Creating a symlink needs a privilege on Windows, so the symlink tests run on Linux and macOS only.
const symlinkIt = it.skipIf(process.platform === 'win32')

/** What a removal that followed the link would do. Only used to prove the assertions below can fail. */
function removeFollowingLink(link: string): void {
  secureRemove(fs.realpathSync(link))
}

describe('quarantined symlinks', () => {
  const removals: { name: string; run: (dataDir: string) => string[] }[] = [
    { name: 'deleteQuarantinedPlaintext', run: (dataDir) => deleteQuarantinedPlaintext(path.join(dataDir, 'ert.sqlite')) },
    { name: 'purgeExpiredQuarantine', run: (dataDir) => purgeExpiredQuarantine(dataDir, Date.now() + 31 * DAY_MS) },
  ]

  symlinkIt.each(removals)('$name unlinks a link to a file outside the data directory and leaves that file alone', ({ run }) => {
    const dataDir = tempDir()
    const outside = tempDir()
    const quarantine = path.join(dataDir, 'plaintext-quarantine')
    fs.mkdirSync(quarantine)
    const target = path.join(outside, 'keep.bin')
    const content = Buffer.from('bytes that must survive')
    fs.writeFileSync(target, content)
    fs.symlinkSync(target, path.join(quarantine, 'link.sqlite'))
    fs.writeFileSync(path.join(quarantine, 'plain.sqlite'), 'quarantined bytes')
    expect(fs.lstatSync(path.join(quarantine, 'link.sqlite')).isSymbolicLink()).toBe(true)
    expect(fs.realpathSync(path.join(quarantine, 'link.sqlite'))).toBe(fs.realpathSync(target))
    expect(listTree(quarantine)).toEqual(['link.sqlite', 'plain.sqlite'])

    // Control: a removal that follows the link does destroy the target, so the checks below can fail.
    const controlTarget = path.join(outside, 'control.bin')
    fs.writeFileSync(controlTarget, 'control')
    fs.symlinkSync(controlTarget, path.join(outside, 'control-link'))
    removeFollowingLink(path.join(outside, 'control-link'))
    expect(fs.existsSync(controlTarget)).toBe(false)

    silenceWarnings()
    expect(run(dataDir).sort()).toEqual(['link.sqlite', 'plain.sqlite'])
    expect(listTree(quarantine)).toEqual([])
    expect(() => fs.lstatSync(path.join(quarantine, 'link.sqlite'))).toThrow(/ENOENT/)
    expect(fs.readFileSync(target).equals(content)).toBe(true)
  })

  symlinkIt('does not enter a quarantine directory that is itself a symlink', () => {
    const dataDir = tempDir()
    const elsewhere = tempDir()
    fs.writeFileSync(path.join(elsewhere, 'ert-old.sqlite'), 'bytes elsewhere')
    fs.symlinkSync(elsewhere, path.join(dataDir, 'plaintext-quarantine'))
    expect(fs.lstatSync(path.join(dataDir, 'plaintext-quarantine')).isSymbolicLink()).toBe(true)
    expect(listTree(elsewhere)).toEqual(['ert-old.sqlite'])
    expect(plaintextQuarantinePending(path.join(dataDir, 'ert.sqlite'))).toBe(false)
    expect(deleteQuarantinedPlaintext(path.join(dataDir, 'ert.sqlite'))).toEqual([])
    expect(purgeExpiredQuarantine(dataDir, Date.now() + 31 * DAY_MS)).toEqual([])
    expect(listTree(elsewhere)).toEqual(['ert-old.sqlite'])
    expect(fs.readFileSync(path.join(elsewhere, 'ert-old.sqlite'), 'utf8')).toBe('bytes elsewhere')
  })
})

describe('quarantinePlaintextCopies', () => {
  it('keeps both copies when two files with the same name are quarantined one after the other', () => {
    const dir = tempDir()
    const file = path.join(dir, 'ert-copy.sqlite')
    const quarantine = path.join(dir, 'plaintext-quarantine')
    silenceWarnings()
    writeRaceFile(file, { email: 'first@example.test' })
    expect(isPlaintextSqlite(file)).toBe(true)
    expect(quarantinePlaintextCopies(dir, undefined)).toEqual(['ert-copy.sqlite'])
    writeRaceFile(file, { email: 'second@example.test' })
    expect(listTree(dir)).toEqual(['ert-copy.sqlite', 'plaintext-quarantine/', 'plaintext-quarantine/ert-copy.sqlite'])
    expect(quarantinePlaintextCopies(dir, undefined)).toEqual(['ert-copy.sqlite'])

    const names = fs.readdirSync(quarantine).sort()
    expect(names).toHaveLength(2)
    expect(names[0]).toBe('ert-copy.sqlite')
    expect(names[1]).toMatch(/^ert-copy\.sqlite\.\d+$/)
    expect(readEmail(path.join(quarantine, names[0]!))).toBe('first@example.test')
    expect(readEmail(path.join(quarantine, names[1]!))).toBe('second@example.test')
    expect(fs.existsSync(file)).toBe(false)
  })
})

describe('quarantine edge cases', () => {
  const cases: {
    name: string
    before: string[]
    arrange: (dir: string) => void
    act: (dir: string) => unknown
    expected: unknown
    after: string[]
  }[] = [
    {
      name: 'a file with the SQLite header but no schema_meta is not moved',
      before: ['ert-broken.sqlite'],
      arrange: (dir) => {
        fs.writeFileSync(path.join(dir, 'ert-broken.sqlite'), SQLITE_PLAINTEXT_HEADER)
        expect(isPlaintextSqlite(path.join(dir, 'ert-broken.sqlite'))).toBe(true)
      },
      act: (dir) => quarantinePlaintextCopies(dir, undefined),
      expected: [],
      after: ['ert-broken.sqlite'],
    },
    {
      name: 'a missing or in-memory database path touches nothing',
      before: ['plaintext-quarantine/', 'plaintext-quarantine/ert-old.sqlite'],
      arrange: (dir) => {
        fs.mkdirSync(path.join(dir, 'plaintext-quarantine'))
        fs.writeFileSync(path.join(dir, 'plaintext-quarantine', 'ert-old.sqlite'), 'old')
      },
      act: () => [deleteQuarantinedPlaintext(':memory:'), deleteQuarantinedPlaintext(''), plaintextQuarantinePending(':memory:'), plaintextQuarantinePending('')],
      expected: [[], [], false, false],
      after: ['plaintext-quarantine/', 'plaintext-quarantine/ert-old.sqlite'],
    },
    {
      name: 'a subdirectory in the quarantine is neither counted nor removed',
      before: ['plaintext-quarantine/', 'plaintext-quarantine/sub/', 'plaintext-quarantine/sub/inner.bin'],
      arrange: (dir) => {
        fs.mkdirSync(path.join(dir, 'plaintext-quarantine', 'sub'), { recursive: true })
        fs.writeFileSync(path.join(dir, 'plaintext-quarantine', 'sub', 'inner.bin'), 'inner')
      },
      act: (dir) => [plaintextQuarantinePending(path.join(dir, 'ert.sqlite')), deleteQuarantinedPlaintext(path.join(dir, 'ert.sqlite')), purgeExpiredQuarantine(dir, Date.now() + 31 * DAY_MS)],
      expected: [false, [], []],
      after: ['plaintext-quarantine/', 'plaintext-quarantine/sub/', 'plaintext-quarantine/sub/inner.bin'],
    },
    {
      name: 'an empty quarantine has nothing to delete',
      before: ['plaintext-quarantine/'],
      arrange: (dir) => fs.mkdirSync(path.join(dir, 'plaintext-quarantine')),
      act: (dir) => [plaintextQuarantinePending(path.join(dir, 'ert.sqlite')), deleteQuarantinedPlaintext(path.join(dir, 'ert.sqlite'))],
      expected: [false, []],
      after: ['plaintext-quarantine/'],
    },
  ]

  it.each(cases)('$name', ({ before, arrange, act, expected, after }) => {
    const dir = tempDir()
    arrange(dir)
    expect(listTree(dir)).toEqual(before)
    expect(act(dir)).toEqual(expected)
    expect(listTree(dir)).toEqual(after)
  })
})
