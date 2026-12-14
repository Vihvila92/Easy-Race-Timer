// SPDX-License-Identifier: AGPL-3.0-only
import { pinoRedactPaths } from '@ert/storage'
import { redactRequestUrl } from './launch-auth.js'

const redact = { paths: pinoRedactPaths(), censor: '[Redacted]' }

const serializers = {
  req(request: { method: string; url: string }) {
    return { method: request.method, url: redactRequestUrl(request.url) }
  },
}

/** Fastify logger. `redact` is this one object for every branch that writes. */
export function serverLogger(options: { testMode?: boolean; logStream?: NodeJS.WritableStream }) {
  if (options.testMode && !options.logStream) return false
  if (options.logStream) return { level: 'info' as const, stream: options.logStream, redact, serializers }
  return { level: 'info' as const, stream: undefined, redact, serializers }
}
