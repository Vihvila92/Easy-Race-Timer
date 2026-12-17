// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { closeQuietly, lstatOrUndefined, moveFile, moveWithSidecars, secureRemoveWithSidecars } from './plaintext-io.js'
import { listTree, tempDir } from './plaintext-fixture.js'

function writeSet(base: string, content: string): void {
  for (const suffix of ['', '-wal', '-shm']) fs.writeFileSync(`${base}${suffix}`, `${content}${suffix}`)
}

function failRenameOnce(code: string): void {
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
    throw Object.assign(new Error(`rename refused: ${code}`), { code })
  })
}

describe('plaintext file helpers', () => {
  it('moves a file with its -wal and -shm files and leaves a directory with that name alone', () => {
    const dir = tempDir()
    writeSet(path.join(dir, 'a'), 'a')
    expect(listTree(dir)).toEqual(['a', 'a-shm', 'a-wal'])
    moveWithSidecars(path.join(dir, 'a'), path.join(dir, 'b'))
    expect(listTree(dir)).toEqual(['b', 'b-shm', 'b-wal'])
    expect(fs.readFileSync(path.join(dir, 'b-wal'), 'utf8')).toBe('a-wal')

    fs.writeFileSync(path.join(dir, 'c'), 'c')
    fs.mkdirSync(path.join(dir, 'c-wal'))
    expect(lstatOrUndefined(path.join(dir, 'c-wal'))?.isDirectory()).toBe(true)
    moveWithSidecars(path.join(dir, 'c'), path.join(dir, 'd'))
    expect(listTree(dir)).toEqual(['b', 'b-shm', 'b-wal', 'c-wal/', 'd'])
  })

  it('copies and removes the source when the rename crosses a device', () => {
    const dir = tempDir()
    const from = path.join(dir, 'from')
    const to = path.join(dir, 'to')
    fs.writeFileSync(from, 'race bytes')
    expect(listTree(dir)).toEqual(['from'])
    failRenameOnce('EXDEV')
    moveFile(from, to)
    expect(fs.renameSync).toHaveBeenCalledTimes(1)
    expect(listTree(dir)).toEqual(['to'])
    expect(fs.readFileSync(to, 'utf8')).toBe('race bytes')
  })

  it('rethrows any other rename error without copying', () => {
    const dir = tempDir()
    const from = path.join(dir, 'from')
    fs.writeFileSync(from, 'race bytes')
    failRenameOnce('EACCES')
    expect(() => moveFile(from, path.join(dir, 'to'))).toThrow('rename refused: EACCES')
    expect(fs.renameSync).toHaveBeenCalledTimes(1)
    expect(listTree(dir)).toEqual(['from'])
  })

  it('removes a file and its sidecars, and reports a missing path as undefined', () => {
    const dir = tempDir()
    writeSet(path.join(dir, 'gone'), 'x')
    writeSet(path.join(dir, 'kept'), 'y')
    expect(listTree(dir)).toHaveLength(6)
    secureRemoveWithSidecars(path.join(dir, 'gone'))
    expect(listTree(dir)).toEqual(['kept', 'kept-shm', 'kept-wal'])
    expect(lstatOrUndefined(path.join(dir, 'gone'))).toBeUndefined()
  })

  it('closes a handle and swallows a close that fails', () => {
    const handle = { close: vi.fn(() => { throw new Error('already closed') }) }
    expect(() => closeQuietly(handle)).not.toThrow()
    expect(handle.close).toHaveBeenCalledTimes(1)
    expect(() => closeQuietly(undefined)).not.toThrow()
  })
})
