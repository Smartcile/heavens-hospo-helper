// Server half of the Google Business Profile reviews integration (#617):
// OAuth token exchange/refresh/revoke, the budgeted + paced Google HTTP
// wrapper, account/location listing and incremental newest-first review
// paging. Prisma/network — never import from a client component.
//
// Security / budget guardrails:
//  - Every server-side Google HTTP request (token exchange/refresh, revoke,
//    accounts/locations, every reviews page) first reserves 1 request against
//    the per-venue UTC day + month counters on FeedbackConnector. A cap hit
//    makes ZERO further HTTP calls and returns a BUDGET failure.
//  - Requests are sequential and paced ~1s apart (injectable sleep for tests).
//  - Tokens are encrypted envelopes; plaintext tokens are never logged or
//    returned in error strings/SyncLog detail.
//  - Google error bodies are summarised (status + safe OAuth error code only).

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { prisma, type Prisma } from '@hospo-ops/db'
import { logSync } from '@/lib/sync-log'
import { decryptSecret, encryptSecret } from '@/lib/secret-encryption.server'
import {
  nextAttemptAfterFailure,
  parseRetryAfterMs,
  type ConnectorSyncCounts,
} from '@/lib/feedback-connectors'
import type { FeedbackAdapterErrorCode } from '@/lib/feedback-adapter'
import { feedbackDayKey } from '@/lib/feedback'
import {
  GOOGLE_ACCOUNTS_MAX_PAGES,
  GOOGLE_API_MAX_BYTES,
  GOOGLE_API_REQUEST_SPACING_MS,
  GOOGLE_API_REQUEST_TIMEOUT_MS,
  GOOGLE_LOCATIONS_MAX_PAGES,
  GOOGLE_OAUTH_REVOKE_URL,
  GOOGLE_OAUTH_TOKEN_URL,
  GOOGLE_REVIEWS_MAX_PAGES,
  classifyGoogleApiHttpStatus,
  effectiveGoogleBudget,
  entryIsBeforeGoogleSyncFromDate,
  entryKeysForStop,
  evaluateGoogleBudget,
  googleAccountsApiUrl,
  googleLocationsApiUrl,
  googleOAuthConfig,
  googleReviewsApiUrl,
  googleReviewsDailyLimit,
  googleReviewsMonthlyLimit,
  googleBudgetWindows,
  googleScopeIncludesBusinessManage,
  parseGoogleAccounts,
  parseGoogleLocations,
  parseGoogleNextPageToken,
  parseGoogleResourceId,
  parseGoogleReviewsPage,
  shouldStopGooglePaging,
  type GoogleAccountOption,
  type GoogleApiFailure,
  type GoogleApiReviewEntry,
  type GoogleBudgetBlock,
  type GoogleBudgetFields,
  type GoogleEnv,
  type GoogleLocationOption,
  type GoogleOAuthConfig,
  type GoogleReviewsPage,
} from '@/lib/feedback-google-api'

export const GOOGLE_OAUTH_NONCE_COOKIE = 'hospo_google_oauth_nonce'
export const GOOGLE_OAUTH_STATE_TTL_MS = 10 * 60 * 1000
export const GOOGLE_TOKEN_EXPIRY_SKEW_MS = 60 * 1000
export const GOOGLE_API_MAX_ERROR_CHARS = 500
const GOOGLE_API_USER_AGENT =
  'HospoOpsFeedbackSync/1.0 (+https://github.com/Smartcile/heavens-hospo-helper; google-reviews-api)'

// ─── Failure shape / helpers ────────────────────────────────────────────────

export interface GoogleApiFetchFailure extends GoogleApiFailure {
  ok: false
  status?: number
  oauthError?: string | null
}

export interface GoogleRuntime {
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
  maxBytes?: number
  env?: GoogleEnv
  dailyLimit?: number
  monthlyLimit?: number
}

export interface GooglePacingState {
  requests: number
}

export function createGooglePacingState(): GooglePacingState {
  return { requests: 0 }
}

function capError(message: string): string {
  const text = String(message ?? '').replace(/\s+/g, ' ').trim()
  return (text || 'GOOGLE API REQUEST FAILED').slice(0, GOOGLE_API_MAX_ERROR_CHARS)
}

