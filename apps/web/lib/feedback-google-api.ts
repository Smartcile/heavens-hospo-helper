// Pure Google Business Profile API helpers (#617). No Prisma, node crypto or
// server-only imports so the admin panel can share labels/types while the
// server half (`feedback-google-api.server.ts`) owns HTTP, OAuth and budgets.
//
// Endpoint/version constants live ONLY here so the legacy v4.9 Reviews API can
// be swapped for the v1alpha replacement later without touching the DB or UI.

import { buildReview, type FeedbackAdapterErrorCode, type NormalisedReview } from '@/lib/feedback-adapter'
import {
  buildFeedbackIdempotencyKey,
  cleanFeedbackLine,
  feedbackDayKey,
  parseFeedbackDay,
} from '@/lib/feedback'
import { normaliseImportKey } from '@/lib/import/similarity'

// ─── Endpoints / version (isolated) ─────────────────────────────────────────

/** Human label for the current stable API. */
export const GOOGLE_BUSINESS_API_VERSION = 'v4.9'
/** Google My Business API v4 base URL (legacy stable reviews API). */
export const GOOGLE_BUSINESS_API_BASE = 'https://mybusiness.googleapis.com/v4'
export const GOOGLE_OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
export const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const GOOGLE_OAUTH_REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
export const GOOGLE_BUSINESS_SCOPE = 'https://www.googleapis.com/auth/business.manage'
export const GOOGLE_OAUTH_CALLBACK_PATH = '/api/admin/feedback/google/callback'
export const GOOGLE_REVIEWS_PAGE_SIZE = 50
/** Bounded page cap per run as a safety backstop (500 reviews max). */
export const GOOGLE_REVIEWS_MAX_PAGES = 10
/**
 * Newest-first ordering requested from reviews.list. Kept in one constant so a
 * future API version can change or drop it.
 */
export const GOOGLE_REVIEWS_ORDER_BY = 'updateTime desc'
export const GOOGLE_API_REQUEST_SPACING_MS = 1000
export const GOOGLE_API_REQUEST_TIMEOUT_MS = 12_000
export const GOOGLE_API_MAX_BYTES = 2 * 1024 * 1024
export const GOOGLE_LOCATIONS_MAX_PAGES = 3
export const GOOGLE_ACCOUNTS_MAX_PAGES = 3

export function googleAccountsApiUrl(pageToken?: string | null): string {
  const query = new URLSearchParams({ pageSize: '100' })
  if (pageToken) query.set('pageToken', pageToken)
  return `${GOOGLE_BUSINESS_API_BASE}/accounts?${query.toString()}`
}

export function googleLocationsApiUrl(accountId: string, pageToken?: string | null): string {
  const query = new URLSearchParams({ pageSize: '100' })
  if (pageToken) query.set('pageToken', pageToken)
  return `${GOOGLE_BUSINESS_API_BASE}/accounts/${encodeURIComponent(accountId)}/locations?${query.toString()}`
}

export function googleReviewsApiUrl(args: {
  accountId: string
  locationId: string
  pageToken?: string | null
  pageSize?: number
  orderBy?: string
}): string {
  const query = new URLSearchParams({
    pageSize: String(args.pageSize ?? GOOGLE_REVIEWS_PAGE_SIZE),
    orderBy: args.orderBy ?? GOOGLE_REVIEWS_ORDER_BY,
  })
  if (args.pageToken) query.set('pageToken', args.pageToken)
  return `${GOOGLE_BUSINESS_API_BASE}/accounts/${encodeURIComponent(args.accountId)}/locations/${encodeURIComponent(args.locationId)}/reviews?${query.toString()}`
}

// ─── OAuth config / URLs ─────────────────────────────────────────────────────

export type GoogleEnv = Record<string, string | undefined>

export interface GoogleOAuthConfig {
  clientId: string
  clientSecret: string
  redirectUri: string
}

export function googleOAuthRedirectUri(env: GoogleEnv = process.env, fallbackOrigin?: string): string | null {
  const explicit = env.GOOGLE_OAUTH_REDIRECT_URI?.trim()
  if (explicit) return explicit.replace(/\/+$/, '')
  const base = env.APP_URL?.trim() || env.NEXTAUTH_URL?.trim() || fallbackOrigin?.trim() || ''
  if (!base) return null
  return `${base.replace(/\/+$/, '')}${GOOGLE_OAUTH_CALLBACK_PATH}`
}

