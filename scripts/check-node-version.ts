// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// engines.node also admits Node 24 because Dependabot's updater runs only Node 24
// and engine-strict would reject every update. `.nvmrc` stays the single pin,
// so CI checks the running Node against it instead.
export function nodeVersionMismatch(running: string, pinned: string): string | undefined {
  const actual = running.trim().replace(/^v/, '')
  const expected = pinned.trim().replace(/^v/, '')
  return actual === expected ? undefined : `Node ${actual} does not match .nvmrc (${expected})`
}

if (!process.env.VITEST) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const problem = nodeVersionMismatch(process.version, readFileSync(path.join(root, '.nvmrc'), 'utf8'))
  if (problem) {
    console.error(problem)
    process.exit(1)
  }
  console.log(`Node ${process.version} matches .nvmrc`)
}