function failure(
  code: FeedbackAdapterErrorCode,
  error: string,
  extra: Partial<Omit<GoogleApiFetchFailure, 'ok' | 'code' | 'error'>> = {},
): GoogleApiFetchFailure {
  return { ok: false, code, error: capError(error), ...extra }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// ─── Request budget (atomic UTC day/month reservation) ──────────────────────

export interface GoogleBudgetUsage {
  dayKey: string
  monthKey: string
  dayCount: number
  monthCount: number
  dailyRequestLimit: number
  monthlyRequestLimit: number
}

export type ReserveGoogleRequestResult =
  | { ok: true; budget: GoogleBudgetUsage }
  | { ok: false; block: GoogleBudgetBlock }

/**
 * Atomically reserve one Google request against the venue's UTC day + month
 * counters. Counters roll over when their stored window key differs from now.
 * The reservation is consumed even when the subsequent HTTP call fails.
 */
export async function reserveGoogleRequest(args: {
  connectorId: string
  now: Date
  env?: GoogleEnv
  dailyLimit?: number
  monthlyLimit?: number
  maxAttempts?: number
}): Promise<ReserveGoogleRequestResult> {
  const env = args.env ?? process.env
  const dailyLimit = args.dailyLimit ?? googleReviewsDailyLimit(env)
  const monthlyLimit = args.monthlyLimit ?? googleReviewsMonthlyLimit(env)
  const maxAttempts = Math.max(1, args.maxAttempts ?? 5)

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const row = await prisma.feedbackConnector.findUnique({
      where: { id: args.connectorId },
      select: {
        id: true,
        googleRequestDayKey: true,
        googleRequestDayCount: true,
        googleRequestMonthKey: true,
        googleRequestMonthCount: true,
      },
    })
    if (!row) throw new Error('FEEDBACK CONNECTOR NOT FOUND')

    const evaluation = evaluateGoogleBudget({
      fields: row as GoogleBudgetFields,
      now: args.now,
      dailyLimit,
      monthlyLimit,
    })
    if (!evaluation.allowed && evaluation.block) {
      return { ok: false, block: evaluation.block }
    }

    const nextDayCount = evaluation.dayCount + 1
    const nextMonthCount = evaluation.monthCount + 1
    const updated = await prisma.feedbackConnector.updateMany({
      where: {
        id: args.connectorId,
        googleRequestDayKey: (row as GoogleBudgetFields).googleRequestDayKey ?? null,
        googleRequestDayCount: (row as GoogleBudgetFields).googleRequestDayCount ?? 0,
        googleRequestMonthKey: (row as GoogleBudgetFields).googleRequestMonthKey ?? null,
        googleRequestMonthCount: (row as GoogleBudgetFields).googleRequestMonthCount ?? 0,
      },
      data: {
        googleRequestDayKey: evaluation.dayKey,
        googleRequestDayCount: nextDayCount,
        googleRequestMonthKey: evaluation.monthKey,
        googleRequestMonthCount: nextMonthCount,
      },
    })
    if (updated.count === 1) {
      return {
        ok: true,
        budget: {
          dayKey: evaluation.dayKey,
          monthKey: evaluation.monthKey,
          dayCount: nextDayCount,
          monthCount: nextMonthCount,
          dailyRequestLimit: dailyLimit,
          monthlyRequestLimit: monthlyLimit,
        },
      }
    }
  }
  // CAS retries exhausted (overlapping manual/cron calls): return a
  // structured budget failure so callers stop cleanly instead of throwing.
  const latest = await prisma.feedbackConnector.findUnique({
    where: { id: args.connectorId },
    select: {
      id: true,
      googleRequestDayKey: true,
      googleRequestDayCount: true,
      googleRequestMonthKey: true,
      googleRequestMonthCount: true,
    },
  })
  if (latest) {
    const latestEval = evaluateGoogleBudget({
      fields: latest as GoogleBudgetFields,
      now: args.now,
      dailyLimit,
      monthlyLimit,
    })
    if (!latestEval.allowed && latestEval.block) {
      return { ok: false, block: latestEval.block }
    }
    const { dayKey } = googleBudgetWindows(args.now)
    return {
      ok: false,
      block: {
        scope: 'DAILY',
        windowKey: dayKey,
        used: latestEval.dayCount,
        limit: dailyLimit,
        nextWindowStart: new Date(args.now.getTime() + 60_000),
        error: `REQUEST LIMIT REACHED - GOOGLE API BUDGET RESERVATION BUSY (${latestEval.dayCount}/${dailyLimit})`,
      },
    }
  }
  const { dayKey } = googleBudgetWindows(args.now)
  return {
    ok: false,
    block: {
      scope: 'DAILY',
      windowKey: dayKey,
      used: 0,
      limit: dailyLimit,
      nextWindowStart: new Date(args.now.getTime() + 60_000),
      error: `REQUEST LIMIT REACHED - GOOGLE API BUDGET RESERVATION BUSY (0/${dailyLimit})`,
    },
  }
}

// ─── Bounded fetch wrapper ──────────────────────────────────────────────────

export type GoogleApiFetchResult =
  | { ok: true; status: number; text: string; budget: GoogleBudgetUsage }
  | GoogleApiFetchFailure

type ReadBodyResult =
  | { ok: true; text: string }
  | { ok: false; reason: 'too_large' | 'aborted' | 'read_error' }

async function readBodyTextCapped(
  res: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<ReadBodyResult> {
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
            return { ok: false, reason: 'too_large' }
          }
          text += decoder.decode(value, { stream: true })
        }
      }
      text += decoder.decode()
      return { ok: true, text }
    } catch (error) {
      const name = error && typeof error === 'object' ? (error as { name?: string }).name : ''
      if (name === 'AbortError' || signal?.aborted) return { ok: false, reason: 'aborted' }
      return { ok: false, reason: 'read_error' }
    }
  }
  try {
    const text = await res.text()
    const bytes = new TextEncoder().encode(text).byteLength
    if (bytes > maxBytes) return { ok: false, reason: 'too_large' }
    return { ok: true, text }
  } catch (error) {
    const name = error && typeof error === 'object' ? (error as { name?: string }).name : ''
    if (name === 'AbortError' || signal?.aborted) return { ok: false, reason: 'aborted' }
    return { ok: false, reason: 'read_error' }
  }
}

async function discardResponseBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel?.()
  } catch {
    // Ignore body cancel errors — the response is being discarded anyway.
  }
}