export function googleOAuthConfig(env: GoogleEnv = process.env, fallbackOrigin?: string): GoogleOAuthConfig | null {
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID?.trim()
  const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim()
  const redirectUri = googleOAuthRedirectUri(env, fallbackOrigin)
  if (!clientId || !clientSecret || !redirectUri) return null
  return { clientId, clientSecret, redirectUri }
}

export function googleOAuthAuthorizeUrl(args: {
  clientId: string
  redirectUri: string
  state: string
}): string {
  const query = new URLSearchParams({
    client_id: args.clientId,
    redirect_uri: args.redirectUri,
    response_type: 'code',
    scope: GOOGLE_BUSINESS_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    state: args.state,
  })
  return `${GOOGLE_OAUTH_AUTH_URL}?${query.toString()}`
}

export function googleScopeIncludesBusinessManage(scope: unknown): boolean {
  if (typeof scope !== 'string') return false
  return scope
    .split(/\s+/)
    .map((entry) => entry.trim())
    .includes(GOOGLE_BUSINESS_SCOPE)
}

// ─── Resource IDs / account & location picker parsing ───────────────────────

/** Strip `accounts/` or `locations/` resource prefixes and require digits. */
export function parseGoogleResourceId(value: unknown, kind: 'accounts' | 'locations'): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const raw = String(value).trim()
  if (!raw) return null
  const pattern =
    kind === 'accounts'
      ? /^(?:accounts\/)?(\d+)$/
      : /^(?:accounts\/\d+\/locations\/|locations\/)?(\d+)$/
  const match = pattern.exec(raw)
  return match ? match[1] : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export interface GoogleAccountOption {
  accountId: string
  accountName: string
}

export interface GoogleLocationOption {
  accountId: string
  accountName: string
  locationId: string
  locationName: string
  address: string
}

export function parseGoogleAccounts(payload: unknown): GoogleAccountOption[] {
  if (!isRecord(payload)) return []
  const rows = Array.isArray(payload.accounts) ? payload.accounts : []
  const out: GoogleAccountOption[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (!isRecord(row)) continue
    const accountId = parseGoogleResourceId(row.name, 'accounts')
    if (!accountId || seen.has(accountId)) continue
    const accountName = cleanFeedbackLine(row.accountName ?? '', 200) || `ACCOUNT ${accountId}`
    seen.add(accountId)
    out.push({ accountId, accountName })
  }
  return out
}

export function parseGoogleNextPageToken(payload: unknown): string | null {
  if (!isRecord(payload)) return null
  const token = payload.nextPageToken
  return typeof token === 'string' && token.trim() ? token.trim() : null
}

export function formatGoogleLocationAddress(address: unknown): string {
  if (typeof address === 'string') return cleanFeedbackLine(address, 300)
  if (!isRecord(address)) return ''
  const lines = Array.isArray(address.addressLines)
    ? address.addressLines.filter((line): line is string => typeof line === 'string').map((line) => line.trim())
    : []
  const parts = [
    ...lines,
    typeof address.locality === 'string' ? address.locality : '',
    typeof address.administrativeArea === 'string' ? address.administrativeArea : '',
    typeof address.postalCode === 'string' ? address.postalCode : '',
  ]
    .map((part) => part.trim())
    .filter(Boolean)
  return cleanFeedbackLine(parts.join(', '), 300)
}

export function parseGoogleLocations(
  payload: unknown,
  accountId: string,
  accountName?: string,
): GoogleLocationOption[] {
  if (!isRecord(payload)) return []
  const rows = Array.isArray(payload.locations) ? payload.locations : []
  const out: GoogleLocationOption[] = []
  const seen = new Set<string>()
  const resolvedAccountName =
    typeof accountName === 'string' && accountName.trim()
      ? cleanFeedbackLine(accountName, 200)
      : `ACCOUNT ${accountId}`
  for (const row of rows) {
    if (!isRecord(row)) continue
    const locationId = parseGoogleResourceId(row.name, 'locations')
    if (!locationId || seen.has(locationId)) continue
    const locationName = cleanFeedbackLine(row.locationName ?? '', 200) || `LOCATION ${locationId}`
    const address = formatGoogleLocationAddress(row.storefrontAddress ?? row.address)
    seen.add(locationId)
    out.push({
      accountId,
      accountName: resolvedAccountName,
      locationId,
      locationName,
      address,
    })
  }
  return out
}

// ─── Review mapping (v4.9 → shared NormalisedReview) ────────────────────────

