// Scheduled feedback source sync engine (#539, Google API path #617).
// Prisma/network — never import from a client component.
//
// Guardrails:
//  - Public URL sources: plain GET only, HTTPS + per-source host allowlist
//    (validated again on every redirect), no credentials, no browser
//    automation, one sequential GET per connector per run, ~12s timeout,
//    ~2 MB body cap, no in-run retries.
//  - Google Business Profile API path: paced sequential reviews pages
//    (pageSize=50), hard per-venue UTC request budget before every HTTP call
//    (token refresh/401 refresh/retry included), newest-first incremental stop
//    and a persisted backlog cursor so the 100-created/page/request caps can
//    catch up across runs without re-walking already stored reviews.
//  - A conditional connector claim (`lastAttemptAt` compare-and-set) stops two
//    instances/ticks from double-fetching.
//  - Insert-only: existing FeedbackItem rows (including soft-deleted ones) are
//    skipped; triage/notes/history/links are never overwritten and deleted rows
//    are never revived. Upstream failures never touch existing feedback.
//  - Failures record connector ERROR + exponential backoff (or Retry-After/
//    next budget window) and a SyncLog row with counts/error code only (no raw
//    HTML, review PII or tokens).

import { prisma, type Prisma } from '@hospo-ops/db'
import { logSync } from '@/lib/sync-log'
import {
  CONNECTOR_SOURCES,
  CONNECTOR_SOURCE_INFO,
  connectorConfigUrl,
  isConnectorDue,
  isConnectorSource,
  nextAttemptAfterFailure,
  nextAttemptAfterSuccess,
  parseConnectorResult,
  parseRetryAfterMs,
  validateConnectorRedirectUrl,
  validateConnectorUrl,
  type ConnectorSyncCounts,
  type FeedbackConnectorSource,
} from '@/lib/feedback-connectors'
import type { FeedbackAdapter, FeedbackAdapterErrorCode, NormalisedReview } from '@/lib/feedback-adapter'
import { dishcultAdapter } from '@/lib/feedback-dishcult'
import { googleAdapter } from '@/lib/feedback-google'
import { tripadvisorAdapter } from '@/lib/feedback-tripadvisor'
import { dayKeyToDate, detectFeedbackRisk, feedbackDayKey } from '@/lib/feedback'
import { normaliseImportKey } from '@/lib/import/similarity'
import {
  entryIsBeforeGoogleSyncFromDate,
  googleConnectorView,
  isGoogleApiSyncCandidate,
  type GoogleBudgetBlock,
  type GoogleConnectorView,
} from '@/lib/feedback-google-api'
import {
  createGooglePacingState,
  googleBackfillCursorData,
  hasDecryptableGoogleToken,
  syncGoogleApiIncremental,
  type GooglePageProcessContext,
} from '@/lib/feedback-google-api.server'

export const FEEDBACK_SYNC_MAX_ITEMS = 100
export const FEEDBACK_SYNC_TIMEOUT_MS = 12_000
export const FEEDBACK_SYNC_MAX_BYTES = 2 * 1024 * 1024
export const FEEDBACK_SYNC_MAX_REDIRECTS = 3
export const FEEDBACK_SYNC_MAX_ERROR_CHARS = 500
export const FEEDBACK_SYNC_MAX_PAYLOAD_CHARS = 4000
export const FEEDBACK_SYNC_USER_AGENT =
  'HospoOpsFeedbackSync/1.0 (+https://github.com/Smartcile/heavens-hospo-helper; feedback-review-sync)'

const ADAPTERS: Record<FeedbackConnectorSource, FeedbackAdapter> = {
  DISHCULT: dishcultAdapter,
  GOOGLE: googleAdapter,
  TRIPADVISOR: tripadvisorAdapter,
}

export function feedbackAdapterForSource(source: FeedbackConnectorSource): FeedbackAdapter {
  return ADAPTERS[source]
}

export type FeedbackSyncStatus = 'SUCCESS' | 'ERROR' | 'SKIPPED'

export interface FeedbackConnectorSyncResult {
  connectorId: string
  venueId: string
  /** Actual connector source (may be non-auto for an unsupported-source skip). */
  source: string
  status: FeedbackSyncStatus
  reason?: string
  fetched: number
  created: number
  skipped: number
  warnings: number
  errorCode?: FeedbackAdapterErrorCode
  error?: string | null
  lastAttemptAt: string | null
  lastSyncAt: string | null
  nextAttemptAt: string | null
  consecutiveFailures: number
}