function extractOAuthErrorCode(text: string): string | null {
  if (!text) return null
  try {
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const error = (parsed as Record<string, unknown>).error
    if (typeof error === 'string' && /^[a-z_]{2,64}$/i.test(error.trim())) {
      return error.trim().toLowerCase()
    }
  } catch {
    // Not JSON — do not dump the body.
  }
  return null
}

export function parseJsonText(
  text: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false, error: 'GOOGLE API RESPONSE WAS NOT VALID JSON' }
  }
}

/**
 * Budgeted, paced, bounded Google HTTP request. Reserves budget BEFORE any
 * HTTP call (blocked → zero fetch), sleeps ~1s between sequential requests,
 * never follows redirects and never dumps response bodies.
 */
export async function googleApiFetch(args: {
  connectorId: string
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  now: Date
  runtime?: GoogleRuntime
  pacing: GooglePacingState
}): Promise<GoogleApiFetchResult> {
  const runtime = args.runtime ?? {}
  const reserved = await reserveGoogleRequest({
    connectorId: args.connectorId,
    now: args.now,
    env: runtime.env,
    dailyLimit: runtime.dailyLimit,
    monthlyLimit: runtime.monthlyLimit,
  })
  if (!reserved.ok) {
    return failure('BUDGET', reserved.block.error, { budget: reserved.block })
  }

  const fetchImpl = runtime.fetchImpl ?? fetch
  const sleep = runtime.sleep ?? defaultSleep
  const timeoutMs = runtime.timeoutMs ?? GOOGLE_API_REQUEST_TIMEOUT_MS
  const maxBytes = runtime.maxBytes ?? GOOGLE_API_MAX_BYTES

  if (args.pacing.requests > 0) {
    await sleep(GOOGLE_API_REQUEST_SPACING_MS)
  }
  args.pacing.requests += 1

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    let res: Response
    try {
      res = await fetchImpl(args.url, {
        method: args.method ?? 'GET',
        redirect: 'manual',
        cache: 'no-store',
        headers: {
          'User-Agent': GOOGLE_API_USER_AGENT,
          ...(args.headers ?? {}),
        },
        body: args.body,
        signal: controller.signal,
      })
    } catch (error) {
      const name = error && typeof error === 'object' ? (error as { name?: string }).name : ''
      if (name === 'AbortError' || controller.signal.aborted) {
        return failure('TIMEOUT', 'TIMEOUT - GOOGLE API DID NOT RESPOND IN TIME')
      }
      const message = error instanceof Error ? error.message : String(error)
      return failure('NETWORK', `NETWORK - GOOGLE API REQUEST FAILED (${message})`)
    }

    const status = typeof res.status === 'number' ? res.status : 0
    if (status >= 300 && status < 400) {
      await discardResponseBody(res)
      const classified = classifyGoogleApiHttpStatus(status)
      return failure(classified.code ?? 'REDIRECT', classified.error ?? 'REDIRECT - GOOGLE API REDIRECTS ARE NOT FOLLOWED', {
        status,
      })
    }

    if (status < 200 || status >= 300) {
      let rawError = ''
      try {
        const read = await readBodyTextCapped(res, 4096)
        if (read.ok) rawError = read.text
      } catch {
        // Ignore body read errors on failures.
      }
      await discardResponseBody(res)
      const oauthError = extractOAuthErrorCode(rawError)
      if (status === 429) {
        const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('retry-after'), args.now)
        return failure('HTTP', 'HTTP 429 - RATE LIMITED BY SOURCE', {
          status,
          retryAfterMs,
          oauthError,
        })
      }
      const classified = classifyGoogleApiHttpStatus(status)
      const result = failure(classified.code ?? 'HTTP', classified.error ?? `HTTP ${status} - GOOGLE API REQUEST FAILED`, {
        status,
        oauthError,
      })
      if (classified.needsReconnect) result.needsReconnect = true
      return result
    }

    const contentLength = Number(res.headers?.get?.('content-length') ?? '')
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await discardResponseBody(res)
      return failure('TOO_LARGE', 'TOO_LARGE - GOOGLE API RESPONSE EXCEEDS THE SIZE LIMIT')
    }
    const read = await readBodyTextCapped(res, maxBytes, controller.signal)
    if (!read.ok) {
      await discardResponseBody(res)
      if (read.reason === 'too_large') {
        return failure('TOO_LARGE', 'TOO_LARGE - GOOGLE API RESPONSE EXCEEDS THE SIZE LIMIT')
      }
      if (read.reason === 'aborted') {
        return failure('TIMEOUT', 'TIMEOUT - GOOGLE API DID NOT RESPOND IN TIME')
      }
      return failure('NETWORK', 'NETWORK - GOOGLE API RESPONSE READ FAILED')
    }
    return { ok: true, status, text: read.text, budget: reserved.budget }
  } finally {
    clearTimeout(timer)
  }
}

// ─── OAuth state signing ────────────────────────────────────────────────────

export interface GoogleOAuthStatePayload {
  v: 1
  venueId: string
  userId: string
  nonce: string
  exp: number
}

function stateSecret(env: GoogleEnv = process.env): string {
  const secret = env.NEXTAUTH_SECRET?.trim()
  if (!secret) {
    throw new Error('NEXTAUTH_SECRET is required to sign Google OAuth state')
  }
  return secret
}

function signStatePayload(encoded: string, secret: string): string {
  return createHmac('sha256', secret).update(encoded, 'utf8').digest('base64url')
}

