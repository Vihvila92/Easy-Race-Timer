// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { AppError, resultProjection } from '@ert/core'
import { plaintextQuarantinePending } from '@ert/storage'
import { isLoopbackAddress } from './access.js'
import { recordingLimit, registerLaunch, registerLiveSocket, registerStatic, requireBackup, strictLimit, type RouteContext } from './http-setup.js'
import { issueToken, sessionCookie } from './session.js'
import type { RaceService } from './service.js'

const clockBody = z.object({ at: z.string().nullable().optional() })

export function registerApi(ctx: RouteContext): void {
  const strict = strictLimit(ctx.strictMax)
  const recording = recordingLimit(ctx.recordingMax)
  registerReadRoutes(ctx)
  registerClubRoutes(ctx, strict)
  registerEntryRoutes(ctx, strict)
  registerSettingsRoutes(ctx, strict)
  registerTimingRoutes(ctx, recording)
  registerTieRoutes(ctx)
  registerResultRoutes(ctx, strict)
  registerPersonRoutes(ctx, strict)
  registerLaunch(ctx)
  registerLiveSocket(ctx)
  registerStatic(ctx)
}

function registerReadRoutes(ctx: RouteContext): void {
  const { app, service, clock, options } = ctx
  app.get('/api/v1/health', async () => ({
    ok: true,
    version: '0.1.0',
    pinConfigured: service.pinConfigured(),
    plaintextQuarantine: plaintextQuarantinePending(options.db.filePath),
  }))
  app.get('/api/v1/runtime', async () => ({
    url: options.runtime?.url ?? '',
    dataDir: options.runtime?.dataDir ?? '',
    dbPath: options.runtime?.dbPath ?? '',
  }))
  app.get('/api/v1/time', async () => ({ time_ms: clock.now(), iso: new Date(clock.now()).toISOString() }))
  app.post('/api/v1/test/clock', async (request, reply) => setClock(ctx, request, reply))
  app.get('/api/v1/bootstrap', async () => workspace(service))
}

function setClock(ctx: RouteContext, request: FastifyRequest, reply: FastifyReply) {
  if (!ctx.options.testMode) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } })
  const body = clockBody.parse(request.body ?? {})
  ctx.clock.set(body.at ? Date.parse(body.at) : null)
  return { time_ms: ctx.clock.now() }
}

function registerClubRoutes(ctx: RouteContext, strict: ReturnType<typeof strictLimit>): void {
  const { app, service } = ctx
  app.post('/api/v1/events/import', strict, async (request) => service.importEvent(request.body as Record<string, unknown>))
  app.post('/api/v1/clubs/import', strict, async (request) => importClubs(service, request))
  app.get('/api/v1/clubs', async (request) => listClubs(service, request))
  app.get('/api/v1/clubs/duplicates', async () => service.duplicateClubs())
  app.post('/api/v1/clubs', async (request) => service.createClub(request.body as { abbreviation: string; name: string; municipality?: string; raw?: string }))
  app.post('/api/v1/clubs/:id/merge', async (request) => mergeClubs(service, request))
  app.post('/api/v1/clubs/:id/unmerge', async (request) => unmergeClub(service, request))
}

function importClubs(service: RaceService, request: FastifyRequest) {
  const body = request.body as { clubs: { id: string; abbreviation: string | null; name: string; municipality?: string; official_id?: string }[] }
  return service.importClubs(body.clubs)
}

function listClubs(service: RaceService, request: FastifyRequest) {
  const query = (request.query as { q?: string }).q
  if (query !== undefined) return service.searchClubs(query)
  return service.listClubs()
}

function mergeClubs(service: RaceService, request: FastifyRequest) {
  const body = request.body as { targetId: string; reason: string; addAlias?: boolean }
  return service.mergeClubs((request.params as { id: string }).id, body.targetId, body.addAlias !== false, body.reason)
}

function unmergeClub(service: RaceService, request: FastifyRequest) {
  const body = request.body as { reason: string }
  return service.undoMerge((request.params as { id: string }).id, body.reason)
}