export interface FeedbackConnectorView {
  id: string | null
  source: FeedbackConnectorSource
  label: string
  description: string
  url: string
  isEnabled: boolean
  lastAttemptAt: string | null
  lastSyncAt: string | null
  lastStatus: string | null
  lastError: string | null
  lastResult: ConnectorSyncCounts | null
  consecutiveFailures: number
  nextAttemptAt: string | null
  createdAt: string | null
  updatedAt: string | null
  /** Non-secret Google Business Profile connection + budget usage (#617). */
  google: GoogleConnectorView | null
}

export interface ConnectorRowLike {
  id: string
  venueId: string
  source: string
  config: unknown
  isEnabled: boolean
  lastAttemptAt: Date | null
  lastSyncAt: Date | null
  lastStatus: string | null
  lastError: string | null
  lastResult: unknown
  consecutiveFailures: number
  nextAttemptAt: Date | null
  deletedAt: Date | null
  createdAt?: Date | null
  updatedAt?: Date | null
  // Optional google* columns (never tokens in views/logs).
  googleAccountId?: string | null
  googleLocationId?: string | null
  googleLocationName?: string | null
  googleAccessToken?: string | null
  googleRefreshToken?: string | null
  googleTokenExpiresAt?: Date | null
  googleConnectedAt?: Date | null
  googleSyncFromDate?: Date | null
  googleApiEnabled?: boolean | null
  googleRequestDayKey?: string | null
  googleRequestDayCount?: number | null
  googleRequestMonthKey?: string | null
  googleRequestMonthCount?: number | null
  googleBackfillPageToken?: string | null
  googleBackfillSkip?: number | null
  googleBackfillStopAfterPage?: boolean | null
}

interface ConnectorWithVenue extends ConnectorRowLike {
  venue?: { timezone?: string | null } | null
}

function isoOf(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function capError(message: string): string {
  const text = String(message ?? '').replace(/\s+/g, ' ').trim()
  return (text || 'SYNC FAILED').slice(0, FEEDBACK_SYNC_MAX_ERROR_CHARS)
}

// ─── Connector view (admin GET) ─────────────────────────────────────────────

export function feedbackConnectorView(
  source: FeedbackConnectorSource,
  row: ConnectorRowLike | null,
  now: Date = new Date(),
): FeedbackConnectorView {
  const info = CONNECTOR_SOURCE_INFO[source]
  return {
    id: row?.id ?? null,
    source,
    label: info.label,
    description: info.description,
    url: row ? connectorConfigUrl(row.config) ?? '' : '',
    isEnabled: row?.isEnabled ?? false,
    lastAttemptAt: isoOf(row?.lastAttemptAt ?? null),
    lastSyncAt: isoOf(row?.lastSyncAt ?? null),
    lastStatus: row?.lastStatus ?? null,
    lastError: row?.lastError ?? null,
    lastResult: parseConnectorResult(row?.lastResult ?? null),
    consecutiveFailures: row?.consecutiveFailures ?? 0,
    nextAttemptAt: isoOf(row?.nextAttemptAt ?? null),
    createdAt: isoOf(row?.createdAt ?? null),
    updatedAt: isoOf(row?.updatedAt ?? null),
    google:
      source === 'GOOGLE'
        ? googleConnectorView({
            row: row
              ? {
                  googleApiEnabled: row.googleApiEnabled ?? null,
                  googleConnectedAt: row.googleConnectedAt ?? null,
                  googleAccessToken: row.googleAccessToken ?? null,
                  googleRefreshToken: row.googleRefreshToken ?? null,
                  googleAccountId: row.googleAccountId ?? null,
                  googleLocationId: row.googleLocationId ?? null,
                  googleLocationName: row.googleLocationName ?? null,
                  googleSyncFromDate: row.googleSyncFromDate ?? null,
                  lastError: row.lastError ?? null,
                  googleRequestDayKey: row.googleRequestDayKey ?? null,
                  googleRequestDayCount: row.googleRequestDayCount ?? null,
                  googleRequestMonthKey: row.googleRequestMonthKey ?? null,
                  googleRequestMonthCount: row.googleRequestMonthCount ?? null,
                }
              : null,
            now,
          })
        : null,
  }
}

// ─── Fetch (plain HTTP, SSRF + timeout + size guards) ───────────────────────

interface FetchSuccess {
  ok: true
  text: string
  contentType: string | null
  pageUrl: string
}

interface FetchFailure {
  ok: false
  code: FeedbackAdapterErrorCode
  error: string
  retryAfterMs?: number | null
}

async function readBodyCapped(
  res: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false }> {
  const body = (res as unknown as {
    body?: {
      getReader?: () => {
        read: () => Promise<{ done: boolean; value?: Uint8Array }>
        cancel?: () => Promise<void>
      }
    }
  }).body
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let total = 0
    let text = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          const length = typeof value.byteLength === 'number' ? value.byteLength : value.length ?? 0
          total += length
          if (total > maxBytes) {
            try {
              await reader.cancel?.()
            } catch {
              // Ignore cancel errors.
            }
            return { ok: false }
          }
          text += decoder.decode(value, { stream: true })
        }
      }
      text += decoder.decode()
      return { ok: true, text }
    } catch {
      return { ok: false }
    }
  }
  const text = await res.text()
  const bytes = new TextEncoder().encode(text).byteLength
  if (bytes > maxBytes) return { ok: false }
  return { ok: true, text }
}

