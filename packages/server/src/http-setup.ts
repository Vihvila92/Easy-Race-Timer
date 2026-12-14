// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path'
import { existsSync } from 'node:fs'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import websocket from '@fastify/websocket'
import { AppError } from '@ert/core'
import type { AppOptions } from './app.js'
import { launchCookie, launchCredentialMatches } from './launch-auth.js'
import { headerValue } from './request-guard.js'
import type { Authenticated } from './request-guard.js'
import type { Clock, RaceService } from './service.js'
import { tokenExpiry, tokenFromRequest } from './session.js'

const RATE_WINDOW = '1 minute'

export type LiveSocket = {
  send: (data: string) => void
  close: (code?: number, reason?: string) => void
  on: (event: 'close', listener: () => void) => void
}

export interface RouteContext {
  app: FastifyInstance
  service: RaceService
  clock: Clock
  options: AppOptions
  authenticated: Authenticated
  sockets: Set<LiveSocket>
  expiryTimers: Set<ReturnType<typeof setTimeout>>
  secret: string
  strictMax: number
  recordingMax: number
}

export function strictLimit(max: number) {
  return { config: { rateLimit: { max, timeWindow: RATE_WINDOW } } }
}

export function recordingLimit(max: number) {
  return { config: { rateLimit: { max, timeWindow: RATE_WINDOW } } }
}

export async function registerShell(app: FastifyInstance, globalMax: number): Promise<void> {
  // Helmet's default policy would add upgrade-insecure-requests. This server is
  // plain HTTP on loopback, so that directive would break the UI and the API.
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: null,
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
  })
  await app.register(rateLimit, {
    global: true,
    max: globalMax,
    timeWindow: RATE_WINDOW,
  })
}

export async function requireBackup(options: AppOptions, reason: string): Promise<void> {
  if (!options.backup) return
  try {
    await options.backup(reason)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Backup failed'
    throw new AppError('BACKUP_FAILED', message)
  }
}

export function registerStatic(ctx: RouteContext): void {
  const dist = ctx.options.webDist
  if (!dist || !existsSync(dist)) return
  ctx.app.register(fastifyStatic, { root: path.resolve(dist), prefix: '/' })
  ctx.app.setNotFoundHandler((request, reply) => sendSpa(request, reply))
}

function sendSpa(request: FastifyRequest, reply: FastifyReply): void {
  if (request.url.startsWith('/api/') || request.url.startsWith('/ws')) {
    reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } })
    return
  }
  reply.sendFile('index.html')
}

export function registerLaunch(ctx: RouteContext): void {
  const launch = ctx.options.launch
  if (!launch) return
  ctx.app.get('/auth', async (request, reply) => redeemLaunchCode(launch, request, reply))
}

function redeemLaunchCode(
  launch: { token: string; codes: { consume: (code: string) => boolean } },
  request: FastifyRequest,
  reply: FastifyReply,
) {
  reply.header('cache-control', 'no-store')
  const query = request.query as { code?: unknown }
  const presented = typeof query.code === 'string' ? query.code : ''
  if (!launch.codes.consume(presented)) {
    return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } })
  }
  reply.header('set-cookie', launchCookie(launch.token))
  return reply.redirect('/')
}

export function registerLiveSocket(ctx: RouteContext): void {
  ctx.app.register(websocket)
  ctx.app.register(async (instance) => {
    instance.get('/ws', { websocket: true }, (socket, request) => acceptSocket(ctx, socket, request))
  })
}

function acceptSocket(ctx: RouteContext, socket: LiveSocket, request: FastifyRequest): void {
  const authorization = headerValue(request.headers.authorization)
  const cookie = headerValue(request.headers.cookie)
  if (ctx.options.launch) {
    acceptLaunchSocket(ctx, socket, authorization, cookie)
    return
  }
  acceptSessionSocket(ctx, socket, authorization, cookie)
}

function acceptLaunchSocket(ctx: RouteContext, socket: LiveSocket, authorization: string | undefined, cookie: string | undefined): void {
  const launch = ctx.options.launch
  if (!launch || !launchCredentialMatches(launch.token, { authorization, cookie })) {
    socket.close()
    return
  }
  ctx.sockets.add(socket)
  socket.send(JSON.stringify({ type: 'device.status', payload: { proto: 1 } }))
  socket.on('close', () => ctx.sockets.delete(socket))
}

function acceptSessionSocket(ctx: RouteContext, socket: LiveSocket, authorization: string | undefined, cookie: string | undefined): void {
  const exp = tokenExpiry(ctx.secret, tokenFromRequest({ authorization, cookie }))
  // Handshake already rejected an invalid token. Close if it expired in the gap.
  if (exp == null) {
    socket.close(4401, 'expired')
    return
  }
  ctx.sockets.add(socket)
  const timer = setTimeout(() => expireSocket(ctx, socket, timer), Math.max(0, exp - Date.now()))
  ctx.expiryTimers.add(timer)
  socket.on('close', () => dropSocket(ctx, socket, timer))
  socket.send(JSON.stringify({ type: 'device.status', payload: { proto: 1 } }))
}

function expireSocket(ctx: RouteContext, socket: LiveSocket, timer: ReturnType<typeof setTimeout>): void {
  ctx.expiryTimers.delete(timer)
  ctx.sockets.delete(socket)
  socket.close(4401, 'expired')
}

function dropSocket(ctx: RouteContext, socket: LiveSocket, timer: ReturnType<typeof setTimeout>): void {
  clearTimeout(timer)
  ctx.expiryTimers.delete(timer)
  ctx.sockets.delete(socket)
}