function registerEntryRoutes(ctx: RouteContext, strict: ReturnType<typeof strictLimit>): void {
  const { app, service } = ctx
  app.post('/api/v1/entries/import/preview', strict, async (request) => service.previewCsv((request.body as { csv: string }).csv))
  app.post('/api/v1/entries/import', strict, async (request) => service.importCsv((request.body as { csv: string }).csv))
  app.get('/api/v1/suggestions', async (request) => suggestions(service, request))
  app.post('/api/v1/entries/late', async (request) => service.registerLate(request.body as Parameters<RaceService['registerLate']>[0]))
  app.post('/api/v1/entries/change-bib', async (request) => changeBib(service, request))
  app.post('/api/v1/entries/status', async (request) => setEntryStatus(service, request))
  app.post('/api/v1/entries/offset', async (request) => setEntryOffset(service, request))
  app.post('/api/v1/entries/race', async (request) => changeEntryRace(service, request))
  app.post('/api/v1/club-actions/confirm', async (request) => confirmClub(service, request))
  app.post('/api/v1/club-actions/conflict', async (request) => service.resolveAbbreviationConflict(request.body as Parameters<RaceService['resolveAbbreviationConflict']>[0]))
}

function suggestions(service: RaceService, request: FastifyRequest) {
  const basis = ((request.query as { basis?: 'birth_date' | 'birth_year' }).basis) || service.settings().age_basis
  return service.suggestions(basis)
}

function changeBib(service: RaceService, request: FastifyRequest) {
  const body = request.body as { bibFrom: number; bibTo: number; reason: string }
  service.changeBib(body.bibFrom, body.bibTo, body.reason)
  return { ok: true }
}

function setEntryStatus(service: RaceService, request: FastifyRequest) {
  const body = request.body as { bib: number; status: string; reason: string }
  service.setStatus(body.bib, body.status, body.reason)
  return { ok: true }
}

function setEntryOffset(service: RaceService, request: FastifyRequest) {
  const body = request.body as { bib: number; offsetMs: number; reason: string }
  service.setStartOffset(body.bib, body.offsetMs, body.reason)
  return { ok: true }
}

function changeEntryRace(service: RaceService, request: FastifyRequest) {
  const body = request.body as { bib: number; race: string; bibTo?: number; reason: string }
  return service.changeRace(body.bib, body.race, body.bibTo, body.reason)
}

function confirmClub(service: RaceService, request: FastifyRequest) {
  const body = request.body as { raw: string; clubId: string; addAlias?: boolean; reason: string }
  service.confirmClubSuggestion(body.raw, body.clubId, body.addAlias !== false, body.reason)
  return { ok: true }
}

function registerSettingsRoutes(ctx: RouteContext, strict: ReturnType<typeof strictLimit>): void {
  const { app, service } = ctx
  app.post('/api/v1/settings/age-basis', async (request) => setAgeBasis(service, request))
  app.post('/api/v1/settings/offset-policy', async (request) => setOffsetPolicy(service, request))
  app.post('/api/v1/settings/pin', async (request) => setPin(service, request))
  app.post('/api/v1/settings/pin/check', strict, async (request, reply) => checkPin(ctx, request, reply))
}

function setAgeBasis(service: RaceService, request: FastifyRequest) {
  const body = request.body as { basis: 'birth_date' | 'birth_year'; apply?: boolean }
  return service.setAgeBasis(body.basis, Boolean(body.apply))
}

function setOffsetPolicy(service: RaceService, request: FastifyRequest) {
  const body = request.body as { policy: 'ranked' | 'unranked' | 'open_category' }
  service.setOffsetPolicy(body.policy)
  return { ok: true }
}

function setPin(service: RaceService, request: FastifyRequest) {
  const body = request.body as { pin: string; currentPin?: string }
  service.setPin(body.pin, body.currentPin)
  return { ok: true }
}

function checkPin(ctx: RouteContext, request: FastifyRequest, reply: FastifyReply) {
  const body = (request.body as { pin?: string } | undefined) ?? {}
  if (!ctx.service.pinConfigured() && !isLoopbackAddress(request.ip)) {
    throw new AppError('PIN_REQUIRED', 'PIN required')
  }
  ctx.service.checkPin(body.pin)
  const token = issueToken(ctx.secret)
  reply.header('set-cookie', sessionCookie(token))
  return { ok: true, token }
}

function registerTimingRoutes(ctx: RouteContext, recording: ReturnType<typeof recordingLimit>): void {
  const { app, service, clock } = ctx
  app.post('/api/v1/races/:id/start', recording, async (request) => startRace(service, clock, request))
  app.post('/api/v1/timing-events', recording, async (request) => recordFinish(service, request))
  app.post('/api/v1/corrections/assign-bib', async (request) => assignBib(service, request))
  app.post('/api/v1/corrections/void', async (request) => voidTap(service, request))
  app.post('/api/v1/corrections/restore', async (request) => restoreTap(service, request))
  app.post('/api/v1/corrections/copy-time', async (request) => copyTime(service, request))
  app.get('/api/v1/timing-events', async () => service.timingEvents())
}