/** Drain/cancel a response body we are not going to read (redirect/error paths). */
async function discardResponseBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel?.()
  } catch {
    // Ignore body cancel errors — the response is being discarded anyway.
  }
}

async function fetchConnectorPage(args: {
  source: FeedbackConnectorSource
  url: string
  fetchImpl: typeof fetch
  timeoutMs: number
  maxBytes: number
  now: Date
}): Promise<FetchSuccess | FetchFailure> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), args.timeoutMs)
  let currentUrl = args.url
  try {
    for (let hop = 0; hop <= FEEDBACK_SYNC_MAX_REDIRECTS; hop += 1) {
      const checked =
        hop === 0
          ? validateConnectorUrl(args.source, currentUrl)
          : validateConnectorRedirectUrl(args.source, currentUrl)
      if (!checked.ok) {
        return {
          ok: false,
          code: hop === 0 ? 'CONFIG' : 'REDIRECT',
          error: hop === 0 ? checked.error : `REDIRECT BLOCKED - ${checked.error}`,
        }
      }
      currentUrl = checked.url

      let res: Response
      try {
        res = await args.fetchImpl(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          cache: 'no-store',
          headers: {
            'User-Agent': FEEDBACK_SYNC_USER_AGENT,
            Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5',
            'Accept-Language': 'en-NZ,en;q=0.9',
          },
          signal: controller.signal,
        })
      } catch (error) {
        const name = error && typeof error === 'object' ? (error as { name?: string }).name : ''
        if (name === 'AbortError' || controller.signal.aborted) {
          return { ok: false, code: 'TIMEOUT', error: 'TIMEOUT - THE SOURCE DID NOT RESPOND IN TIME' }
        }
        return { ok: false, code: 'NETWORK', error: capError(`NETWORK - ${errorText(error)}`) }
      }

      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers?.get?.('location') ?? null
        if (!location) {
          await discardResponseBody(res)
          return { ok: false, code: 'REDIRECT', error: 'REDIRECT - REDIRECT WITHOUT A LOCATION HEADER' }
        }
        if (hop === FEEDBACK_SYNC_MAX_REDIRECTS) {
          await discardResponseBody(res)
          return { ok: false, code: 'REDIRECT', error: 'REDIRECT - TOO MANY REDIRECTS' }
        }
        let nextUrl: string
        try {
          nextUrl = new URL(location, currentUrl).toString()
        } catch {
          await discardResponseBody(res)
          return { ok: false, code: 'REDIRECT', error: 'REDIRECT - INVALID LOCATION HEADER' }
        }
        const redirectCheck = validateConnectorRedirectUrl(args.source, nextUrl)
        if (!redirectCheck.ok) {
          await discardResponseBody(res)
          return { ok: false, code: 'REDIRECT', error: `REDIRECT BLOCKED - ${redirectCheck.error}` }
        }
        await discardResponseBody(res)
        currentUrl = redirectCheck.url
        continue
      }

      if (res.status === 429) {
        await discardResponseBody(res)
        return {
          ok: false,
          code: 'HTTP',
          error: 'HTTP 429 - RATE LIMITED BY SOURCE',
          retryAfterMs: parseRetryAfterMs(res.headers?.get?.('retry-after'), args.now),
        }
      }
      if (res.status === 401 || res.status === 403) {
        await discardResponseBody(res)
        return { ok: false, code: 'HTTP', error: `HTTP ${res.status} - SOURCE REFUSED THE REQUEST` }
      }
      if (res.status >= 500) {
        await discardResponseBody(res)
        return { ok: false, code: 'HTTP', error: `HTTP ${res.status} - SOURCE ERROR` }
      }
      if (!res.ok) {
        await discardResponseBody(res)
        return { ok: false, code: 'HTTP', error: `HTTP ${res.status} - SOURCE REQUEST FAILED` }
      }

      const contentLength = Number(res.headers?.get?.('content-length') ?? '')
      if (Number.isFinite(contentLength) && contentLength > args.maxBytes) {
        await discardResponseBody(res)
        return { ok: false, code: 'TOO_LARGE', error: 'TOO_LARGE - RESPONSE EXCEEDS THE SIZE LIMIT' }
      }
      const read = await readBodyCapped(res, args.maxBytes)
      if (!read.ok) {
        await discardResponseBody(res)
        return { ok: false, code: 'TOO_LARGE', error: 'TOO_LARGE - RESPONSE EXCEEDS THE SIZE LIMIT' }
      }
      if (!read.text.trim()) {
        return { ok: false, code: 'LAYOUT', error: 'LAYOUT - EMPTY RESPONSE FROM SOURCE' }
      }
      return {
        ok: true,
        text: read.text,
        contentType: res.headers?.get?.('content-type') ?? null,
        pageUrl: currentUrl,
      }
    }
    return { ok: false, code: 'REDIRECT', error: 'REDIRECT - TOO MANY REDIRECTS' }
  } finally {
    clearTimeout(timer)
  }
}

