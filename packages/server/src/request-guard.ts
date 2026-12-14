// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { AppError, errorBody } from '@ert/core'
import { isLoopbackAddress, routeAccess } from './access.js'
import { allowedOriginsFromEnv, desktopHostAllowed, desktopOriginAllowed, hostAllowed, jsonContentType, originAllowed } from './guard.js'
import { launchCredentialMatches } from './launch-auth.js'
import { tokenFromRequest, verifyToken } from './session.js'

const SAFE_METHOD = new Set(['GET', 'HEAD', 'OPTIONS'])

export type Authenticated = (request: FastifyRequest) => boolean

export function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export function requestAuthenticated(secret: string, request: FastifyRequest): boolean {
  return verifyToken(secret, tokenFromRequest({
    authorization: headerValue(request.headers.authorization),
    cookie: headerValue(request.headers.cookie),
  }))
}

function listenPort(app: FastifyInstance): number | null {
  const address = app.server.address()
  if (!address || typeof address === 'string') return null
  return address.port
}

function originHeader(request: FastifyRequest): string | undefined {
  return typeof request.headers.origin === 'string' ? request.headers.origin : undefined
}

function hostPermitted(desktop: boolean, host: string | undefined, port: number | null): boolean {
  return desktop ? desktopHostAllowed(host, port) : hostAllowed(host, port)
}

function originPermitted(desktop: boolean, origin: string | undefined, port: number | null): boolean {
  if (desktop) return desktopOriginAllowed(origin, port)
  return originAllowed(origin, port, allowedOriginsFromEnv())
}

export function guardRequest(app: FastifyInstance, desktop: boolean, request: FastifyRequest, reply: FastifyReply) {
  const port = listenPort(app)
  if (!hostPermitted(desktop, request.headers.host, port)) {
    return reply.status(421).send({ error: { code: 'VALIDATION_ERROR', message: 'Host not allowed' } })
  }
  // Origin for /ws is enforced in preHandler, before the route handler upgrades.
  // A reply in this hook would skip the websocket plugin's onRequest hook.
  if (request.headers.upgrade?.toLowerCase() === 'websocket' || request.url.split('?')[0] === '/ws') return
  if (SAFE_METHOD.has(request.method)) return
  return rejectCrossSiteWrite(desktop, request, reply, port)
}

function rejectCrossSiteWrite(desktop: boolean, request: FastifyRequest, reply: FastifyReply, port: number | null) {
  const origin = originHeader(request)
  const allowed = originPermitted(desktop, origin, port)
  if (desktop) {
    if (!allowed) return reply.status(403).send({ error: { code: 'VALIDATION_ERROR', message: 'Origin not allowed' } })
  } else if (origin && !allowed) {
    return reply.status(403).send({ error: { code: 'VALIDATION_ERROR', message: 'Origin not allowed' } })
  }
  if (!jsonContentType(request.headers['content-type'])) {
    return reply.status(415).send({ error: { code: 'VALIDATION_ERROR', message: 'Content-Type must be application/json' } })
  }
}

type ApiGuard = {
  app: FastifyInstance
  desktop: boolean
  launch: { token: string } | undefined
  authenticated: Authenticated
  request: FastifyRequest
  reply: FastifyReply
}

function websocketUpgrade(request: FastifyRequest): boolean {
  const path = request.url.split('?')[0]
  return request.headers.upgrade?.toLowerCase() === 'websocket' || path === '/ws' || request.routeOptions.url === '/ws'
}

function rejectSocketOrigin(guard: ApiGuard): boolean {
  if (!websocketUpgrade(guard.request)) return false
  const port = listenPort(guard.app)
  const allowed = originPermitted(guard.desktop, originHeader(guard.request), port)
  if (allowed) return false
  guard.reply.status(403).send({ error: { code: 'VALIDATION_ERROR', message: 'Origin not allowed' } })
  return true
}

function outsideApi(request: FastifyRequest): boolean {
  const url = request.routeOptions.url
  if (!url) return true
  return !url.startsWith('/api/') && url !== '/ws'
}

function rejectLaunch(guard: ApiGuard): boolean {
  if (!guard.launch) return false
  const headers = {
    authorization: headerValue(guard.request.headers.authorization),
    cookie: headerValue(guard.request.headers.cookie),
  }
  if (launchCredentialMatches(guard.launch.token, headers)) return false
  guard.reply.status(401).send({ error: { code: 'VALIDATION_ERROR', message: 'Unauthorized' } })
  return true
}

function rejectUnauthenticated(guard: ApiGuard): void {
  const url = guard.request.routeOptions.url
  if (!url) return
  const method = guard.request.method === 'HEAD' ? 'GET' : guard.request.method
  const access = routeAccess(method, url)
  if (!access) {
    guard.reply.status(401).send(errorBody(new AppError('PIN_REQUIRED', 'PIN required')))
    return
  }
  if (access === 'public') return
  if (access === 'local' && isLoopbackAddress(guard.request.ip)) return
  if (!guard.authenticated(guard.request)) {
    guard.reply.status(401).send(errorBody(new AppError('PIN_REQUIRED', 'PIN required')))
  }
}

export async function guardApiAccess(guard: ApiGuard): Promise<void> {
  if (guard.reply.sent) return
  if (rejectSocketOrigin(guard)) return
  if (outsideApi(guard.request)) return
  if (rejectLaunch(guard)) return
  rejectUnauthenticated(guard)
}
