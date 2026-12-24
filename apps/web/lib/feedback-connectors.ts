// Pure feedback source connector helpers (#539). No Prisma and no server-only
// imports so the admin UI and route handlers share one source of truth for
// source allowlists, URL safety, schedule/backoff and result labels.
//
// Security notes baked in here:
//  - Only HTTPS URLs on per-source host allowlists are accepted.
//  - Credentials, non-standard ports, localhost, IP literals and private/local
//    hostnames are rejected (SSRF guard; the server also validates redirects).
//  - A fetch is due only when enabled, not soft-deleted and nextAttemptAt has
//    passed. Success schedules the next venue-local day; failures back off
//    exponentially (1h, 6h, 24h, 3d cap) unless Retry-After asks for longer.

import { FEEDBACK_SOURCE_LABELS, isFeedbackSource, type FeedbackSource } from '@/lib/feedback'

export const CONNECTOR_SOURCES = ['DISHCULT', 'GOOGLE', 'TRIPADVISOR'] as const

export type FeedbackConnectorSource = (typeof CONNECTOR_SOURCES)[number]

export function isConnectorSource(value: unknown): value is FeedbackConnectorSource {
  return typeof value === 'string' && (CONNECTOR_SOURCES as readonly string[]).includes(value)
}

export interface ConnectorSourceInfo {
  source: FeedbackConnectorSource
  label: string
  description: string
  placeholder: string
  /** Base hostnames; subdomains match with a leading dot. */
  hosts: readonly string[]
}

export const CONNECTOR_SOURCE_INFO: Record<FeedbackConnectorSource, ConnectorSourceInfo> = {
  DISHCULT: {
    source: 'DISHCULT',
    label: FEEDBACK_SOURCE_LABELS.DISHCULT,
    description:
      'PUBLIC DISHCULT PROFILE OR REVIEW ENDPOINT (UNOFFICIAL - MAY CHANGE OR BE BLOCKED).',
    placeholder: 'https://dishcult.com/restaurant/...',
    hosts: ['dishcult.com'],
  },
  GOOGLE: {
    source: 'GOOGLE',
    label: FEEDBACK_SOURCE_LABELS.GOOGLE,
    description:
      'GOOGLE BUSINESS PROFILE API V4.9 (RECOMMENDED) OR A PUBLIC MAPS PLACE URL FALLBACK. CSV IMPORT REMAINS RELIABLE.',
    placeholder: 'https://www.google.com/maps/place/...',
    hosts: ['google.com', 'google.co.nz', 'google.com.au', 'google.co.uk', 'maps.app.goo.gl', 'g.page'],
  },
  TRIPADVISOR: {
    source: 'TRIPADVISOR',
    label: FEEDBACK_SOURCE_LABELS.TRIPADVISOR,
    description:
      'TRIPADVISOR PROPERTY URL. PLAIN HTTP OFTEN RETURNS A BOT CHALLENGE - CSV IMPORT IS THE RELIABLE FALLBACK.',
    placeholder: 'https://www.tripadvisor.com/Restaurant_Review-...',
    hosts: ['tripadvisor.com', 'tripadvisor.co.nz', 'tripadvisor.com.au', 'tripadvisor.co.uk'],
  },
}

export const CONNECTOR_UNOFFICIAL_NOTICE =
  'UNOFFICIAL AUTO-IMPORT: THESE SOURCES ARE FETCHED FROM PUBLIC PAGES OR ENDPOINTS AND MAY BREAK OR BE BLOCKED AT ANY TIME. EXISTING FEEDBACK IS NEVER DELETED OR OVERWRITTEN - SYNC ONLY ADDS NEW ITEMS. CSV IMPORT REMAINS THE RELIABLE FALLBACK.'

export const RESDIARY_CSV_ONLY_NOTE =
  'RESDIARY STAYS CSV-ONLY UNTIL API ACCESS AND THE ANSWER1-ANSWER10 FIELD MAPPING ARE CONFIRMED. USE IMPORT CSV FOR RESDIARY REVIEWS.'

export interface FeedbackConnectorConfig {
  url: string
}

/** Extract the URL from a stored `config` value (tolerates plain strings too). */
export function connectorConfigUrl(config: unknown): string | null {
  if (typeof config === 'string') return config.trim() || null
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null
  const url = (config as Record<string, unknown>).url
  return typeof url === 'string' && url.trim() ? url.trim() : null
}

export function normaliseConnectorConfig(raw: unknown): FeedbackConnectorConfig | null {
  const url = connectorConfigUrl(raw)
  return url ? { url } : null
}

// ─── URL validation (SSRF guard) ────────────────────────────────────────────

const MAX_URL_LENGTH = 2000

function isIpLiteral(host: string): boolean {
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true
  // URL.hostname keeps IPv6 brackets; either way a colon means an IP literal.
  return host.includes(':') || host.startsWith('[')
}