export function createGoogleOAuthNonce(): string {
  return randomBytes(24).toString('base64url')
}

export function signGoogleOAuthState(args: {
  venueId: string
  userId: string
  nonce: string
  now: Date
  ttlMs?: number
  env?: GoogleEnv
}): string {
  const payload: GoogleOAuthStatePayload = {
    v: 1,
    venueId: args.venueId,
    userId: args.userId,
    nonce: args.nonce,
    exp: args.now.getTime() + (args.ttlMs ?? GOOGLE_OAUTH_STATE_TTL_MS),
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signature = signStatePayload(encoded, stateSecret(args.env))
  return `${encoded}.${signature}`
}

export type GoogleOAuthStateVerifyResult =
  | { ok: true; payload: GoogleOAuthStatePayload }
  | { ok: false; reason: 'missing' | 'malformed' | 'bad_signature' | 'expired' }

export function verifyGoogleOAuthState(
  state: string | null | undefined,
  now: Date,
  env: GoogleEnv = process.env,
): GoogleOAuthStateVerifyResult {
  if (!state || typeof state !== 'string') return { ok: false, reason: 'missing' }
  const parts = state.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' }
  const expected = Buffer.from(signStatePayload(parts[0], stateSecret(env)), 'utf8')
  let provided: Buffer
  try {
    provided = Buffer.from(parts[1], 'utf8')
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { ok: false, reason: 'bad_signature' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as unknown
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'malformed' }
  }
  const record = parsed as Record<string, unknown>
  if (
    record.v !== 1 ||
    typeof record.venueId !== 'string' ||
    !record.venueId ||
    typeof record.userId !== 'string' ||
    !record.userId ||
    typeof record.nonce !== 'string' ||
    !record.nonce ||
    typeof record.exp !== 'number' ||
    !Number.isFinite(record.exp)
  ) {
    return { ok: false, reason: 'malformed' }
  }
  if (record.exp <= now.getTime()) return { ok: false, reason: 'expired' }
  return {
    ok: true,
    payload: {
      v: 1,
      venueId: record.venueId,
      userId: record.userId,
      nonce: record.nonce,
      exp: record.exp,
    },
  }
}

// ─── OAuth tokens ───────────────────────────────────────────────────────────

export interface GoogleTokenSet {
  accessToken: string
  refreshToken: string | null
  expiresInSeconds: number
  scope: string | null
  tokenType: string | null
}

async function requestGoogleTokens(args: {
  connectorId: string
  form: URLSearchParams
  now: Date
  runtime: GoogleRuntime
  pacing: GooglePacingState
  requireScope: boolean
  clientId: string
  clientSecret: string
}): Promise<{ ok: true; tokens: GoogleTokenSet } | { ok: false; failure: GoogleApiFetchFailure }> {
  const result = await googleApiFetch({
    connectorId: args.connectorId,
    url: GOOGLE_OAUTH_TOKEN_URL,
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: args.form.toString(),
    now: args.now,
    runtime: args.runtime,
    pacing: args.pacing,
  })
  if (!result.ok) {
    if (result.code === 'BUDGET') return { ok: false, failure: result }
    // 429/5xx/network/timeouts stay retryable failures with their Retry-After
    // intact; only 400/401 or explicit OAuth grant errors mean reconnect.
    if (
      result.status === 429 ||
      (typeof result.status === 'number' && result.status >= 500) ||
      result.code === 'TIMEOUT' ||
      result.code === 'NETWORK' ||
      result.code === 'TOO_LARGE' ||
      result.code === 'REDIRECT' ||
      result.code === 'PARSE'
    ) {
      return { ok: false, failure: result }
    }
    const oauthError = result.oauthError ?? null
    if (oauthError === 'invalid_client') {
      return {
        ok: false,
        failure: failure('CONFIG', 'GOOGLE OAUTH CLIENT CREDENTIALS REJECTED', {
          status: result.status,
          oauthError,
        }),
      }
    }
    if (
      result.status === 400 ||
      result.status === 401 ||
      oauthError === 'invalid_grant' ||
      result.code === 'AUTH'
    ) {
      return {
        ok: false,
        failure: failure(
          'AUTH',
          oauthError
            ? `NOT AUTHORISED - RECONNECT GOOGLE (${oauthError})`
            : 'NOT AUTHORISED - RECONNECT GOOGLE',
          { status: result.status, oauthError, needsReconnect: true },
        ),
      }
    }
    return { ok: false, failure: result }
  }
  const parsed = parseJsonText(result.text)
  if (!parsed.ok) return { ok: false, failure: failure('PARSE', parsed.error) }
  const body = parsed.value
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, failure: failure('PARSE', 'GOOGLE TOKEN RESPONSE WAS NOT AN OBJECT') }
  }
  const record = body as Record<string, unknown>
  const accessToken = typeof record.access_token === 'string' ? record.access_token.trim() : ''
  if (!accessToken) {
    return { ok: false, failure: failure('AUTH', 'GOOGLE TOKEN RESPONSE MISSING ACCESS TOKEN', { needsReconnect: true }) }
  }
  const scope = typeof record.scope === 'string' ? record.scope : null
  if (args.requireScope && !googleScopeIncludesBusinessManage(scope)) {
    return {
      ok: false,
      failure: failure(
        'AUTH',
        'GOOGLE AUTHORISATION DID NOT GRANT business.manage - RECONNECT GOOGLE',
        { needsReconnect: true },
      ),
    }
  }
  if (!args.requireScope && scope && !googleScopeIncludesBusinessManage(scope)) {
    return {
      ok: false,
      failure: failure(
        'AUTH',
        'GOOGLE AUTHORISATION DID NOT GRANT business.manage - RECONNECT GOOGLE',
        { needsReconnect: true },
      ),
    }
  }
  const expiresRaw = Number(record.expires_in)
  const expiresInSeconds =
    Number.isFinite(expiresRaw) && expiresRaw > 0 ? Math.floor(expiresRaw) : 3600
  const refreshToken =
    typeof record.refresh_token === 'string' && record.refresh_token.trim()
      ? record.refresh_token.trim()
      : null
  const tokenType = typeof record.token_type === 'string' ? record.token_type : null
  return {
    ok: true,
    tokens: { accessToken, refreshToken, expiresInSeconds, scope, tokenType },
  }
}

