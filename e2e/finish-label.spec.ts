// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Locator } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { killServer, seedMassStart, startServer, type RunningServer } from './server.ts'

test.use({ baseURL: 'http://127.0.0.1:8104' })

test.describe('finish button name', () => {
  let server: RunningServer

  test.beforeAll(async () => {
    server = await startServer(8104, path.join(mkdtempSync(path.join(tmpdir(), 'ert-label-')), 'ert.sqlite'))
  })

  test.afterAll(async () => {
    if (server) await killServer(server)
  })

  test('starts the accessible name with the visible text in Finnish and English', async ({ page, request }) => {
    await seedMassStart(request, { id: 'EV_LABEL', name: 'Maali', bibs: [7], startAgoMs: 1_000 })
    await page.goto('/')
    await page.getByTestId('nav-finish').click()
    const button = page.getByTestId('finish-tap')

    await expect(button).toHaveText('AIKA')
    await expectNameStartsWithVisibleText(button)

    await page.getByTestId('lang-en').click()
    await expect(button).toHaveText('TIME')
    await expectNameStartsWithVisibleText(button)
  })
})

/** WCAG 2.5.3: the computed name starts with the visible word, ignoring case. */
async function expectNameStartsWithVisibleText(button: Locator): Promise<void> {
  const visible = (await button.innerText()).trim()
  expect(visible.length).toBeGreaterThan(0)
  const escaped = visible.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  await expect(button).toHaveAccessibleName(new RegExp(`^${escaped}`, 'i'))
}