function startRace(service: RaceService, clock: RouteContext['clock'], request: FastifyRequest) {
  const body = request.body as { timeMs?: number; confirm?: boolean }
  return service.startRace((request.params as { id: string }).id, body.timeMs ?? clock.now(), Boolean(body.confirm))
}

function recordFinish(service: RaceService, request: FastifyRequest) {
  const body = request.body as { id?: string; timeMs: number; deviceTimeMs?: number; bib?: number | null; mode?: string; deviceId?: string; label?: string }
  return service.recordFinish({
    id: body.id,
    timeMs: body.timeMs,
    deviceTimeMs: typeof body.deviceTimeMs === 'number' ? body.deviceTimeMs : undefined,
    bib: body.bib,
    mode: body.mode,
    deviceId: body.deviceId,
    label: body.label,
  })
}

function assignBib(service: RaceService, request: FastifyRequest) {
  const body = request.body as { tapId: string; bib: number; reason: string }
  service.assignBib(body.tapId, body.bib, body.reason)
  return { ok: true }
}

function voidTap(service: RaceService, request: FastifyRequest) {
  const body = request.body as { tapId: string; reason: string }
  service.voidTap(body.tapId, body.reason)
  return { ok: true }
}

function restoreTap(service: RaceService, request: FastifyRequest) {
  const body = request.body as { tapId: string; reason: string }
  service.restoreTap(body.tapId, body.reason)
  return { ok: true }
}

function copyTime(service: RaceService, request: FastifyRequest) {
  const body = request.body as { sourceTapId: string; bib: number; reason: string }
  return service.copyTime(body.sourceTapId, body.bib, body.reason)
}

function registerTieRoutes(ctx: RouteContext): void {
  const { app, service } = ctx
  app.get('/api/v1/ties', async () => service.tieGroups())
  app.post('/api/v1/ties/confirm', async (request) => confirmTie(service, request))
  app.post('/api/v1/ties/undo', async (request) => undoTie(service, request))
  app.get('/api/v1/races/:id/lock-blockers', async (request) => ({ blockers: service.lockBlockers((request.params as { id: string }).id) }))
  app.post('/api/v1/races/:id/lock', async (request) => lockRace(ctx, request))
  app.post('/api/v1/races/:id/unlock', async (request) => unlockRace(service, request))
}

function confirmTie(service: RaceService, request: FastifyRequest) {
  service.confirmTie(request.body as Parameters<RaceService['confirmTie']>[0])
  return { ok: true }
}

function undoTie(service: RaceService, request: FastifyRequest) {
  const body = request.body as { raceId: string; displayTime: string; reason: string }
  service.undoTie(body.raceId, body.displayTime, body.reason)
  return { ok: true }
}

async function lockRace(ctx: RouteContext, request: FastifyRequest) {
  ctx.service.lockRace((request.params as { id: string }).id)
  await requireBackup(ctx.options, 'lock')
  return { ok: true }
}

function unlockRace(service: RaceService, request: FastifyRequest) {
  const body = request.body as { reason: string }
  service.unlockRace((request.params as { id: string }).id, body.reason)
  return { ok: true }
}

function registerResultRoutes(ctx: RouteContext, strict: ReturnType<typeof strictLimit>): void {
  const { app, service } = ctx
  app.get('/api/v1/results', async (request, reply) => sendResults(ctx, request, reply))
  app.get('/api/v1/club-stats', async () => service.clubStatistics())
  app.get('/api/v1/audit', async () => service.audit())
  app.post('/api/v1/plaintext-quarantine/delete', strict, async (request, reply) => deleteQuarantine(service, request, reply))
  app.post('/api/v1/retention/run', strict, async (request, reply) => runRetention(ctx, request, reply))
}

function sendResults(ctx: RouteContext, request: FastifyRequest, reply: FastifyReply) {
  const query = request.query as { format?: string; view?: 'public' | 'internal' }
  const view = query.view ?? 'public'
  if (view === 'internal' && !ctx.authenticated(request)) throw new AppError('PIN_REQUIRED', 'PIN required')
  if (query.format === 'csv') return csvResults(ctx, reply, view)
  if (query.format === 'html') return htmlResults(ctx, request, reply)
  const rows = ctx.service.results(view)
  return view === 'internal' ? rows : rows.map(resultProjection)
}