export async function exchangeGoogleAuthCode(args: {
  connectorId: string
  code: string
  config: GoogleOAuthConfig
  now: Date
  runtime?: GoogleRuntime
  pacing?: GooglePacingState
}): Promise<{ ok: true; tokens: GoogleTokenSet } | { ok: false; failure: GoogleApiFetchFailure }> {
  const runtime = args.runtime ?? {}
  const pacing = args.pacing ?? createGooglePacingState()
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: args.code,
    client_id: args.config.clientId,
    client_secret: args.config.clientSecret,
    redirect_uri: args.config.redirectUri,
  })
  return requestGoogleTokens({
    connectorId: args.connectorId,
    form,
    now: args.now,
    runtime,
    pacing,
    requireScope: true,
    clientId: args.config.clientId,
    clientSecret: args.config.clientSecret,
  })
}

export async function storeGoogleTokens(
  connectorId: string,
  tokens: GoogleTokenSet,
  now: Date,
): Promise<void> {
  const data: Record<string, unknown> = {
    googleAccessToken: encryptSecret(tokens.accessToken),
    googleTokenExpiresAt: new Date(now.getTime() + tokens.expiresInSeconds * 1000),
  }
  if (tokens.refreshToken) data.googleRefreshToken = encryptSecret(tokens.refreshToken)
  await prisma.feedbackConnector.update({ where: { id: connectorId }, data })
}

export interface GoogleTokenRowLike {
  id: string
  googleAccessToken?: string | null
  googleRefreshToken?: string | null
  googleTokenExpiresAt?: Date | string | null
}

export function hasDecryptableGoogleToken(
  row: Pick<GoogleTokenRowLike, 'googleAccessToken' | 'googleRefreshToken'>,
): boolean {
  return Boolean(decryptSecret(row.googleAccessToken) || decryptSecret(row.googleRefreshToken))
}

export type EnsureGoogleAccessTokenResult =
  | { ok: true; accessToken: string; refreshed: boolean }
  | { ok: false; failure: GoogleApiFetchFailure }

/**
 * Return a usable access token, refreshing once with the encrypted refresh
 * token when the cached access token is missing/expired/near expiry (or when
 * `forceRefresh` is set after a 401). Refresh failure (`invalid_grant`/401)
 * returns an AUTH failure for the caller to record as NEEDS RECONNECT/backoff.
 */
export async function ensureGoogleAccessToken(args: {
  row: GoogleTokenRowLike
  now: Date
  runtime?: GoogleRuntime
  pacing?: GooglePacingState
  forceRefresh?: boolean
}): Promise<EnsureGoogleAccessTokenResult> {
  const runtime = args.runtime ?? {}
  const pacing = args.pacing ?? createGooglePacingState()
  const access = decryptSecret(args.row.googleAccessToken)
  const refresh = decryptSecret(args.row.googleRefreshToken)
  const expiryRaw = args.row.googleTokenExpiresAt
  const expiry =
    expiryRaw == null
      ? null
      : expiryRaw instanceof Date
        ? expiryRaw
        : new Date(expiryRaw)
  const expiresSoon =
    !expiry ||
    Number.isNaN(expiry.getTime()) ||
    expiry.getTime() <= args.now.getTime() + GOOGLE_TOKEN_EXPIRY_SKEW_MS

  if (!args.forceRefresh && access && !expiresSoon) {
    return { ok: true, accessToken: access, refreshed: false }
  }
  if (!refresh) {
    return {
      ok: false,
      failure: failure('AUTH', 'NOT AUTHORISED - RECONNECT GOOGLE', { needsReconnect: true }),
    }
  }
  const config = googleOAuthConfig(runtime.env ?? process.env)
  if (!config) {
    return {
      ok: false,
      failure: failure('CONFIG', 'GOOGLE OAUTH CLIENT IS NOT CONFIGURED'),
    }
  }
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refresh,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  })
  const result = await requestGoogleTokens({
    connectorId: args.row.id,
    form,
    now: args.now,
    runtime,
    pacing,
    requireScope: false,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
  })
  if (!result.ok) return { ok: false, failure: result.failure }
  await storeGoogleTokens(args.row.id, result.tokens, args.now)
  return { ok: true, accessToken: result.tokens.accessToken, refreshed: true }
}