const GOOGLE_STAR_ENUM: Record<string, number> = {
  ONE: 1,
  TWO: 2,
  THREE: 3,
  FOUR: 4,
  FIVE: 5,
}

/** Map v4.9 `starRating` enum (ONE..FIVE) or a 1–5 integer/number to 1..5. */
export function googleStarRating(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 1 && value <= 5 ? value : null
  }
  if (typeof value === 'string') {
    const raw = value.trim()
    if (!raw) return null
    const upper = raw.toUpperCase()
    if (GOOGLE_STAR_ENUM[upper]) return GOOGLE_STAR_ENUM[upper]
    if (/^[1-5]$/.test(raw)) return Number(raw)
  }
  return null
}

function googleRatingInput(value: unknown): number | string | null {
  if (value == null) return null
  if (typeof value === 'string' && !value.trim()) return null
  const mapped = googleStarRating(value)
  if (mapped != null) return mapped
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim().slice(0, 40)
  return null
}

export interface GoogleApiReviewEntry {
  externalId: string | null
  /** Known/shape key used for incremental stop checks (GOOGLE:ext:<id>). */
  candidateKey: string | null
  review: NormalisedReview | null
  warnings: string[]
  receivedDay: string | null
  rawIndex: number
}

/**
 * Map one v4.9 review into the shared review builder. Rating-only reviews are
 * kept (`body: ''`); only entries with neither a valid rating nor a comment
 * are skipped (with warning), same as CSV/connectors (#618). Reply fields and
 * other write-back data are ignored; the raw audit payload is sanitised.
 */
export function mapGoogleApiReview(raw: unknown, rawIndex = 0): GoogleApiReviewEntry {
  if (!isRecord(raw)) {
    return {
      externalId: null,
      candidateKey: null,
      review: null,
      warnings: [`GOOGLE API REVIEW #${rawIndex + 1} IS NOT AN OBJECT - SKIPPED`],
      receivedDay: null,
      rawIndex,
    }
  }
  const externalId =
    typeof raw.reviewId === 'string' || typeof raw.reviewId === 'number'
      ? cleanFeedbackLine(raw.reviewId, 200) || null
      : null
  const reviewer = isRecord(raw.reviewer) ? raw.reviewer : null
  const authorLabel =
    reviewer && (typeof reviewer.displayName === 'string' || typeof reviewer.displayName === 'number')
      ? cleanFeedbackLine(reviewer.displayName, 200) || null
      : null
  const createTime = raw.createTime ?? null
  const updateTime = raw.updateTime ?? null
  const comment = raw.comment
  const bodyInput = typeof comment === 'string' ? comment : comment == null ? '' : String(comment)
  const rawAudit: Record<string, unknown> = {
    source: 'GOOGLE_BUSINESS_PROFILE_API',
    externalId: externalId ?? '',
    starRating: raw.starRating == null ? '' : String(raw.starRating),
    createTime: createTime == null ? '' : String(createTime),
    updateTime: updateTime == null ? '' : String(updateTime),
  }
  const built = buildReview({
    source: 'GOOGLE',
    externalId,
    authorLabel,
    rating: googleRatingInput(raw.starRating),
    ratingScale: 5,
    date: createTime,
    body: bodyInput,
    sourceUrl: null,
    raw: rawAudit,
  })
  const receivedDay = parseFeedbackDay(createTime)
  const candidateKey =
    built.review?.idempotencyKey ??
    (externalId ? buildFeedbackIdempotencyKey({ source: 'GOOGLE', externalId }) : null)
  return {
    externalId,
    candidateKey,
    review: built.review,
    warnings: built.warnings,
    receivedDay: built.review?.receivedDay ?? receivedDay,
    rawIndex,
  }
}

export interface GoogleReviewsPage {
  entries: GoogleApiReviewEntry[]
  reviews: NormalisedReview[]
  warnings: string[]
  nextPageToken: string | null
  rawCount: number
}

export type GoogleReviewsPageResult =
  | { ok: true; page: GoogleReviewsPage }
  | { ok: false; error: string }