// ─── Connector claim ────────────────────────────────────────────────────────

async function claimConnector(connector: ConnectorRowLike, now: Date, force: boolean): Promise<boolean> {
  const where: Prisma.FeedbackConnectorWhereInput = {
    id: connector.id,
    venueId: connector.venueId,
    isEnabled: true,
    deletedAt: null,
    lastAttemptAt: connector.lastAttemptAt,
  }
  if (!force) {
    where.OR = [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }]
  }
  const claimed = await prisma.feedbackConnector.updateMany({
    where,
    data: { lastAttemptAt: now },
  })
  return claimed.count === 1
}

// ─── Result helpers ─────────────────────────────────────────────────────────

function baseResult(
  connector: ConnectorRowLike,
  source: string,
  status: FeedbackSyncStatus,
  extra: Partial<FeedbackConnectorSyncResult> = {},
): FeedbackConnectorSyncResult {
  return {
    connectorId: connector.id,
    venueId: connector.venueId,
    source,
    status,
    fetched: 0,
    created: 0,
    skipped: 0,
    warnings: 0,
    lastAttemptAt: isoOf(connector.lastAttemptAt),
    lastSyncAt: isoOf(connector.lastSyncAt),
    nextAttemptAt: isoOf(connector.nextAttemptAt),
    consecutiveFailures: connector.consecutiveFailures,
    ...extra,
  }
}

async function recordSkipped(
  connector: ConnectorRowLike,
  source: FeedbackConnectorSource,
  reason: string,
): Promise<FeedbackConnectorSyncResult> {
  await logSync({
    venueId: connector.venueId,
    direction: 'PULL',
    entity: 'FEEDBACK',
    status: 'SKIPPED',
    externalId: source,
    message: `${source} SYNC SKIPPED - ${reason}`,
    detail: { connectorId: connector.id, source, reason },
  })
  return baseResult(connector, source, 'SKIPPED', { reason })
}

async function recordFailure(args: {
  connector: ConnectorRowLike
  source: FeedbackConnectorSource
  now: Date
  code?: FeedbackAdapterErrorCode
  error: string
  counts?: ConnectorSyncCounts
  retryAfterMs?: number | null
  budget?: GoogleBudgetBlock | null
  extraData?: Record<string, unknown>
}): Promise<FeedbackConnectorSyncResult> {
  const counts = args.counts ?? { fetched: 0, created: 0, skipped: 0, warnings: 0 }
  const failures = Math.max(0, args.connector.consecutiveFailures) + 1
  const nextAttemptAt = args.budget
    ? args.budget.nextWindowStart
    : args.retryAfterMs != null && args.retryAfterMs > 0
      ? new Date(args.now.getTime() + args.retryAfterMs)
      : nextAttemptAfterFailure(failures, args.now)
  const error = capError(args.error)
  const budget = args.budget ?? null

  await prisma.feedbackConnector.update({
    where: { id: args.connector.id },
    data: {
      lastAttemptAt: args.now,
      lastStatus: 'ERROR',
      lastError: error,
      lastResult: counts as unknown as Prisma.InputJsonValue,
      consecutiveFailures: failures,
      nextAttemptAt,
      ...(args.extraData ?? {}),
    },
  })

  await logSync({
    venueId: args.connector.venueId,
    direction: 'PULL',
    entity: 'FEEDBACK',
    status: 'ERROR',
    externalId: args.source,
    message: `${args.source} SYNC FAILED - ${error}`,
    detail: {
      connectorId: args.connector.id,
      source: args.source,
      ...(args.code ? { errorCode: args.code } : {}),
      error,
      consecutiveFailures: failures,
      nextAttemptAt: nextAttemptAt.toISOString(),
      ...(args.retryAfterMs != null ? { retryAfterMs: args.retryAfterMs } : {}),
      ...(budget
        ? {
            scope: budget.scope,
            window: budget.windowKey,
            used: budget.used,
            limit: budget.limit,
            budget: {
              scope: budget.scope,
              windowKey: budget.windowKey,
              used: budget.used,
              limit: budget.limit,
            },
          }
        : {}),
      ...counts,
    },
  })

  return baseResult(args.connector, args.source, 'ERROR', {
    ...counts,
    ...(args.code ? { errorCode: args.code } : {}),
    error,
    lastAttemptAt: args.now.toISOString(),
    nextAttemptAt: nextAttemptAt.toISOString(),
    consecutiveFailures: failures,
  })
}

