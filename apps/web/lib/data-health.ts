// SwiftPOS data-health + completeness presentation helpers (#373).
//
// Pure and Prisma-free: imported by the admin dashboard in the browser and by
// `lib/data-health.server.ts`. The cached `Venue.swiftPosLastCheck` JSON is
// untrusted legacy data, so every read is defensive and never throws.
//
// Never include secret material (token, token hint, base URL) or raw vendor
// error text (`lastError`, error messages) in the view this returns.

import { SWIFTPOS_HEALTH_STALE_HOURS, describeSwiftPosAge } from './swiftpos-connection'

export type DataHealthTone = 'OK' | 'WARN' | 'DANGER'

export interface CachedHealthSource {
  name: string
  state: string
  expected: boolean
  watermarkAt: string | null
  finishedAt: string | null
  /** `lastSuccess.finishedAt` with a `watermarkAt` fallback. */
  lastSuccessAt: string | null
}

export interface ParsedCachedHealth {
  /** When the HHH check last ran (ISO), from Venue.swiftPosLastCheckAt / checkedAt. */
  lastCheckAt: string | null
  /** Venue.swiftPosLastCheckOk (or cached top-level ok). */
  lastCheckOk: boolean | null
  ok: boolean | null
  identityStatus: string | null
  healthSource: 'HEALTH' | 'STATUS' | 'NONE' | null
  healthAvailable: boolean
  healthOk: boolean | null
  degraded: boolean
  unreadable: boolean
  lastSyncAt: string | null
  sources: CachedHealthSource[]
}

export interface DataHealthSourceView {
  name: string
  state: string
  expected: boolean
  ageLabel: string | null
}

export interface DataHealthView {
  configured: boolean
  tone: DataHealthTone
  identityStatus: string | null
  authMode: string | null
  authConfigured: boolean
  lastCheckAt: string | null
  lastCheckClock: string | null
  lastCheckAge: string | null
  stale: boolean
  failed: boolean
  neverChecked: boolean
  source: 'HEALTH' | 'STATUS' | 'NONE' | null
  sources: DataHealthSourceView[]
  warehouseAge: string | null
  degraded: boolean
  unreadable: boolean
  warnings: string[]
}

export interface DataHealthInput {
  snapshot: ParsedCachedHealth | null
  authMode?: string | null
  authConfigured?: boolean
  now: Date
  timezone?: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function pick(o: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) if (o[key] !== undefined && o[key] !== null) return o[key]
  return undefined
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function isoOrNull(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString()
  return null
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (typeof value === 'number' && Number.isFinite(value)) {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d
  }
  if (typeof value === 'string' && value.trim()) {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d
  }
  return null
}

/**
 * Venue-local 24-hour `HH:mm` clock. `timezone` omitted = device-local.
 * Invalid/missing input returns `—`.
 */
export function formatVenueClock(
  value: string | Date | number | null | undefined,
  timezone?: string | null,
): string {
  const date = toDate(value)
  if (!date) return '—'
  const base: Intl.DateTimeFormatOptions = {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      ...base,
      ...(timezone ? { timeZone: timezone } : {}),
    }).formatToParts(date)
  } catch {
    try {
      parts = new Intl.DateTimeFormat('en-GB', base).formatToParts(date)
    } catch {
      return '—'
    }
  }
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '00'
  const hour = get('hour') === '24' ? '00' : get('hour')
  return `${hour}:${get('minute')}`
}

function parseSource(raw: unknown): CachedHealthSource | null {
  if (!isRecord(raw)) return null
  const name = text(pick(raw, 'name', 'Name', 'label', 'Label'))
  if (!name) return null
  const state = text(pick(raw, 'state', 'State')).toLowerCase()
  const expectedRaw = pick(raw, 'expected', 'Expected')
  const lastSuccessRaw = pick(raw, 'lastSuccess', 'LastSuccess')
  const lastSuccessFinishedAt = isRecord(lastSuccessRaw)
    ? isoOrNull(pick(lastSuccessRaw, 'finishedAt', 'FinishedAt'))
    : isoOrNull(lastSuccessRaw)
  const finishedAt =
    lastSuccessFinishedAt ?? isoOrNull(pick(raw, 'finishedAt', 'FinishedAt'))
  const watermarkAt = isoOrNull(pick(raw, 'watermarkAt', 'WatermarkAt'))
  return {
    name,
    state,
    // `disabled` sources are configured off, so they are never "expected";
    // an omitted flag means the source should run.
    expected: expectedRaw !== false && state !== 'disabled',
    watermarkAt,
    finishedAt,
    lastSuccessAt: finishedAt ?? watermarkAt,
  }
}