export function parseGoogleReviewsPage(payload: unknown): GoogleReviewsPageResult {
  if (!isRecord(payload)) {
    return { ok: false, error: 'GOOGLE API REVIEWS RESPONSE WAS NOT AN OBJECT' }
  }
  const rawList = payload.reviews
  if (rawList != null && !Array.isArray(rawList)) {
    return { ok: false, error: 'GOOGLE API REVIEWS FIELD WAS NOT A LIST' }
  }
  const rows = Array.isArray(rawList) ? rawList : []
  const entries = rows.map((row, index) => mapGoogleApiReview(row, index))
  const warnings: string[] = []
  const reviews: NormalisedReview[] = []
  for (const entry of entries) {
    warnings.push(...entry.warnings)
    if (entry.review) reviews.push(entry.review)
  }
  return {
    ok: true,
    page: {
      entries,
      reviews,
      warnings,
      nextPageToken: parseGoogleNextPageToken(payload),
      rawCount: rows.length,
    },
  }
}

export function entryIsBeforeGoogleSyncFromDate(
  entry: Pick<GoogleApiReviewEntry, 'receivedDay'>,
  syncFromDateKey: string | null | undefined,
): boolean {
  const cutoff = syncFromDateKey?.trim()
  if (!cutoff || !entry.receivedDay) return false
  return entry.receivedDay < cutoff
}

export interface GooglePageStopInput {
  entries: readonly GoogleApiReviewEntry[]
  /** Normalised stored keys (includes soft-deleted rows). */
  existingKeys: ReadonlySet<string>
  /** Normalised keys seen on earlier pages in this run. */
  seenKeys: ReadonlySet<string>
  syncFromDateKey?: string | null
}

/**
 * Incremental newest-first stop signal: stop paging after this page when it is
 * empty, contains a previously stored/seen review id, or contains a review
 * older than `googleSyncFromDate`.
 */
export function shouldStopGooglePaging(input: GooglePageStopInput): boolean {
  if (input.entries.length === 0) return true
  const cutoff = input.syncFromDateKey?.trim() || null
  for (const entry of input.entries) {
    const keys = [entry.candidateKey, entry.review?.idempotencyKey].filter(
      (key): key is string => Boolean(key),
    )
    for (const key of keys) {
      const normalised = normaliseImportKey(key)
      if (input.existingKeys.has(normalised) || input.seenKeys.has(normalised)) return true
    }
    if (cutoff && entry.receivedDay && entry.receivedDay < cutoff) return true
  }
  return false
}

export function entryKeysForStop(entry: GoogleApiReviewEntry): string[] {
  const keys = [entry.candidateKey, entry.review?.idempotencyKey].filter(
    (key): key is string => Boolean(key),
  )
  return [...new Set(keys.map((key) => normaliseImportKey(key)))]
}

// ─── HTTP error classification ──────────────────────────────────────────────

export interface GoogleApiHttpClassification {
  ok: boolean
  code?: FeedbackAdapterErrorCode
  error?: string
  needsReconnect?: boolean
}

export function classifyGoogleApiHttpStatus(status: number): GoogleApiHttpClassification {
  if (status >= 200 && status < 300) return { ok: true }
  if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
    return { ok: false, code: 'REDIRECT', error: 'REDIRECT - GOOGLE API REDIRECTS ARE NOT FOLLOWED' }
  }
  if (status === 401) {
    return {
      ok: false,
      code: 'AUTH',
      error: 'NOT AUTHORISED - RECONNECT GOOGLE',
      needsReconnect: true,
    }
  }
  if (status === 403) {
    return {
      ok: false,
      code: 'API',
      error: 'API ACCESS DENIED - CHECK BASIC API ACCESS APPROVAL',
    }
  }
  if (status === 404) {
    return { ok: false, code: 'API', error: 'LOCATION NOT FOUND - REMAP' }
  }
  if (status === 429) {
    return { ok: false, code: 'HTTP', error: 'HTTP 429 - RATE LIMITED BY SOURCE' }
  }
  if (status >= 500) {
    return { ok: false, code: 'HTTP', error: `HTTP ${status} - SOURCE ERROR` }
  }
  return { ok: false, code: 'HTTP', error: `HTTP ${status} - SOURCE REQUEST FAILED` }
}

// ─── Budget windows + caps (UTC) ────────────────────────────────────────────

export const GOOGLE_REVIEWS_DEFAULT_DAILY_LIMIT = 100
export const GOOGLE_REVIEWS_DEFAULT_MONTHLY_LIMIT = 1000

export interface GoogleBudgetFields {
  googleRequestDayKey?: string | null
  googleRequestDayCount?: number | null
  googleRequestMonthKey?: string | null
  googleRequestMonthCount?: number | null
}

export interface GoogleBudgetWindows {
  dayKey: string
  monthKey: string
}