function isLocalOrPrivateHost(host: string): boolean {
  if (!host) return true
  if (host === 'localhost' || host === 'localhost.localdomain') return true
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true
  if (host === '0.0.0.0' || host.startsWith('127.') || host.startsWith('10.')) return true
  if (host.startsWith('192.168.') || host.startsWith('169.254.')) return true
  const m = /^172\.(\d{1,3})\./.exec(host)
  if (m) {
    const second = Number(m[1])
    if (second >= 16 && second <= 31) return true
  }
  return false
}

/** True when `host` is an allowed hostname for the source (HTTPS handled separately). */
export function isAllowedConnectorHost(source: FeedbackConnectorSource, rawHost: string): boolean {
  const host = String(rawHost ?? '').trim().toLowerCase().replace(/\.$/, '')
  if (!host) return false
  if (isIpLiteral(host) || isLocalOrPrivateHost(host)) return false
  const info = CONNECTOR_SOURCE_INFO[source]
  if (!info) return false
  return info.hosts.some((base) => host === base || host.endsWith(`.${base}`))
}

export type ConnectorUrlResult =
  | { ok: true; url: string }
  | { ok: false; error: string }

/** Validate a configured source URL for a connector source. HTTPS + allowlist only. */
export function validateConnectorUrl(source: FeedbackConnectorSource, raw: unknown): ConnectorUrlResult {
  if (!isConnectorSource(source)) return { ok: false, error: 'UNKNOWN CONNECTOR SOURCE' }
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!value) return { ok: false, error: 'SOURCE URL IS REQUIRED' }
  if (value.length > MAX_URL_LENGTH) return { ok: false, error: 'SOURCE URL IS TOO LONG' }

  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return { ok: false, error: 'SOURCE URL IS NOT A VALID HTTPS URL' }
  }
  if (parsed.protocol !== 'https:') return { ok: false, error: 'SOURCE URL MUST USE HTTPS' }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'SOURCE URL MUST NOT CONTAIN CREDENTIALS' }
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, error: 'SOURCE URL MUST USE THE STANDARD HTTPS PORT' }
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  if (isIpLiteral(host) || isLocalOrPrivateHost(host)) {
    return { ok: false, error: 'SOURCE URL MUST BE A PUBLIC HTTPS ADDRESS' }
  }
  if (!isAllowedConnectorHost(source, host)) {
    const allowed = CONNECTOR_SOURCE_INFO[source].hosts.join(', ')
    return { ok: false, error: `SOURCE URL HOST "${host}" IS NOT ALLOWED FOR ${source} (ALLOWED: ${allowed})` }
  }
  parsed.hash = ''
  return { ok: true, url: parsed.toString() }
}

/** Validate the URL for a redirect hop — same HTTPS + allowlist rules. */
export function validateConnectorRedirectUrl(
  source: FeedbackConnectorSource,
  raw: unknown,
): ConnectorUrlResult {
  return validateConnectorUrl(source, raw)
}

export type ConnectorSettingsResult =
  | { ok: true; url: string | null }
  | { ok: false; error: string }

/** Validate a connector settings save (URL optional unless enabling). */
export function validateConnectorSettings(
  source: FeedbackConnectorSource,
  rawUrl: unknown,
  isEnabled: boolean,
  allowEmptyUrlWhenEnabled = false,
): ConnectorSettingsResult {
  const value = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!value) {
    if (isEnabled && !allowEmptyUrlWhenEnabled) {
      return { ok: false, error: 'A SOURCE URL IS REQUIRED BEFORE ENABLING' }
    }
    return { ok: true, url: null }
  }
  const checked = validateConnectorUrl(source, value)
  if (!checked.ok) return checked
  return { ok: true, url: checked.url }
}

// ─── Schedule + backoff ─────────────────────────────────────────────────────

const MINUTE_MS = 60_000
export const CONNECTOR_BACKOFF_MS = [
  60 * MINUTE_MS, // 1 hour
  6 * 60 * MINUTE_MS, // 6 hours
  24 * 60 * MINUTE_MS, // 24 hours
  72 * 60 * MINUTE_MS, // 3 days cap
] as const
export const CONNECTOR_RETRY_AFTER_CAP_MS = 7 * 24 * 60 * MINUTE_MS

export interface ConnectorDueLike {
  isEnabled: boolean
  deletedAt?: Date | string | null
  nextAttemptAt?: Date | string | null
}

function toValidDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** Due when enabled, not soft-deleted and nextAttemptAt is unset or in the past. */
export function isConnectorDue(connector: ConnectorDueLike, now: Date): boolean {
  if (!connector.isEnabled || connector.deletedAt) return false
  const next = toValidDate(connector.nextAttemptAt)
  if (!next) return true
  return next.getTime() <= now.getTime()
}