export interface CachedHealthColumns {
  lastCheckAt?: Date | string | null
  lastCheckOk?: boolean | null
}

/**
 * Defensive read of the cached `Venue.swiftPosLastCheck` JSON plus the typed
 * Venue columns. Never throws and deliberately drops vendor `lastError` text.
 */
export function parseCachedHealth(
  raw: unknown,
  columns: CachedHealthColumns = {},
): ParsedCachedHealth {
  const o = isRecord(raw) ? raw : null
  const healthRaw = o ? pick(o, 'health', 'Health') : undefined
  const health = isRecord(healthRaw) ? healthRaw : null
  const identityRaw = o ? pick(o, 'identity', 'Identity') : undefined
  const identity = isRecord(identityRaw) ? identityRaw : null
  const checkedAt = o ? isoOrNull(pick(o, 'checkedAt', 'CheckedAt')) : null
  const rawSources = health ? pick(health, 'sources', 'Sources') : undefined
  const topSources = o ? pick(o, 'sources', 'Sources') : undefined
  const sourceList = Array.isArray(rawSources)
    ? rawSources
    : Array.isArray(topSources)
      ? topSources
      : []
  const source = health ? text(pick(health, 'source', 'Source')).toUpperCase() : ''
  const healthSource: ParsedCachedHealth['healthSource'] =
    source === 'HEALTH' || source === 'STATUS' || source === 'NONE' ? source : null
  const healthOkRaw = health ? pick(health, 'ok', 'Ok') : undefined
  const topOkRaw = o ? pick(o, 'ok', 'Ok') : undefined
  const lastCheckOk =
    typeof columns.lastCheckOk === 'boolean'
      ? columns.lastCheckOk
      : typeof topOkRaw === 'boolean'
        ? topOkRaw
        : null
  const sources: CachedHealthSource[] = []
  for (const entry of sourceList) {
    const parsed = parseSource(entry)
    if (parsed) sources.push(parsed)
  }
  return {
    lastCheckAt: isoOrNull(columns.lastCheckAt) ?? checkedAt,
    lastCheckOk,
    ok: typeof topOkRaw === 'boolean' ? topOkRaw : null,
    identityStatus: identity
      ? text(pick(identity, 'status', 'Status')).toUpperCase() || null
      : null,
    healthSource,
    healthAvailable: health ? pick(health, 'available', 'Available') === true : false,
    healthOk: typeof healthOkRaw === 'boolean' ? healthOkRaw : null,
    degraded: health ? pick(health, 'degraded', 'Degraded') === true : false,
    unreadable: health ? pick(health, 'unreadable', 'Unreadable') === true : false,
    lastSyncAt: health ? isoOrNull(pick(health, 'lastSyncAt', 'LastSyncAt')) : null,
    sources,
  }
}

function normaliseAuthMode(value: string | null | undefined): string | null {
  const v = text(value).toUpperCase()
  return v || null
}

/**
 * Build the deterministic dashboard data-health view from a cached snapshot.
 * No network, no secrets. `now` is injected so ages are testable.
 */
