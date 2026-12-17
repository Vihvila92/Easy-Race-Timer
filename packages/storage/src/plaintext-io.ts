// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs'
import { fsyncFile, secureRemove } from './atomic.js'

export function lstatOrUndefined(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file)
  } catch {
    return undefined
  }
}

export function moveFile(from: string, to: string): void {
  try {
    fs.renameSync(from, to)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    fs.copyFileSync(from, to)
    fsyncFile(to)
    fs.unlinkSync(from)
  }
}

export function moveWithSidecars(from: string, to: string): void {
  moveFile(from, to)
  for (const suffix of ['-wal', '-shm']) {
    const side = `${from}${suffix}`
    const stat = lstatOrUndefined(side)
    if (!stat || stat.isDirectory()) continue
    moveFile(side, `${to}${suffix}`)
  }
}

/** Overwrite and delete a file and its `-wal` and `-shm` files. */
export function secureRemoveWithSidecars(file: string): void {
  for (const suffix of ['', '-wal', '-shm']) secureRemove(`${file}${suffix}`)
}

/** Close a handle on a cleanup path, where a close that fails must not hide the original error. */
export function closeQuietly(handle: { close(): unknown } | undefined): void {
  try {
    handle?.close()
  } catch {
    // The handle may already be closed.
  }
}