export async function revokeGoogleToken(args: {
  connectorId: string
  token: string
  now: Date
  runtime?: GoogleRuntime
  pacing?: GooglePacingState
}): Promise<{ ok: true } | { ok: false; failure: GoogleApiFetchFailure }> {
  const runtime = args.runtime ?? {}
  const pacing = args.pacing ?? createGooglePacingState()
  const form = new URLSearchParams({ token: args.token })
  const result = await googleApiFetch({
    connectorId: args.connectorId,
    url: GOOGLE_OAUTH_REVOKE_URL,
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: form.toString(),
    now: args.now,
    runtime,
    pacing,
  })
  if (!result.ok) return { ok: false, failure: result }
  return { ok: true }
}

// ─── Accounts + locations ───────────────────────────────────────────────────

export type GoogleAccountsLocationsResult =
  | { ok: true; accounts: GoogleAccountOption[]; locations: GoogleLocationOption[] }
  | { ok: false; failure: GoogleApiFetchFailure }

export async function listGoogleAccountsAndLocations(args: {
  row: GoogleTokenRowLike
  now: Date
  runtime?: GoogleRuntime
  pacing?: GooglePacingState
}): Promise<GoogleAccountsLocationsResult> {
  const runtime = args.runtime ?? {}
  const pacing = args.pacing ?? createGooglePacingState()
  const tokenState = await ensureGoogleAccessToken({
    row: args.row,
    now: args.now,
    runtime,
    pacing,
  })
  if (!tokenState.ok) return { ok: false, failure: tokenState.failure }
  let accessToken = tokenState.accessToken
  let refreshedOn401 = false

  const fetchJson = async (
    url: string,
  ): Promise<{ ok: true; value: unknown } | { ok: false; failure: GoogleApiFetchFailure }> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await googleApiFetch({
        connectorId: args.row.id,
        url,
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        now: args.now,
        runtime,
        pacing,
      })
      if (!result.ok) {
        if (result.code === 'AUTH' && !refreshedOn401) {
          refreshedOn401 = true
          const refreshed = await ensureGoogleAccessToken({
            row: args.row,
            now: args.now,
            runtime,
            pacing,
            forceRefresh: true,
          })
          if (!refreshed.ok) return { ok: false, failure: refreshed.failure }
          accessToken = refreshed.accessToken
          continue
        }
        return { ok: false, failure: result }
      }
      const parsed = parseJsonText(result.text)
      if (!parsed.ok) return { ok: false, failure: failure('PARSE', parsed.error) }
      return { ok: true, value: parsed.value }
    }
    return {
      ok: false,
      failure: failure('AUTH', 'NOT AUTHORISED - RECONNECT GOOGLE', { needsReconnect: true }),
    }
  }

  const accounts: GoogleAccountOption[] = []
  const seenAccounts = new Set<string>()
  let accountToken: string | null = null
  for (let page = 0; page < GOOGLE_ACCOUNTS_MAX_PAGES; page += 1) {
    const fetched = await fetchJson(googleAccountsApiUrl(accountToken))
    if (!fetched.ok) return { ok: false, failure: fetched.failure }
    for (const account of parseGoogleAccounts(fetched.value)) {
      if (seenAccounts.has(account.accountId)) continue
      seenAccounts.add(account.accountId)
      accounts.push(account)
    }
    accountToken = parseGoogleNextPageToken(fetched.value)
    if (!accountToken) break
  }

  const locations: GoogleLocationOption[] = []
  const seenLocations = new Set<string>()
  for (const account of accounts) {
    let locationToken: string | null = null
    for (let page = 0; page < GOOGLE_LOCATIONS_MAX_PAGES; page += 1) {
      const fetched = await fetchJson(googleLocationsApiUrl(account.accountId, locationToken))
      if (!fetched.ok) return { ok: false, failure: fetched.failure }
      for (const location of parseGoogleLocations(
        fetched.value,
        account.accountId,
        account.accountName,
      )) {
        const key = `${location.accountId}:${location.locationId}`
        if (seenLocations.has(key)) continue
        seenLocations.add(key)
        locations.push(location)
      }
      locationToken = parseGoogleNextPageToken(fetched.value)
      if (!locationToken) break
    }
  }

  return { ok: true, accounts, locations }
}

// ─── Incremental review paging ──────────────────────────────────────────────

export interface GoogleBackfillCursorState {
  pageToken: string | null
  skip: number
  stopAfterPage: boolean
}

export function googleBackfillCursorActive(
  cursor: GoogleBackfillCursorState | null | undefined,
): boolean {
  if (!cursor) return false
  return cursor.pageToken !== null || cursor.skip > 0 || cursor.stopAfterPage
}

export function googleBackfillCursorData(
  cursor: GoogleBackfillCursorState | null | undefined,
): {
  googleBackfillPageToken: string | null
  googleBackfillSkip: number
  googleBackfillStopAfterPage: boolean
} {
  return {
    googleBackfillPageToken: cursor?.pageToken ?? null,
    googleBackfillSkip: Math.max(0, Math.floor(cursor?.skip ?? 0)),
    googleBackfillStopAfterPage: cursor?.stopAfterPage === true,
  }
}

export interface GoogleIncrementalSyncRow extends GoogleTokenRowLike {
  googleAccountId?: string | null
  googleLocationId?: string | null
  googleSyncFromDate?: Date | string | null
  googleBackfillPageToken?: string | null
  googleBackfillSkip?: number | null
  googleBackfillStopAfterPage?: boolean | null
}