export function dataHealthView(input: DataHealthInput): DataHealthView {
  const { snapshot, now, timezone } = input
  const authMode = normaliseAuthMode(input.authMode)
  const authConfigured = input.authConfigured === true
  if (!snapshot) {
    return {
      configured: false,
      tone: 'WARN',
      identityStatus: null,
      authMode,
      authConfigured,
      lastCheckAt: null,
      lastCheckClock: null,
      lastCheckAge: null,
      stale: false,
      failed: false,
      neverChecked: false,
      source: null,
      sources: [],
      warehouseAge: null,
      degraded: false,
      unreadable: false,
      warnings: [],
    }
  }

  const identityStatus = snapshot.identityStatus
  const identityFailed =
    identityStatus === 'MISMATCH' ||
    identityStatus === 'AUTH_REQUIRED' ||
    identityStatus === 'UNREACHABLE'
  const checkDate = toDate(snapshot.lastCheckAt)
  const neverChecked = checkDate === null
  const ageMs = checkDate ? now.getTime() - checkDate.getTime() : null
  const stale =
    neverChecked || (ageMs !== null && ageMs > SWIFTPOS_HEALTH_STALE_HOURS * 3_600_000)
  const lastCheckAge = describeSwiftPosAge(snapshot.lastCheckAt, now)
  const lastCheckClock = snapshot.lastCheckAt
    ? formatVenueClock(snapshot.lastCheckAt, timezone)
    : null
  const lastCheckFailed =
    snapshot.lastCheckOk === false ||
    (snapshot.lastCheckOk === null && snapshot.ok === false)
  const degraded = snapshot.degraded || snapshot.healthOk === false
  const unreadable = snapshot.unreadable
  const failed = lastCheckFailed || identityFailed || unreadable
  const sources: DataHealthSourceView[] = snapshot.sources.map((s) => ({
    name: s.name.toUpperCase(),
    state: s.state.toUpperCase() || 'UNKNOWN',
    expected: s.expected,
    ageLabel: describeSwiftPosAge(s.lastSuccessAt, now),
  }))

  const warnings: string[] = []
  if (neverChecked) warnings.push('NO CHECK HAS RUN YET — RUN TEST CONNECTION')
  else if (stale) warnings.push(`LAST CHECK IS STALE${lastCheckAge ? ` — ${lastCheckAge}` : ''}`)
  if (identityFailed) warnings.push(`IDENTITY ${identityStatus} — CHECK SETTINGS`)
  else if (identityStatus === 'MISSING') warnings.push('IDENTITY UNVERIFIED — NO /api/version')
  if (lastCheckFailed) warnings.push('LAST CHECK FAILED — RUN TEST CONNECTION')
  if (unreadable) warnings.push('HEALTH UNAVAILABLE — ALL SOURCES UNREADABLE')
  else if (degraded) warnings.push('HEALTH ATTENTION — ONE OR MORE SOURCES NOT FRESH')

  let tone: DataHealthTone = 'OK'
  if (lastCheckFailed || identityFailed || unreadable) tone = 'DANGER'
  else if (stale || degraded || identityStatus === 'MISSING') tone = 'WARN'

  return {
    configured: true,
    tone,
    identityStatus,
    authMode,
    authConfigured,
    lastCheckAt: snapshot.lastCheckAt,
    lastCheckClock,
    lastCheckAge,
    stale,
    failed,
    neverChecked,
    source: snapshot.healthSource,
    sources,
    warehouseAge: describeSwiftPosAge(snapshot.lastSyncAt, now),
    degraded,
    unreadable,
    warnings,
  }
}

/** Age after which SwiftPOS-derived data is labelled `MAY BE STALE`. */
export const COMPLETENESS_STALE_MINUTES = 15

export interface CompletenessInput {
  partial?: boolean
  truncated?: boolean
  complete?: boolean
  lastUpdatedAt?: string | Date | number | null
  timezone?: string | null
}

export interface CompletenessView {
  partial: boolean
  truncated: boolean
  complete: boolean
  stale: boolean
  labels: string[]
  text: string
}

/**
 * Shared completeness labels for SwiftPOS-derived widgets:
 * `PARTIAL` / `TRUNCATED` / `COMPLETE` / `LAST UPDATED HH:mm` / `MAY BE STALE`.
 */
export function describeCompleteness(
  input: CompletenessInput,
  now: Date = new Date(),
): CompletenessView {
  const partial = input.partial === true
  const truncated = input.truncated === true
  const complete = input.complete === true
  const updated = toDate(input.lastUpdatedAt)
  const stale =
    updated !== null &&
    now.getTime() - updated.getTime() > COMPLETENESS_STALE_MINUTES * 60_000
  const labels: string[] = []
  if (partial) labels.push('PARTIAL')
  if (truncated) labels.push('TRUNCATED')
  if (complete && !partial && !truncated) labels.push('COMPLETE')
  if (updated) labels.push(`LAST UPDATED ${formatVenueClock(updated, input.timezone)}`)
  if (stale) labels.push('MAY BE STALE')
  return { partial, truncated, complete, stale, labels, text: labels.join(' · ') }
}