/** UTC day (`YYYY-MM-DD`) + month (`YYYY-MM`) keys for an instant. */
export function googleBudgetWindows(now: Date): GoogleBudgetWindows {
  const iso = now.toISOString()
  return { dayKey: iso.slice(0, 10), monthKey: iso.slice(0, 7) }
}

export function nextGoogleUtcDayStart(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0),
  )
}

export function nextGoogleUtcMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0))
}

function parsePositiveLimit(raw: unknown, fallback: number): number {
  const text = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : ''
  if (!/^\d+$/.test(text)) return fallback
  const value = Number(text)
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

export function googleReviewsDailyLimit(env: GoogleEnv = process.env): number {
  return parsePositiveLimit(env.GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT, GOOGLE_REVIEWS_DEFAULT_DAILY_LIMIT)
}

export function googleReviewsMonthlyLimit(env: GoogleEnv = process.env): number {
  return parsePositiveLimit(env.GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT, GOOGLE_REVIEWS_DEFAULT_MONTHLY_LIMIT)
}

export interface GoogleEffectiveBudget {
  dayKey: string
  monthKey: string
  dayCount: number
  monthCount: number
}

/** Current-window counts (counters roll over to 0 when their key differs). */
export function effectiveGoogleBudget(fields: GoogleBudgetFields, now: Date): GoogleEffectiveBudget {
  const { dayKey, monthKey } = googleBudgetWindows(now)
  const storedDay = typeof fields.googleRequestDayCount === 'number' ? fields.googleRequestDayCount : 0
  const storedMonth = typeof fields.googleRequestMonthCount === 'number' ? fields.googleRequestMonthCount : 0
  return {
    dayKey,
    monthKey,
    dayCount:
      fields.googleRequestDayKey === dayKey && Number.isFinite(storedDay) && storedDay > 0
        ? Math.floor(storedDay)
        : 0,
    monthCount:
      fields.googleRequestMonthKey === monthKey && Number.isFinite(storedMonth) && storedMonth > 0
        ? Math.floor(storedMonth)
        : 0,
  }
}

export type GoogleBudgetScope = 'DAILY' | 'MONTHLY'

export interface GoogleBudgetBlock {
  scope: GoogleBudgetScope
  windowKey: string
  used: number
  limit: number
  nextWindowStart: Date
  error: string
}

export interface GoogleApiFailure {
  ok: false
  code: FeedbackAdapterErrorCode
  error: string
  retryAfterMs?: number | null
  needsReconnect?: boolean
  budget?: GoogleBudgetBlock
}

export interface GoogleBudgetEvaluation {
  allowed: boolean
  dayKey: string
  monthKey: string
  dayCount: number
  monthCount: number
  dailyLimit: number
  monthlyLimit: number
  block: GoogleBudgetBlock | null
}

export function formatGoogleBudgetError(scope: GoogleBudgetScope, used: number, limit: number): string {
  return `REQUEST LIMIT REACHED - ${scope} GOOGLE API BUDGET (${used}/${limit})`
}

export function evaluateGoogleBudget(args: {
  fields: GoogleBudgetFields
  now: Date
  dailyLimit?: number
  monthlyLimit?: number
  env?: GoogleEnv
}): GoogleBudgetEvaluation {
  const env = args.env ?? process.env
  const dailyLimit = args.dailyLimit ?? googleReviewsDailyLimit(env)
  const monthlyLimit = args.monthlyLimit ?? googleReviewsMonthlyLimit(env)
  const effective = effectiveGoogleBudget(args.fields, args.now)
  const base = {
    dayKey: effective.dayKey,
    monthKey: effective.monthKey,
    dayCount: effective.dayCount,
    monthCount: effective.monthCount,
    dailyLimit,
    monthlyLimit,
  }
  if (effective.monthCount >= monthlyLimit) {
    return {
      ...base,
      allowed: false,
      block: {
        scope: 'MONTHLY',
        windowKey: effective.monthKey,
        used: effective.monthCount,
        limit: monthlyLimit,
        nextWindowStart: nextGoogleUtcMonthStart(args.now),
        error: formatGoogleBudgetError('MONTHLY', effective.monthCount, monthlyLimit),
      },
    }
  }
  if (effective.dayCount >= dailyLimit) {
    return {
      ...base,
      allowed: false,
      block: {
        scope: 'DAILY',
        windowKey: effective.dayKey,
        used: effective.dayCount,
        limit: dailyLimit,
        nextWindowStart: nextGoogleUtcDayStart(args.now),
        error: formatGoogleBudgetError('DAILY', effective.dayCount, dailyLimit),
      },
    }
  }
  return { ...base, allowed: true, block: null }
}

// ─── Connection status / view ───────────────────────────────────────────────

export type GoogleConnectionStatus =
  | 'NOT CONNECTED'
  | 'CONNECTED'
  | 'NEEDS RECONNECT'
  | 'API NOT APPROVED / DENIED'
  | 'LOCATION NOT FOUND'
  | 'DISABLED'

export interface GoogleConnectorView {
  apiEnabled: boolean
  connected: boolean
  accountId: string | null
  locationId: string | null
  locationName: string | null
  syncFromDate: string | null
  connectedAt: string | null
  status: GoogleConnectionStatus
  requestDayKey: string
  requestDayCount: number
  requestMonthKey: string
  requestMonthCount: number
  dailyRequestLimit: number
  monthlyRequestLimit: number
}

export interface GoogleStatusRowLike {
  googleApiEnabled?: boolean | null
  googleConnectedAt?: Date | string | null
  googleAccessToken?: string | null
  googleRefreshToken?: string | null
  googleAccountId?: string | null
  googleLocationId?: string | null
  googleLocationName?: string | null
  googleSyncFromDate?: Date | string | null
  lastError?: string | null
}

export function googleConnectionStatus(
  row: Pick<
    GoogleStatusRowLike,
    | 'googleApiEnabled'
    | 'googleConnectedAt'
    | 'googleAccessToken'
    | 'googleRefreshToken'
    | 'lastError'
  > | null | undefined,
): GoogleConnectionStatus {
  if (!row) return 'NOT CONNECTED'
  const connected = Boolean(row.googleConnectedAt || row.googleAccessToken || row.googleRefreshToken)
  if (!connected) return 'NOT CONNECTED'
  const error = String(row.lastError ?? '').toUpperCase()
  if (error.includes('NOT AUTHORISED') || error.includes('RECONNECT GOOGLE')) return 'NEEDS RECONNECT'
  if (error.includes('API ACCESS DENIED') || error.includes('BASIC API')) return 'API NOT APPROVED / DENIED'
  if (error.includes('LOCATION NOT FOUND')) return 'LOCATION NOT FOUND'
  if (!row.googleApiEnabled) return 'DISABLED'
  return 'CONNECTED'
}

export function googleConnectorView(args: {
  row: (GoogleStatusRowLike & GoogleBudgetFields) | null
  now?: Date
  env?: GoogleEnv
}): GoogleConnectorView {
  const now = args.now ?? new Date()
  const env = args.env ?? process.env
  const row = args.row
  const effective = effectiveGoogleBudget(row ?? {}, now)
  const connected = Boolean(row && (row.googleConnectedAt || row.googleAccessToken || row.googleRefreshToken))
  return {
    apiEnabled: row?.googleApiEnabled === true,
    connected,
    accountId: row?.googleAccountId ?? null,
    locationId: row?.googleLocationId ?? null,
    locationName: row?.googleLocationName ?? null,
    syncFromDate: row?.googleSyncFromDate ? feedbackDayKey(row.googleSyncFromDate) || null : null,
    connectedAt: row?.googleConnectedAt
      ? row.googleConnectedAt instanceof Date
        ? Number.isNaN(row.googleConnectedAt.getTime())
          ? null
          : row.googleConnectedAt.toISOString()
        : new Date(row.googleConnectedAt).toISOString()
      : null,
    status: googleConnectionStatus(row),
    requestDayKey: effective.dayKey,
    requestDayCount: effective.dayCount,
    requestMonthKey: effective.monthKey,
    requestMonthCount: effective.monthCount,
    dailyRequestLimit: googleReviewsDailyLimit(env),
    monthlyRequestLimit: googleReviewsMonthlyLimit(env),
  }
}

export function isGoogleApiSyncCandidate(row: {
  source?: string | null
  googleApiEnabled?: boolean | null
  googleAccountId?: string | null
  googleLocationId?: string | null
  googleAccessToken?: string | null
  googleRefreshToken?: string | null
} | null | undefined): boolean {
  if (!row) return false
  if (row.source != null && row.source !== 'GOOGLE') return false
  if (row.googleApiEnabled !== true) return false
  if (!parseGoogleResourceId(row.googleAccountId, 'accounts')) return false
  if (!parseGoogleResourceId(row.googleLocationId, 'locations')) return false
  return Boolean(row.googleAccessToken || row.googleRefreshToken)
}