export interface GooglePageProcessContext {
  entries: GoogleApiReviewEntry[]
  startIndex: number
  syncFromDateKey: string | null
}

export interface GooglePageProcessResult {
  /** Raw index of the first new review deferred because the created cap hit. */
  capHitIndex: number | null
  /** True once the run has consumed its new-review budget. */
  capReached: boolean
}

export type GooglePageProcessor = (
  context: GooglePageProcessContext,
) => Promise<GooglePageProcessResult>

export type GoogleIncrementalSyncResult =
  | {
      ok: true
      cursor: GoogleBackfillCursorState | null
      pagesFetched: number
      rowCapHit: boolean
      warnings: string[]
    }
  | {
      ok: false
      failure: GoogleApiFetchFailure
      cursor: GoogleBackfillCursorState | null
    }

/**
 * Walk reviews.list newest-first with pageSize=50. The caller persists each
 * page through `processPage` and the returned cursor (`pageToken` + raw entry
 * `skip` + `stopAfterPage`) lets the next run resume a backlog after the
 * 100-created cap or a page/request cap. Resumed cursor runs ignore known-id
 * stops until the backlog is exhausted or `googleSyncFromDate` is reached,
 * then clear the cursor and return to normal newest-first incremental sync.
 */
export async function syncGoogleApiIncremental(args: {
  row: GoogleIncrementalSyncRow
  existingKeys: ReadonlySet<string>
  now: Date
  runtime?: GoogleRuntime
  pacing?: GooglePacingState
  processPage: GooglePageProcessor
}): Promise<GoogleIncrementalSyncResult> {
  const runtime = args.runtime ?? {}
  const pacing = args.pacing ?? createGooglePacingState()
  const initialCursor: GoogleBackfillCursorState = {
    pageToken: args.row.googleBackfillPageToken ?? null,
    skip: Math.max(0, Math.floor(args.row.googleBackfillSkip ?? 0)),
    stopAfterPage: args.row.googleBackfillStopAfterPage === true,
  }
  const backlogAtStart = googleBackfillCursorActive(initialCursor)
  const accountId = parseGoogleResourceId(args.row.googleAccountId, 'accounts')
  const locationId = parseGoogleResourceId(args.row.googleLocationId, 'locations')
  if (!accountId || !locationId) {
    return {
      ok: false,
      failure: failure('CONFIG', 'CONFIG - GOOGLE LOCATION IS NOT MAPPED'),
      cursor: backlogAtStart ? initialCursor : null,
    }
  }
  const tokenState = await ensureGoogleAccessToken({
    row: args.row,
    now: args.now,
    runtime,
    pacing,
  })
  if (!tokenState.ok) {
    return {
      ok: false,
      failure: tokenState.failure,
      cursor: backlogAtStart ? initialCursor : null,
    }
  }
  let accessToken = tokenState.accessToken
  let refreshedOn401 = false

  const syncFromDateKey = args.row.googleSyncFromDate
    ? feedbackDayKey(args.row.googleSyncFromDate) || null
    : null
  const seenEntryKeys = new Set<string>()
  const warnings: string[] = []
  let pagesFetched = 0
  let rowCapHit = false
  let requestPageToken: string | null = backlogAtStart ? initialCursor.pageToken : null
  let requestSkip = backlogAtStart ? initialCursor.skip : 0
  let stopAfterPageMode = backlogAtStart ? initialCursor.stopAfterPage : false

  const failureCursorForCurrentPage = (): GoogleBackfillCursorState | null => {
    if (
      backlogAtStart ||
      pagesFetched > 0 ||
      requestSkip > 0 ||
      requestPageToken !== null ||
      stopAfterPageMode
    ) {
      return {
        pageToken: requestPageToken,
        skip: requestSkip,
        stopAfterPage: stopAfterPageMode,
      }
    }
    return null
  }

  while (pagesFetched < GOOGLE_REVIEWS_MAX_PAGES) {
    const url = googleReviewsApiUrl({ accountId, locationId, pageToken: requestPageToken })
    let result = await googleApiFetch({
      connectorId: args.row.id,
      url,
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      now: args.now,
      runtime,
      pacing,
    })
    if (!result.ok && result.code === 'AUTH' && !refreshedOn401) {
      refreshedOn401 = true
      const refreshed = await ensureGoogleAccessToken({
        row: args.row,
        now: args.now,
        runtime,
        pacing,
        forceRefresh: true,
      })
      if (!refreshed.ok) {
        return {
          ok: false,
          failure: refreshed.failure,
          cursor: failureCursorForCurrentPage(),
        }
      }
      accessToken = refreshed.accessToken
      result = await googleApiFetch({
        connectorId: args.row.id,
        url,
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        now: args.now,
        runtime,
        pacing,
      })
    }
    if (!result.ok) {
      return { ok: false, failure: result, cursor: failureCursorForCurrentPage() }
    }

    const parsedJson = parseJsonText(result.text)
    if (!parsedJson.ok) {
      return {
        ok: false,
        failure: failure('PARSE', parsedJson.error),
        cursor: failureCursorForCurrentPage(),
      }
    }
    const parsedPage = parseGoogleReviewsPage(parsedJson.value)
    if (!parsedPage.ok) {
      return {
        ok: false,
        failure: failure('PARSE', parsedPage.error),
        cursor: failureCursorForCurrentPage(),
      }
    }
    const page: GoogleReviewsPage = parsedPage.page
    pagesFetched += 1
    const slice = page.entries.slice(requestSkip)
    const pageBelowCutoff = slice.some((entry) =>
      entryIsBeforeGoogleSyncFromDate(entry, syncFromDateKey),
    )
    const pageStopKnown = !backlogAtStart
      ? shouldStopGooglePaging({
          entries: slice,
          existingKeys: args.existingKeys,
          seenKeys: seenEntryKeys,
          syncFromDateKey,
        })
      : false
    const stopAfterThisPage =
      stopAfterPageMode || pageStopKnown || pageBelowCutoff || slice.length === 0

    const processResult = await args.processPage({
      entries: page.entries,
      startIndex: requestSkip,
      syncFromDateKey,
    })
    for (const entry of page.entries.slice(requestSkip)) {
      for (const key of entryKeysForStop(entry)) seenEntryKeys.add(key)
    }

    if (processResult.capHitIndex !== null) {
      rowCapHit = true
      return {
        ok: true,
        cursor: {
          pageToken: requestPageToken,
          skip: processResult.capHitIndex,
          stopAfterPage: stopAfterThisPage,
        },
        pagesFetched,
        rowCapHit,
        warnings,
      }
    }
    if (stopAfterThisPage) {
      return { ok: true, cursor: null, pagesFetched, rowCapHit, warnings }
    }
    const next = page.nextPageToken
    if (!next) {
      return { ok: true, cursor: null, pagesFetched, rowCapHit, warnings }
    }
    if (pagesFetched >= GOOGLE_REVIEWS_MAX_PAGES) {
      warnings.push(
        `PAGE CAP - ONLY THE FIRST ${GOOGLE_REVIEWS_MAX_PAGES} REVIEW PAGES WERE FETCHED; REMAINING REVIEWS RESUME ON THE NEXT RUN`,
      )
      return {
        ok: true,
        cursor: { pageToken: next, skip: 0, stopAfterPage: false },
        pagesFetched,
        rowCapHit: rowCapHit || processResult.capReached,
        warnings,
      }
    }
    if (processResult.capReached) {
      rowCapHit = true
      return {
        ok: true,
        cursor: { pageToken: next, skip: 0, stopAfterPage: false },
        pagesFetched,
        rowCapHit,
        warnings,
      }
    }
    requestPageToken = next
    requestSkip = 0
    stopAfterPageMode = false
  }

  return { ok: true, cursor: null, pagesFetched, rowCapHit, warnings }
}