function csvResults(ctx: RouteContext, reply: FastifyReply, view: 'public' | 'internal') {
  reply.header('content-type', 'text/csv; charset=utf-8')
  return ctx.service.resultsCsv(view)
}

function htmlResults(ctx: RouteContext, request: FastifyRequest, reply: FastifyReply) {
  reply.header('content-type', 'text/html; charset=utf-8')
  const locale = (request.query as { locale?: string }).locale
  return ctx.service.resultsHtml(locale === 'en' || locale === 'fi' ? locale : undefined)
}

function deleteQuarantine(service: RaceService, request: FastifyRequest, reply: FastifyReply) {
  const body = (request.body as { confirm?: unknown } | undefined) ?? {}
  if (body.confirm !== true) {
    return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'confirm: true is required' } })
  }
  return service.deletePlaintextQuarantine()
}

async function runRetention(ctx: RouteContext, request: FastifyRequest, reply: FastifyReply) {
  const body = (request.body as { at?: unknown; confirm?: boolean } | undefined) ?? {}
  if (body.at !== undefined && !ctx.options.testMode) {
    return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'at is only available in test mode' } })
  }
  const now = retentionInstant(body.at, ctx.clock.now())
  const preview = ctx.service.previewRetention(now)
  if (!body.confirm) return preview
  if (!preview.locked) throw new AppError('LOCK_BLOCKED', 'Retention requires every race to be locked')
  if (!preview.deadline_passed) throw new AppError('VALIDATION_ERROR', 'Retention deadline has not passed')
  await requireBackup(ctx.options, 'retention')
  return ctx.service.runRetention(now)
}

function retentionInstant(at: unknown, fallback: number): number {
  if (typeof at === 'string') return parsedRetentionTime(at)
  if (at !== undefined) throw new AppError('VALIDATION_ERROR', 'at must be a time')
  return fallback
}

function parsedRetentionTime(at: string): number {
  const parsed = Date.parse(at)
  if (Number.isNaN(parsed)) throw new AppError('VALIDATION_ERROR', 'at is not a valid time')
  return parsed
}

function registerPersonRoutes(ctx: RouteContext, strict: ReturnType<typeof strictLimit>): void {
  const { app, service } = ctx
  app.get('/api/v1/persons/:id/export', async (request) => service.exportPerson((request.params as { id: string }).id))
  app.post('/api/v1/persons/:id/publication', async (request) => setPublication(service, request))
  app.post('/api/v1/persons/:id/consents', async (request) => recordConsent(service, request))
  app.get('/api/v1/sync/export', async (_request, reply) => exportSync(service, reply))
  app.post('/api/v1/sync/import', strict, async (request) => importSync(ctx, request))
}

function setPublication(service: RaceService, request: FastifyRequest) {
  const body = request.body as { level?: string }
  service.setPublication((request.params as { id: string }).id, String(body.level ?? ''))
  return { ok: true }
}

function recordConsent(service: RaceService, request: FastifyRequest) {
  const recorded = service.recordConsent((request.params as { id: string }).id, request.body)
  return { ok: true, id: recorded.id }
}

function exportSync(service: RaceService, reply: FastifyReply) {
  reply.header('content-type', 'application/zip')
  return service.exportErtx()
}

async function importSync(ctx: RouteContext, request: FastifyRequest) {
  const body = (request.body ?? {}) as { base64?: string; confirm?: boolean }
  if (typeof body.base64 !== 'string' || body.base64.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'base64 is required')
  }
  const bytes = Buffer.from(body.base64, 'base64')
  const preview = await ctx.service.previewErtx(bytes)
  if (!body.confirm) return preview
  await requireBackup(ctx.options, 'import')
  await ctx.service.importErtx(bytes)
  return { ok: true }
}

function workspace(service: RaceService) {
  const state = service.state()
  return {
    ...state,
    settings: service.settings(),
    clubs: service.listClubs(),
    duplicates: service.duplicateClubs(),
    entries: service.entries(),
    timing: service.timingEvents(),
    ties: service.tieGroups(),
    audit: service.audit(),
    results: state.event ? service.results('public') : [],
    clubStats: state.event ? service.clubStatistics() : [],
  }
}