// ─── Single connector sync ──────────────────────────────────────────────────

export interface SyncFeedbackConnectorOptions {
  connectorId: string
  now?: Date
  force?: boolean
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxBytes?: number
  /** Injectable pacing sleep for tests (Google API path only). */
  sleep?: (ms: number) => Promise<void>
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002',
  )
}

function capRawPayload(raw: Record<string, string> | null): Record<string, string> | null {
  if (!raw) return null
  const out: Record<string, string> = {}
  let total = 0
  for (const [key, value] of Object.entries(raw)) {
    const k = key.slice(0, 60)
    const v = String(value).slice(0, 500)
    if (total + k.length + v.length > FEEDBACK_SYNC_MAX_PAYLOAD_CHARS) break
    out[k] = v
    total += k.length + v.length
  }
  return Object.keys(out).length > 0 ? out : null
}

async function loadExistingFeedbackKeys(venueId: string): Promise<Set<string>> {
  const existingRows = await prisma.feedbackItem.findMany({
    where: { venueId },
    select: { idempotencyKey: true },
    take: 20_000,
  })
  // Soft-deleted rows are included on purpose: a sync must never revive one.
  return new Set(existingRows.map((row) => normaliseImportKey(row.idempotencyKey)))
}

interface PersistReviewsResult {
  created: number
  skipped: number
  deferred: number
  warnings: string[]
}

interface PersistReviewState {
  existingKeys: ReadonlySet<string>
  seenKeys: Set<string>
  created: number
  skipped: number
  maxNew: number
}

function reviewKeyWouldBeNew(
  review: NormalisedReview,
  state: Pick<PersistReviewState, 'existingKeys' | 'seenKeys'>,
): boolean {
  const key = review.idempotencyKey
  if (!key) return false
  const normalised = normaliseImportKey(key)
  return !state.existingKeys.has(normalised) && !state.seenKeys.has(normalised)
}

/**
 * Shared insert-only core for the public-page scraper and the Google Business
 * Profile API path: existing/soft-deleted keys and in-run duplicates are
 * skipped, the 100-new-rows cap defers the rest, and triage/notes/links on
 * existing rows are never overwritten.
 */
async function persistOneSyncedReview(args: {
  connector: ConnectorRowLike
  source: FeedbackConnectorSource
  now: Date
  review: NormalisedReview
  state: PersistReviewState
}): Promise<'created' | 'skipped' | 'deferred'> {
  const { connector, source, now, review, state } = args
  const key = review.idempotencyKey
  const normalised = normaliseImportKey(key)
  if (!key || state.existingKeys.has(normalised) || state.seenKeys.has(normalised)) {
    state.skipped += 1
    return 'skipped'
  }
  if (state.created >= state.maxNew) return 'deferred'
  state.seenKeys.add(normalised)
  const risk = detectFeedbackRisk(review.body)
  const payload = capRawPayload(review.raw)
  try {
    await prisma.feedbackItem.create({
      data: {
        venueId: connector.venueId,
        source,
        externalId: review.externalId,
        idempotencyKey: key,
        authorLabel: review.authorLabel,
        authorEmail: null,
        authorPhone: null,
        rating: review.rating,
        ratingScale: review.ratingScale,
        ...(review.subscores
          ? { subscores: review.subscores as unknown as Prisma.InputJsonValue }
          : {}),
        body: review.body,
        receivedAt: dayKeyToDate(review.receivedDay),
        serviceDate: review.serviceDate ? dayKeyToDate(review.serviceDate) : null,
        sourceUrl: review.sourceUrl,
        ...(payload ? { payload: payload as unknown as Prisma.InputJsonValue } : {}),
        status: 'NEW',
        riskFlag: risk.riskFlag,
        riskReason: risk.riskReason,
        history: [
          {
            at: now.toISOString(),
            type: 'IMPORTED',
            byName: 'AUTO SYNC',
            note: `AUTO-IMPORTED FROM ${source} SYNC`,
          },
        ],
      },
    })
    state.created += 1
    return 'created'
  } catch (error) {
    if (isUniqueViolation(error)) {
      state.skipped += 1
      return 'skipped'
    }
    throw error
  }
}

