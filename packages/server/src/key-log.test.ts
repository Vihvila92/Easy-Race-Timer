// SPDX-License-Identifier: AGPL-3.0-only
import { Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { openDatabase } from '@ert/storage'
import { createApp } from './app.js'

const PASSWORD = 'canary-password-7f3a9c'
const RECOVERY = 'canary-recovery-b21e4d'
const DEK = 'canary-dek-88aa10'
const PIN = 'canary-pin-depth2-63'
const DEPTH4 = 'depth4-still-visible-dek'

type LoggedError = {
  message?: string
  stack?: string
  cause?: LoggedError
  password?: string
  recoveryKey?: string
  pin?: string
  dek?: string
}

type ProbeReply = { statusCode: number; json: () => { error: { code: string; message: string } } }

type Probe = {
  app: { log: { error: (obj: unknown) => void } }
  fire: (error: Error) => Promise<ProbeReply>
  text: () => string
}

function capture() {
  const lines: string[] = []
  const logStream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk))
      callback()
    },
  })
  return { logStream, text: () => lines.join('') }
}

function logRows(output: string): Array<{ err?: LoggedError; password?: string }> {
  return output.trim().split('\n').map((line) => JSON.parse(line) as { err?: LoggedError; password?: string })
}

function errorRecord(output: string, snippet: string): LoggedError {
  const row = logRows(output).find((item) => item.err?.message?.includes(snippet))
  expect(row?.err).toBeTruthy()
  return row?.err ?? {}
}

function rootPassword(output: string): string | undefined {
  const row = logRows(output).find((item) => item.err === undefined && typeof item.password === 'string')
  return row?.password
}

function fieldAt(err: LoggedError, depth: number, key: 'recoveryKey' | 'pin' | 'dek'): string | undefined {
  let current: LoggedError | undefined = err
  for (let level = 0; level < depth; level += 1) current = current?.cause
  if (!current) return undefined
  return current[key]
}

function expectCanariesHidden(output: string) {
  expect(output).not.toContain(PASSWORD)
  expect(output).not.toContain(RECOVERY)
  expect(output).not.toContain(DEK)
  expect(output).not.toContain(PIN)
}

function expectInternalError(response: ProbeReply) {
  expect(response.statusCode).toBe(500)
  expect(response.json()).toEqual({ error: { code: 'VALIDATION_ERROR', message: 'Internal error' } })
}

async function withLogger(run: (tools: Probe) => Promise<void>) {
  const db = await openDatabase(':memory:')
  const captured = capture()
  const { app } = await createApp({ db, testMode: true, logStream: captured.logStream })
  let thrown = new Error('unset')
  app.get('/log-probe', async () => {
    throw thrown
  })
  try {
    await run({
      app,
      text: captured.text,
      fire(error) {
        thrown = error
        return app.inject({ method: 'GET', url: '/log-probe' })
      },
    })
  } finally {
    await app.close()
    db.raw.close()
  }
}

function depthChain(): Error {
  return Object.assign(new Error('depth-message'), {
    password: PASSWORD,
    cause: { recoveryKey: RECOVERY, cause: { pin: PIN, cause: { dek: DEK, cause: { dek: DEPTH4 } } } },
  })
}

async function nonEnumerableCause() {
  const leaf = Object.assign(new Error('leaf-message'), { dek: DEK })
  const mid = new Error('mid-message', { cause: leaf })
  const top = new Error('top-message', { cause: mid })
  await withLogger(async ({ fire, text }) => {
    expectInternalError(await fire(top))
    const output = text()
    const err = errorRecord(output, 'top-message')
    expect(err.message).toBe('top-message: mid-message: leaf-message')
    expect(err.cause).toBeUndefined()
    expect(err.stack).toContain('caused by:')
    expect(output).toContain('leaf-message')
    expectCanariesHidden(output)
  })
}

async function enumerablePassword() {
  const cause = Object.assign(new Error('cause-message'), { recoveryKey: RECOVERY })
  const top = Object.assign(new Error('assigned-message'), { cause, password: PASSWORD })
  await withLogger(async ({ fire, text }) => {
    expectInternalError(await fire(top))
    const output = text()
    const err = errorRecord(output, 'assigned-message')
    expect(err.message).toBe('assigned-message: cause-message')
    expect(err.password).toBe('[Redacted]')
    expect(err.cause).toBeUndefined()
    expect(output).toContain('[Redacted]')
    expectCanariesHidden(output)
  })
}

async function causeDepthAndRoot() {
  await withLogger(async ({ app, fire, text }) => {
    expectInternalError(await fire(depthChain()))
    app.log.error({ password: PASSWORD })
    const output = text()
    const err = errorRecord(output, 'depth-message')
    expect(err.message).toBe('depth-message')
    expect(err.password).toBe('[Redacted]')
    expect(rootPassword(output)).toBe('[Redacted]')
    expect(fieldAt(err, 1, 'recoveryKey')).toBe('[Redacted]')
    expect(fieldAt(err, 2, 'pin')).toBe('[Redacted]')
    expect(fieldAt(err, 3, 'dek')).toBe('[Redacted]')
    // Four cause levels are past pinoRedactPaths. The value stays in the line.
    expect(fieldAt(err, 4, 'dek')).toBe(DEPTH4)
    expect(output).toContain('depth-message')
    expect(output).toContain(DEPTH4)
    expect(output).toContain('[Redacted]')
    expectCanariesHidden(output)
  })
}

describe('server logger redaction', () => {
  it('joins a non-enumerable cause chain into the message and drops cause fields', nonEnumerableCause)
  it('redacts an enumerable password and still omits an error cause object', enumerablePassword)
  it('masks three cause levels, leaves the fourth, and redacts a root password', causeDepthAndRoot)
})