/** Failure backoff for the Nth consecutive failure (1 => 1h, 2 => 6h, 3 => 24h, 4+ => 3d). */
export function connectorBackoffMs(consecutiveFailures: number): number {
  const failures = Number.isFinite(consecutiveFailures) ? Math.max(1, Math.floor(consecutiveFailures)) : 1
  const index = Math.min(failures - 1, CONNECTOR_BACKOFF_MS.length - 1)
  return CONNECTOR_BACKOFF_MS[index]
}

export function nextAttemptAfterFailure(consecutiveFailures: number, now: Date): Date {
  return new Date(now.getTime() + connectorBackoffMs(consecutiveFailures))
}

/**
 * Parse a Retry-After header (seconds or HTTP date) into a delay in ms, capped
 * at 7 days. Returns null when absent/invalid/past.
 */
export function parseRetryAfterMs(header: string | null | undefined, now: Date): number | null {
  if (!header) return null
  const raw = String(header).trim()
  if (!raw) return null
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw)
    if (!Number.isFinite(seconds)) return null
    const ms = Math.max(0, Math.round(seconds * 1000))
    return Math.min(ms, CONNECTOR_RETRY_AFTER_CAP_MS)
  }
  const at = new Date(raw)
  if (Number.isNaN(at.getTime())) return null
  const ms = at.getTime() - now.getTime()
  if (ms <= 0) return null
  return Math.min(ms, CONNECTOR_RETRY_AFTER_CAP_MS)
}

/** Venue-local calendar day key (`YYYY-MM-DD`) for an instant. */
export function venueDateKey(instant: Date | string, timezone: string): string {
  const date = instant instanceof Date ? instant : new Date(instant)
  if (Number.isNaN(date.getTime())) return ''
  const tz = timezone || 'Pacific/Auckland'
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const parts = fmt.formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '01'
  return `${get('year')}-${get('month')}-${get('day')}`
}

function localDateTimeParts(instant: Date, timezone: string): {
  dateKey: string
  hour: number
  minute: number
} {
  const tz = timezone || 'Pacific/Auckland'
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const parts = fmt.formatToParts(instant)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return {
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
    hour: parseInt(get('hour'), 10) % 24,
    minute: parseInt(get('minute'), 10),
  }
}

function zonedMidnightToUtc(dateKey: string, timezone: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number)
  const target = Date.UTC(y, (m || 1) - 1, d || 1, 0, 0, 0, 0)
  let guess = target
  for (let i = 0; i < 4; i += 1) {
    const parts = localDateTimeParts(new Date(guess), timezone)
    const [py, pm, pd] = parts.dateKey.split('-').map(Number)
    const asUtc = Date.UTC(py, (pm || 1) - 1, pd || 1, parts.hour, parts.minute, 0, 0)
    const delta = target - asUtc
    if (delta === 0) break
    guess += delta
  }
  return new Date(guess)
}

/** Start of the next venue-local calendar day. */
export function nextVenueDayStart(now: Date, timezone: string): Date {
  const today = venueDateKey(now, timezone) || now.toISOString().slice(0, 10)
  const [y, m, d] = today.split('-').map(Number)
  const next = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + 1))
  const nextKey = next.toISOString().slice(0, 10)
  return zonedMidnightToUtc(nextKey, timezone)
}

/** Start of the next venue-local calendar day (success schedules once per day). */
export function nextAttemptAfterSuccess(now: Date, timezone: string): Date {
  return nextVenueDayStart(now, timezone)
}

// ─── Result labels / parsing ────────────────────────────────────────────────

export interface ConnectorSyncCounts {
  fetched: number
  created: number
  skipped: number
  warnings: number
}

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

/** Read a stored `lastResult` JSON value into safe counts (null when absent). */
export function parseConnectorResult(value: unknown): ConnectorSyncCounts | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const o = value as Record<string, unknown>
  return {
    fetched: nonNegativeInt(o.fetched),
    created: nonNegativeInt(o.created),
    skipped: nonNegativeInt(o.skipped),
    warnings: nonNegativeInt(o.warnings),
  }
}

export function connectorResultLabel(counts: ConnectorSyncCounts | null | undefined): string {
  if (!counts) return 'NO RUN YET'
  return `FETCHED ${counts.fetched} · NEW ${counts.created} · SKIPPED ${counts.skipped} · WARNINGS ${counts.warnings}`
}

export function connectorStatusLabel(status: string | null | undefined): string {
  if (!status) return 'NEVER SYNCED'
  if (status === 'SUCCESS') return 'SUCCESS'
  if (status === 'ERROR') return 'ERROR'
  if (status === 'SKIPPED') return 'SKIPPED'
  return status
}

/** Source label for any FeedbackSource (auto connectors or others like RESDIARY). */
export function feedbackSourceLabel(source: FeedbackSource | string): string {
  if (isFeedbackSource(source)) return FEEDBACK_SOURCE_LABELS[source]
  return String(source)
}