async function persistSyncedReviews(args: {
  connector: ConnectorRowLike
  source: FeedbackConnectorSource
  now: Date
  reviews: NormalisedReview[]
  existingKeys: ReadonlySet<string>
}): Promise<PersistReviewsResult> {
  const { connector, source, now, reviews, existingKeys } = args
  const state: PersistReviewState = {
    existingKeys,
    seenKeys: new Set<string>(),
    created: 0,
    skipped: 0,
    maxNew: FEEDBACK_SYNC_MAX_ITEMS,
  }
  const warnings: string[] = []
  let deferred = 0

  for (const review of reviews) {
    const outcome = await persistOneSyncedReview({
      connector,
      source,
      now,
      review,
      state,
    })
    if (outcome === 'deferred') deferred += 1
  }

  if (deferred > 0) {
    warnings.push(
      `ROW CAP - ONLY THE FIRST ${FEEDBACK_SYNC_MAX_ITEMS} NEW REVIEWS CREATED; ${deferred} DEFERRED TO THE NEXT RUN`,
    )
  }
  return { created: state.created, skipped: state.skipped, deferred, warnings }
}

export async function syncFeedbackConnector(
  options: SyncFeedbackConnectorOptions,
): Promise<FeedbackConnectorSyncResult> {
  const now = options.now ?? new Date()
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? FEEDBACK_SYNC_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? FEEDBACK_SYNC_MAX_BYTES

  const connector = (await prisma.feedbackConnector.findUnique({
    where: { id: options.connectorId },
    include: { venue: { select: { timezone: true } } },
  })) as ConnectorWithVenue | null
  if (!connector) throw new Error('FEEDBACK CONNECTOR NOT FOUND')

  if (!isConnectorSource(connector.source)) {
    return baseResult(connector as ConnectorRowLike, connector.source, 'SKIPPED', {
      reason: 'UNSUPPORTED SOURCE',
    })
  }
  const source = connector.source
  if (connector.deletedAt) return recordSkipped(connector, source, 'DELETED')
  if (!connector.isEnabled) return recordSkipped(connector, source, 'DISABLED')
  if (!options.force && !isConnectorDue(connector, now)) {
    return baseResult(connector, source, 'SKIPPED', { reason: 'NOT DUE' })
  }

  const claimed = await claimConnector(connector, now, options.force === true)
  if (!claimed) return recordSkipped(connector, source, 'ALREADY IN PROGRESS')

  try {
    let fetchedTotal = 0
    let createdTotal = 0
    let skippedTotal = 0
    let warnings: string[] = []
    let googleCursorUpdate: Record<string, unknown> | null = null

    if (source === 'GOOGLE' && isGoogleApiSyncCandidate(connector)) {
      // Google Business Profile API path (#617): only when the venue's
      // connection is API-enabled, mapped and has a decryptable token.
      if (!hasDecryptableGoogleToken(connector)) {
        return await recordFailure({
          connector,
          source,
          now,
          code: 'AUTH',
          error: 'NOT AUTHORISED - RECONNECT GOOGLE',
        })
      }
      const existingKeys = await loadExistingFeedbackKeys(connector.venueId)
      const persistState: PersistReviewState = {
        existingKeys,
        seenKeys: new Set<string>(),
        created: 0,
        skipped: 0,
        maxNew: FEEDBACK_SYNC_MAX_ITEMS,
      }
      const pageWarnings: string[] = []
      const syncFromDateKey = connector.googleSyncFromDate
        ? feedbackDayKey(connector.googleSyncFromDate) || null
        : null
      let fetchedCount = 0
      let skippedOutOfRange = 0
      const handlePage = async (context: GooglePageProcessContext) => {
        const { entries, startIndex, syncFromDateKey: pageCutoff } = context
        const slice = entries.slice(startIndex)
        fetchedCount += slice.reduce((sum, entry) => sum + (entry.review ? 1 : 0), 0)
        let capHitIndex: number | null = null
        for (let index = startIndex; index < entries.length; index += 1) {
          const entry = entries[index]
          if (!entry || entry.review === null) {
            if (entry) pageWarnings.push(...entry.warnings)
            continue
          }
          pageWarnings.push(...entry.warnings)
          if (entryIsBeforeGoogleSyncFromDate(entry, pageCutoff)) {
            skippedOutOfRange += 1
            continue
          }
          const newKey = reviewKeyWouldBeNew(entry.review, persistState)
          if (newKey && persistState.created >= persistState.maxNew) {
            capHitIndex = index
            break
          }
          const outcome = await persistOneSyncedReview({
            connector,
            source,
            now,
            review: entry.review,
            state: persistState,
          })
          if (outcome === 'deferred') {
            capHitIndex = index
            break
          }
        }
        return { capHitIndex, capReached: persistState.created >= persistState.maxNew }
      }
      const outcome = await syncGoogleApiIncremental({
        row: connector,
        existingKeys,
        now,
        pacing: createGooglePacingState(),
        runtime: {
          fetchImpl,
          timeoutMs,
          maxBytes,
          sleep: options.sleep,
        },
        processPage: handlePage,
      })
      if (!outcome.ok) {
        googleCursorUpdate = googleBackfillCursorData(outcome.cursor)
        return await recordFailure({
          connector,
          source,
          now,
          code: outcome.failure.code,
          error: outcome.failure.error,
          retryAfterMs: outcome.failure.retryAfterMs,
          budget: outcome.failure.budget,
          extraData: googleCursorUpdate,
        })
      }
      googleCursorUpdate = googleBackfillCursorData(outcome.cursor)
      warnings = [...pageWarnings, ...outcome.warnings]
      if (outcome.rowCapHit) {
        warnings.push(
          `ROW CAP - ONLY THE FIRST ${FEEDBACK_SYNC_MAX_ITEMS} NEW REVIEWS CREATED; REMAINING REVIEWS RESUME ON THE NEXT RUN`,
        )
      }
      if (skippedOutOfRange > 0 && syncFromDateKey) {
        warnings.push(
          `SYNC FROM DATE - ${skippedOutOfRange} REVIEW(S) BEFORE ${syncFromDateKey} SKIPPED`,
        )
      }
      fetchedTotal = fetchedCount
      createdTotal = persistState.created
      skippedTotal = skippedOutOfRange + persistState.skipped
    } else {
      const urlRaw = connectorConfigUrl(connector.config) ?? ''
      const checkedUrl = validateConnectorUrl(source, urlRaw)
      if (!checkedUrl.ok) {
        return await recordFailure({
          connector,
          source,
          now,
          code: 'CONFIG',
          error: `CONFIG - ${checkedUrl.error}`,
        })
      }

      const adapter = feedbackAdapterForSource(source)
      const fetched = await fetchConnectorPage({
        source,
        url: checkedUrl.url,
        fetchImpl,
        timeoutMs,
        maxBytes,
        now,
      })
      if (!fetched.ok) {
        return await recordFailure({
          connector,
          source,
          now,
          code: fetched.code,
          error: fetched.error,
          retryAfterMs: fetched.retryAfterMs,
        })
      }

      const parsed = adapter.parse({
        text: fetched.text,
        contentType: fetched.contentType,
        pageUrl: fetched.pageUrl,
      })
      if (parsed.status === 'BLOCKED') {
        return await recordFailure({
          connector,
          source,
          now,
          code: 'BLOCKED',
          error: `BLOCKED - ${parsed.error ?? 'SOURCE RETURNED A BOT OR CONSENT PAGE'}`,
        })
      }
      if (parsed.status === 'LAYOUT') {
        return await recordFailure({
          connector,
          source,
          now,
          code: 'LAYOUT',
          error: `LAYOUT - ${parsed.error ?? 'SOURCE LAYOUT NOT RECOGNISED'}`,
        })
      }

      const existingKeys = await loadExistingFeedbackKeys(connector.venueId)
      const insert = await persistSyncedReviews({
        connector,
        source,
        now,
        reviews: parsed.reviews,
        existingKeys,
      })
      warnings = [...parsed.warnings, ...insert.warnings]
      fetchedTotal = parsed.reviews.length
      createdTotal = insert.created
      skippedTotal = insert.skipped
    }

    const counts: ConnectorSyncCounts = {
      fetched: fetchedTotal,
      created: createdTotal,
      skipped: skippedTotal,
      warnings: warnings.length,
    }
    const timezone = connector.venue?.timezone || process.env.DEFAULT_TIMEZONE || 'Pacific/Auckland'
    const nextAttemptAt = nextAttemptAfterSuccess(now, timezone)

    await prisma.feedbackConnector.update({
      where: { id: connector.id },
      data: {
        lastAttemptAt: now,
        lastSyncAt: now,
        lastStatus: 'SUCCESS',
        lastError: null,
        lastResult: counts as unknown as Prisma.InputJsonValue,
        consecutiveFailures: 0,
        nextAttemptAt,
        ...(googleCursorUpdate ?? {}),
      },
    })

    await logSync({
      venueId: connector.venueId,
      direction: 'PULL',
      entity: 'FEEDBACK',
      status: 'SUCCESS',
      externalId: source,
      message: `${source} SYNC - ${createdTotal} NEW, ${skippedTotal} SKIPPED, ${warnings.length} WARNINGS`,
      detail: { connectorId: connector.id, source, ...counts },
    })

    return baseResult(connector, source, 'SUCCESS', {
      ...counts,
      error: null,
      lastAttemptAt: now.toISOString(),
      lastSyncAt: now.toISOString(),
      nextAttemptAt: nextAttemptAt.toISOString(),
      consecutiveFailures: 0,
    })
  } catch (error) {
    return await recordFailure({
      connector,
      source,
      now,
      error: `SYNC FAILED - ${errorText(error)}`,
    })
  }
}