// ─── Route/engine failure recording ─────────────────────────────────────────

export interface GoogleFailureConnectorLike {
  id: string
  venueId: string
  consecutiveFailures?: number | null
}

export function googleFailureLogDetail(args: {
  connectorId: string
  source?: string
  failure: GoogleApiFetchFailure | GoogleApiFailure
  error: string
  consecutiveFailures: number
  nextAttemptAt: Date
  counts?: ConnectorSyncCounts
}): Record<string, unknown> {
  const counts = args.counts ?? { fetched: 0, created: 0, skipped: 0, warnings: 0 }
  const budget = args.failure.budget
  return {
    connectorId: args.connectorId,
    source: args.source ?? 'GOOGLE',
    errorCode: args.failure.code,
    error: args.error,
    consecutiveFailures: args.consecutiveFailures,
    nextAttemptAt: args.nextAttemptAt.toISOString(),
    ...(args.failure.retryAfterMs != null ? { retryAfterMs: args.failure.retryAfterMs } : {}),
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
  }
}

/** Record a Google route failure (status/backoff/SyncLog) without tokens/PII. */
export async function recordGoogleConnectorFailure(args: {
  connector: GoogleFailureConnectorLike
  now: Date
  failure: GoogleApiFailure
  source?: string
}): Promise<void> {
  const failures = Math.max(0, args.connector.consecutiveFailures ?? 0) + 1
  const nextAttemptAt = args.failure.budget
    ? args.failure.budget.nextWindowStart
    : args.failure.retryAfterMs != null && args.failure.retryAfterMs > 0
      ? new Date(args.now.getTime() + args.failure.retryAfterMs)
      : nextAttemptAfterFailure(failures, args.now)
  const error = capError(args.failure.error)
  const counts: ConnectorSyncCounts = { fetched: 0, created: 0, skipped: 0, warnings: 0 }

  await prisma.feedbackConnector.update({
    where: { id: args.connector.id },
    data: {
      lastAttemptAt: args.now,
      lastStatus: 'ERROR',
      lastError: error,
      lastResult: counts as unknown as Prisma.InputJsonValue,
      consecutiveFailures: failures,
      nextAttemptAt,
    },
  })

  await logSync({
    venueId: args.connector.venueId,
    direction: 'PULL',
    entity: 'FEEDBACK',
    status: 'ERROR',
    externalId: args.source ?? 'GOOGLE',
    message: `${args.source ?? 'GOOGLE'} API FAILED - ${error}`,
    detail: googleFailureLogDetail({
      connectorId: args.connector.id,
      source: args.source ?? 'GOOGLE',
      failure: args.failure,
      error,
      consecutiveFailures: failures,
      nextAttemptAt,
      counts,
    }),
  })
}

// Re-exported for callers/tests that only need the pure helpers from one module.
export {
  effectiveGoogleBudget,
  evaluateGoogleBudget,
  googleReviewsDailyLimit,
  googleReviewsMonthlyLimit,
}
