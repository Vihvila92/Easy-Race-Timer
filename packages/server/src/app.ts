// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance, FastifyReply } from 'fastify'
import Fastify from 'fastify'
import { AppError, errorBody } from '@ert/core'
import type { AppDb } from '@ert/storage'
import { registerApi } from './api-routes.js'
import type { LiveSocket, RouteContext } from './http-setup.js'
import { registerShell } from './http-setup.js'
import type { LaunchCodes } from './launch-auth.js'
import { guardApiAccess, guardRequest, requestAuthenticated } from './request-guard.js'
import { serverLogger } from './server-logger.js'
import { Clock, RaceService } from './service.js'
import { sessionSecret } from './session.js'

export interface DiscoveredRoute {
  method: string
  url: string
}

/** Shared budget for one IP. Route overrides replace this bucket. */
export const DEFAULT_GLOBAL_MAX = 300
/** PIN check, imports, and retention. */
export const DEFAULT_STRICT_MAX = 5
/** Finish and start recording. High enough that a race-day burst is not refused. */
export const DEFAULT_RECORDING_MAX = 6_000

export interface RateLimitSettings {
  globalMax?: number
  strictMax?: number
  recordingMax?: number
}

export interface AppOptions {
  db: AppDb
  testMode?: boolean
  webDist?: string
  runtime?: { url: string; dataDir: string; dbPath: string }
  /** Consistent backup. Lock, retention and import wait for it. */
  backup?: (reason: string) => Promise<unknown>
  rateLimit?: RateLimitSettings
  /** Set when the shell passed a launch token on stdin. Static files stay open. */
  launch?: { token: string; codes: LaunchCodes }
  /** Test hook for the production request log. */
  logStream?: NodeJS.WritableStream
}

export async function createApp(options: AppOptions): Promise<{ app: FastifyInstance; service: RaceService; clock: Clock; discovered: DiscoveredRoute[] }> {
  const clock = new Clock()
  const service = new RaceService(options.db, clock)
  const secret = sessionSecret(options.db)
  const discovered: DiscoveredRoute[] = []
  const app = Fastify({ logger: serverLogger(options) })
  await registerShell(app, options.rateLimit?.globalMax ?? DEFAULT_GLOBAL_MAX)
  const authenticated = (request: Parameters<RouteContext['authenticated']>[0]) => requestAuthenticated(secret, request)
  const sockets = new Set<LiveSocket>()
  const expiryTimers = new Set<ReturnType<typeof setTimeout>>()
  app.addHook('onClose', async () => clearTimers(expiryTimers))
  bindBroadcast(service, sockets)
  app.addHook('onRoute', (opts) => rememberRoute(discovered, opts))
  const desktop = Boolean(options.launch)
  app.addHook('onRequest', async (request, reply) => guardRequest(app, desktop, request, reply))
  app.setErrorHandler((error, _request, reply) => reportServerError(app, error, reply))
  app.addHook('preHandler', async (request, reply) => guardApiAccess({ app, desktop, launch: options.launch, authenticated, request, reply }))
  registerApi(routeContext({ app, service, clock, options, authenticated, sockets, expiryTimers, secret }))
  return { app, service, clock, discovered }
}

function routeContext(ctx: Omit<RouteContext, 'strictMax' | 'recordingMax'>): RouteContext {
  return {
    ...ctx,
    strictMax: ctx.options.rateLimit?.strictMax ?? DEFAULT_STRICT_MAX,
    recordingMax: ctx.options.rateLimit?.recordingMax ?? DEFAULT_RECORDING_MAX,
  }
}

function clearTimers(timers: Set<ReturnType<typeof setTimeout>>): void {
  for (const timer of timers) clearTimeout(timer)
  timers.clear()
}

function rememberRoute(discovered: DiscoveredRoute[], opts: { method: string | string[]; url: string }): void {
  const methods = Array.isArray(opts.method) ? opts.method : [opts.method]
  for (const method of methods) {
    if (method === 'HEAD') continue
    discovered.push({ method, url: opts.url })
  }
}

function bindBroadcast(service: RaceService, sockets: Set<LiveSocket>): void {
  service.bus.on('TimingEventRecorded', (payload) => broadcast(sockets, 'timing_event.created', payload))
  service.bus.on('CorrectionApplied', (payload) => broadcast(sockets, 'correction.created', payload))
  service.bus.on('ResultsInvalidated', (payload) => broadcast(sockets, 'results.updated', payload))
}

function reportServerError(app: FastifyInstance, error: unknown, reply: FastifyReply): void {
  if (error instanceof AppError) {
    reply.status(error.status).send(errorBody(error))
    return
  }
  const validation = error as { validation?: unknown; message?: string; statusCode?: number }
  if (validation.validation) {
    reply.status(422).send({ error: { code: 'VALIDATION_ERROR', message: validation.message, details: validation.validation } })
    return
  }
  if (validation.statusCode && validation.statusCode < 500) {
    reply.status(validation.statusCode).send({ error: { code: 'VALIDATION_ERROR', message: validation.message } })
    return
  }
  app.log.error(error)
  reply.status(500).send({ error: { code: 'VALIDATION_ERROR', message: 'Internal error' } })
}

function broadcast(sockets: Set<LiveSocket>, type: string, payload: unknown): void {
  const message = JSON.stringify({ type, payload: websocketPayload(type, payload) })
  for (const socket of sockets) socket.send(message)
}

/** Fields a connected client needs in order to refresh. Names, bibs, entry ids and correction reasons stay off the socket. */
const WEBSOCKET_FIELDS: Record<string, readonly string[]> = {
  'timing_event.created': ['id', 'raceId', 'kind'],
  'correction.created': ['action'],
  'results.updated': ['raceId'],
}

function websocketPayload(type: string, payload: unknown): Record<string, string> {
  const source = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  const projected: Record<string, string> = {}
  for (const key of WEBSOCKET_FIELDS[type] ?? []) {
    const value = source[key]
    if (typeof value !== 'string' || value.length === 0) continue
    if (key === 'kind' && value !== 'start') continue
    projected[key] = value
  }
  return projected
}
