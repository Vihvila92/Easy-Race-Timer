// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { nodeVersionMismatch } from './check-node-version.js'

describe('Node version check', () => {
  it('accepts the pinned version with or without a leading v', () => {
    expect(nodeVersionMismatch('v22.23.3', '22.23.3\n')).toBeUndefined()
    expect(nodeVersionMismatch('22.23.3', 'v22.23.3')).toBeUndefined()
  })

  it('rejects any other version, including a newer LTS', () => {
    expect(nodeVersionMismatch('v24.22.3', '22.23.3\n')).toBe('Node 24.22.3 does not match .nvmrc (22.23.3)')
    expect(nodeVersionMismatch('v22.23.4', '22.23.3')).toContain('does not match')
  })

  it('runs in the check workflow right after install', () => {
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8').replaceAll('\r\n', '\n')
    expect(ci).toContain('      - run: pnpm install --frozen-lockfile\n      - run: pnpm check:node\n')
  })
})