// ─── All connectors ─────────────────────────────────────────────────────────

export interface RunFeedbackSyncAllOptions {
  now?: Date
  force?: boolean
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxBytes?: number
  sleep?: (ms: number) => Promise<void>
}

/**
 * Cron runner: live non-demo venues, enabled connectors, due unless force,
 * sequential (one upstream request per connector per run). One connector
 * failing never stops the rest.
 */
export async function runFeedbackSyncAll(
  options: RunFeedbackSyncAllOptions = {},
): Promise<FeedbackConnectorSyncResult[]> {
  const now = options.now ?? new Date()
  const venues = await prisma.venue.findMany({
    where: { isActive: true, isDemo: false, deletedAt: null },
    select: { id: true },
  })
  if (venues.length === 0) return []

  const connectors = (await prisma.feedbackConnector.findMany({
    where: {
      venueId: { in: venues.map((venue) => venue.id) },
      isEnabled: true,
      deletedAt: null,
      source: { in: [...CONNECTOR_SOURCES] },
    },
    select: {
      id: true,
      venueId: true,
      source: true,
      isEnabled: true,
      lastAttemptAt: true,
      lastSyncAt: true,
      nextAttemptAt: true,
      consecutiveFailures: true,
    },
    orderBy: [{ venueId: 'asc' }, { source: 'asc' }],
  })) as Array<Pick<ConnectorRowLike, 'id' | 'venueId' | 'source' | 'isEnabled' | 'lastAttemptAt' | 'lastSyncAt' | 'nextAttemptAt' | 'consecutiveFailures'>>

  const results: FeedbackConnectorSyncResult[] = []
  for (const connector of connectors) {
    if (!isConnectorSource(connector.source)) continue
    const source = connector.source
    if (!options.force && !isConnectorDue(connector, now)) {
      results.push({
        connectorId: connector.id,
        venueId: connector.venueId,
        source,
        status: 'SKIPPED',
        reason: 'NOT DUE',
        fetched: 0,
        created: 0,
        skipped: 0,
        warnings: 0,
        lastAttemptAt: isoOf(connector.lastAttemptAt),
        lastSyncAt: isoOf(connector.lastSyncAt),
        nextAttemptAt: isoOf(connector.nextAttemptAt),
        consecutiveFailures: connector.consecutiveFailures,
      })
      continue
    }
    try {
      results.push(
        await syncFeedbackConnector({
          connectorId: connector.id,
          now,
          force: options.force,
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs,
          maxBytes: options.maxBytes,
          sleep: options.sleep,
        }),
      )
    } catch (error) {
      results.push({
        connectorId: connector.id,
        venueId: connector.venueId,
        source,
        status: 'ERROR',
        error: capError(errorText(error)),
        fetched: 0,
        created: 0,
        skipped: 0,
        warnings: 0,
        lastAttemptAt: isoOf(connector.lastAttemptAt),
        lastSyncAt: isoOf(connector.lastSyncAt),
        nextAttemptAt: isoOf(connector.nextAttemptAt),
        consecutiveFailures: connector.consecutiveFailures,
      })
    }
  }
  return results
}
