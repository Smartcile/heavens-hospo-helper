// Pure customer-feedback domain helpers (#536). No Prisma and no node:crypto,
// so both the admin client and route handlers share one brain for statuses,
// risk wording, ratings, dates and idempotency keys.
//
// Guardrails baked in here:
//  - a health/safety or legal phrase is a CUSTOMER ALLEGATION, never a
//    confirmed incident; the reason text says so and routes it to a human.
//  - ratings are never invented: an unknown rating/date stays null and the
//    importer surfaces a warning instead.

import { normaliseEmail } from '@/lib/customer-match'

export const FEEDBACK_MAX_BODY = 20_000
export const FEEDBACK_MAX_ROWS = 500
/** Shown for imported reviews that carry a valid rating but no written text. */
export const FEEDBACK_RATING_ONLY_PLACEHOLDER = 'RATING ONLY - NO REVIEW TEXT'

export const FEEDBACK_SOURCES = [
  'MANUAL',
  'CSV',
  'EMAIL',
  'DISHCULT',
  'GOOGLE',
  'TRIPADVISOR',
  'RESDIARY',
  'OTHER',
] as const

export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number]

export const FEEDBACK_SOURCE_LABELS: Record<FeedbackSource, string> = {
  MANUAL: 'MANUAL',
  CSV: 'CSV',
  EMAIL: 'EMAIL',
  DISHCULT: 'DISHCULT',
  GOOGLE: 'GOOGLE',
  TRIPADVISOR: 'TRIPADVISOR',
  RESDIARY: 'RESDIARY',
  OTHER: 'OTHER',
}

export const FEEDBACK_STATUSES = [
  'NEW',
  'TRIAGED',
  'NEEDS_RESPONSE',
  'RESPONDED',
  'RESOLVED',
  'ARCHIVED',
] as const

export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number]

export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  NEW: 'NEW',
  TRIAGED: 'TRIAGED',
  NEEDS_RESPONSE: 'NEEDS RESPONSE',
  RESPONDED: 'RESPONDED',
  RESOLVED: 'RESOLVED',
  ARCHIVED: 'ARCHIVED',
}

/**
 * Allowed workflow transitions. ARCHIVED can be reopened to TRIAGED; RESOLVED
 * can be reopened too. Self-transitions are a no-op and allowed by callers.
 */
export const FEEDBACK_TRANSITIONS: Record<FeedbackStatus, readonly FeedbackStatus[]> = {
  NEW: ['TRIAGED', 'NEEDS_RESPONSE', 'RESPONDED', 'RESOLVED', 'ARCHIVED'],
  TRIAGED: ['NEEDS_RESPONSE', 'RESPONDED', 'RESOLVED', 'ARCHIVED'],
  NEEDS_RESPONSE: ['TRIAGED', 'RESPONDED', 'RESOLVED', 'ARCHIVED'],
  RESPONDED: ['NEEDS_RESPONSE', 'RESOLVED', 'ARCHIVED'],
  RESOLVED: ['NEEDS_RESPONSE', 'ARCHIVED'],
  ARCHIVED: ['TRIAGED'],
}

export function isFeedbackSource(value: unknown): value is FeedbackSource {
  return typeof value === 'string' && (FEEDBACK_SOURCES as readonly string[]).includes(value)
}

export function isFeedbackStatus(value: unknown): value is FeedbackStatus {
  return typeof value === 'string' && (FEEDBACK_STATUSES as readonly string[]).includes(value)
}

export function canTransition(from: FeedbackStatus, to: FeedbackStatus): boolean {
  if (from === to) return true
  return FEEDBACK_TRANSITIONS[from]?.includes(to) ?? false
}

export function allowedTransitions(from: FeedbackStatus): FeedbackStatus[] {
  return [from, ...(FEEDBACK_TRANSITIONS[from] ?? [])]
}

// ─── History (append-only JSON) ─────────────────────────────────────────────

export const FEEDBACK_HISTORY_TYPES = [
  'CREATED',
  'IMPORTED',
  'STATUS',
  'ASSIGNED',
  'DUE',
  'NOTE',
  'RESPONSE',
  'RISK',
  'LINK',
  'FOLLOW_UP',
  'FOLLOW_UP_CLOSED',
  'DELETED',
  'RESTORED',
] as const

export type FeedbackHistoryType = (typeof FEEDBACK_HISTORY_TYPES)[number]

export interface FeedbackHistoryEntry {
  at: string
  type: FeedbackHistoryType
  by?: string | null
  byName?: string | null
  note?: string | null
  from?: string | null
  to?: string | null
  dueAt?: string | null
  followUpId?: string | null
}

function cleanHistoryEntry(raw: unknown): FeedbackHistoryEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const type = String(o.type ?? '').toUpperCase()
  if (!(FEEDBACK_HISTORY_TYPES as readonly string[]).includes(type)) return null
  const at = typeof o.at === 'string' && o.at ? o.at : new Date(0).toISOString()
  const entry: FeedbackHistoryEntry = { at, type: type as FeedbackHistoryType }
  if (typeof o.by === 'string' && o.by) entry.by = o.by
  if (typeof o.byName === 'string' && o.byName) entry.byName = o.byName
  if (typeof o.note === 'string' && o.note) entry.note = o.note
  if (typeof o.from === 'string' && o.from) entry.from = o.from
  if (typeof o.to === 'string' && o.to) entry.to = o.to
  if (typeof o.dueAt === 'string' && o.dueAt) entry.dueAt = o.dueAt
  if (typeof o.followUpId === 'string' && o.followUpId) entry.followUpId = o.followUpId
  return entry
}

export function parseFeedbackHistory(value: unknown): FeedbackHistoryEntry[] {
  if (!Array.isArray(value)) return []
  return value.map(cleanHistoryEntry).filter((entry): entry is FeedbackHistoryEntry => entry !== null)
}

export function appendFeedbackHistory(existing: unknown, entry: FeedbackHistoryEntry): FeedbackHistoryEntry[] {
  return [...parseFeedbackHistory(existing), entry]
}

export interface OpenFollowUp {
  id: string
  note: string
  dueAt: string | null
  createdAt: string
  createdBy: string | null
}

/** Linked record label rendered in the feedback detail view. */
export interface FeedbackLinkedRef {
  id: string
  label: string
}

/** Client-safe shape of a serialised feedback item (see feedback.server.ts). */
export interface FeedbackItemView {
  id: string
  venueId: string
  source: string
  externalId: string | null
  idempotencyKey: string
  authorLabel: string | null
  authorEmail: string | null
  authorPhone: string | null
  rating: number | null
  ratingScale: number | null
  subscores: Record<string, number> | null
  body: string
  receivedAt: string
  receivedDay: string | null
  serviceDate: string | null
  sourceUrl: string | null
  payload?: Record<string, unknown> | null
  status: string
  riskFlag: boolean
  riskReason: string | null
  assigneeId: string | null
  assigneeName: string | null
  dueAt: string | null
  history: FeedbackHistoryEntry[]
  openFollowUps: OpenFollowUp[]
  hasResponse: boolean
  customerId: string | null
  bookingId: string | null
  eventId: string | null
  wooOrderId: string | null
  linkMethod: string | null
  links: {
    customer: FeedbackLinkedRef | null
    booking: FeedbackLinkedRef | null
    event: FeedbackLinkedRef | null
    wooOrder: FeedbackLinkedRef | null
  }
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

/** Follow-ups that have a FOLLOW_UP entry and no matching close entry yet. */
export function openFollowUps(history: unknown): OpenFollowUp[] {
  const entries = parseFeedbackHistory(history)
  const closed = new Set(
    entries
      .filter((e) => e.type === 'FOLLOW_UP_CLOSED' && e.followUpId)
      .map((e) => e.followUpId as string),
  )
  return entries
    .filter((e) => e.type === 'FOLLOW_UP' && e.followUpId && !closed.has(e.followUpId))
    .map((e) => ({
      id: e.followUpId as string,
      note: e.note ?? '',
      dueAt: e.dueAt ?? null,
      createdAt: e.at,
      createdBy: e.byName ?? null,
    }))
}

export interface FollowUpSummary {
  total: number
  closed: number
  open: number
  closureRate: number | null
}

export function summariseFollowUps(history: unknown): FollowUpSummary {
  const entries = parseFeedbackHistory(history)
  const raisedIds = new Set(
    entries
      .filter((e) => e.type === 'FOLLOW_UP' && e.followUpId)
      .map((e) => e.followUpId as string),
  )
  const closedIds = new Set(
    entries
      .filter((e) => e.type === 'FOLLOW_UP_CLOSED' && e.followUpId)
      .map((e) => e.followUpId as string),
  )
  const closed = [...raisedIds].filter((id) => closedIds.has(id)).length
  const total = raisedIds.size
  return {
    total,
    closed,
    open: total - closed,
    closureRate: total > 0 ? closed / total : null,
  }
}

/**
 * Whether a response has been logged: requires a RESPONSE history entry
 * (including items later marked RESOLVED). A bare RESPONDED status transition
 * does not count because the status can be set without recording what was
 * posted elsewhere.
 */
export function hasLoggedResponse(item: { status?: string | null; history?: unknown }): boolean {
  return parseFeedbackHistory(item.history).some((e) => e.type === 'RESPONSE')
}

// ─── Risk wording (allegations, never confirmed) ────────────────────────────

/**
 * Health/safety or legal phrases. Word-boundary matched so "ill" never hits
 * "grill" and "glass in" needs the preposition. A match flags the item for a
 * human; the stored reason always says CUSTOMER ALLEGATION / NOT CONFIRMED.
 */
export const RISK_KEYWORDS: readonly string[] = [
  'food poisoning',
  'poisoning',
  'poisoned',
  'vomit',
  'vomited',
  'vomiting',
  'diarrhoea',
  'diarrhea',
  'gastro',
  'gastroenteritis',
  'sick',
  'sickness',
  'illness',
  'ill',
  'unwell',
  'hospital',
  'hospitalised',
  'hospitalized',
  'ambulance',
  'allergic reaction',
  'anaphylaxis',
  'anaphylactic',
  'stomach',
  'blood',
  'mould',
  'mouldy',
  'mold',
  'moldy',
  'foreign object',
  'broken glass',
  'glass shard',
  'glass in',
  'plastic in',
  'insect in',
  'cockroach',
  'raw chicken',
  'raw meat',
  'undercooked',
  'injury',
  'injured',
  'lawyer',
  'solicitor',
  'legal action',
  'lawsuit',
  'law suit',
  'tribunal',
  'disputes tribunal',
  'food safety',
  'health inspector',
  'council',
  'mpi',
  'sue',
  'suing',
  'police',
  'discrimination',
  'negligence',
  'refund and compensation',
]

export interface FeedbackRiskResult {
  riskFlag: boolean
  riskReason: string | null
  matches: string[]
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function detectFeedbackRisk(body: string | null | undefined, extra?: string | null): FeedbackRiskResult {
  const text = `${body ?? ''} ${extra ?? ''}`.toLowerCase()
  if (!text.trim()) return { riskFlag: false, riskReason: null, matches: [] }
  const matches: string[] = []
  for (const keyword of RISK_KEYWORDS) {
    const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(keyword)}([^a-z0-9]|$)`, 'i')
    if (pattern.test(text)) matches.push(keyword)
  }
  if (matches.length === 0) return { riskFlag: false, riskReason: null, matches: [] }
  const unique = [...new Set(matches)]
  const shown = unique.slice(0, 4).map((m) => `"${m.toUpperCase()}"`).join(', ')
  const reason = `CUSTOMER ALLEGATION - RISK WORDING ${shown} (NOT CONFIRMED)`
  return { riskFlag: true, riskReason: reason, matches: unique }
}

// ─── Dates + ratings ────────────────────────────────────────────────────────

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
}

export function isValidDayKey(key: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const d = new Date(Date.UTC(year, month - 1, day))
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function dayKeyFromParts(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null
  const key = `${year}-${pad2(month)}-${pad2(day)}`
  return isValidDayKey(key) ? key : null
}

/**
 * Tolerant venue-local day parser (YYYY-MM-DD output). Handles ISO timestamps,
 * YYYY/MM/DD, day-first DD/MM/YYYY and DD-MM-YYYY, and written month dates
 * ("12 December 2026", "Dec 12, 2026"). Returns null rather than guessing an
 * impossible date — the importer warns instead of inventing one.
 */
export function parseFeedbackDay(value: unknown): string | null {
  if (value == null) return null
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    return value.toISOString().slice(0, 10)
  }
  const raw = String(value).trim()
  if (!raw) return null

  // ISO timestamp or YYYY-MM-DD / YYYY/MM/DD (taking the leading calendar day).
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/.exec(raw)
  if (iso) return dayKeyFromParts(Number(iso[1]), Number(iso[2]), Number(iso[3]))

  // DD/MM/YYYY or DD-MM-YYYY (NZ day-first). If the first number cannot be a
  // day but the second can, accept month-first (US spreadsheet export).
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:\s.*)?$/.exec(raw)
  if (dmy) {
    const a = Number(dmy[1])
    const b = Number(dmy[2])
    if (a >= 1 && a <= 31 && b >= 1 && b <= 12) return dayKeyFromParts(Number(dmy[3]), b, a)
    if (a >= 1 && a <= 12 && b >= 1 && b <= 31) return dayKeyFromParts(Number(dmy[3]), a, b)
    return null
  }

  // "12 December 2026" / "12 Dec 2026", optionally prefixed with a weekday
  // and followed by a time/zone — e.g. an email `Date:` header
  // ("Mon, 21 Dec 2026 10:00:00 +1300").
  const dMonY = /^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+),?\s+(\d{4})(?:\s+.*)?$/i.exec(raw)
  if (dMonY) {
    const month = MONTHS[dMonY[2].toLowerCase()]
    if (month) return dayKeyFromParts(Number(dMonY[3]), month, Number(dMonY[1]))
  }

  // "December 12, 2026" / "Dec 12 2026"
  const monDY = /^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(raw)
  if (monDY) {
    const month = MONTHS[monDY[1].toLowerCase()]
    if (month) return dayKeyFromParts(Number(monDY[3]), month, Number(monDY[2]))
  }

  // "12/12/26" short year is ambiguous; refuse rather than invent.
  return null
}

/** Full date value for a DB `DateTime` from a day key (UTC midnight). */
export function dayKeyToDate(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

/** Day key for a stored DateTime/Date. */
export function feedbackDayKey(value: Date | string | null | undefined): string {
  if (!value) return ''
  if (typeof value === 'string') {
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(value)
    if (m) return m[1]
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10)
  }
  return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10)
}

/**
 * Parse a rating against a scale. Accepts "4", "4.5", "4/5", "4 out of 5",
 * "5 stars". A non-numeric or out-of-range value returns null + a warning
 * reason so importers never invent a score.
 */
export function parseFeedbackRating(
  value: unknown,
  scale: number | null | undefined,
): { rating: number | null; scale: number | null; warning: string | null } {
  const resolvedScale = scale != null && Number.isFinite(scale) && scale > 0 && scale <= 100 ? Math.round(scale) : null
  if (value == null || String(value).trim() === '') return { rating: null, scale: resolvedScale, warning: null }
  const raw = String(value).trim()
  const shownRaw = raw.slice(0, 40)
  const numMatch = /-?\d+(?:[.,]\d+)?/.exec(raw.replace(',', '.'))
  if (!numMatch) {
    return { rating: null, scale: resolvedScale, warning: `RATING "${shownRaw}" IS NOT NUMERIC - LEFT BLANK` }
  }
  let n = Number(numMatch[0].replace(',', '.'))
  if (!Number.isFinite(n)) {
    return { rating: null, scale: resolvedScale, warning: `RATING "${shownRaw}" IS NOT NUMERIC - LEFT BLANK` }
  }
  // "4/5" or "8/10" carries its own scale.
  const slash = /(\d+(?:[.,]\d+)?)\s*(?:\/|out of)\s*(\d+(?:[.,]\d+)?)/i.exec(raw)
  let effectiveScale = resolvedScale
  if (slash) {
    const s = Number(slash[2].replace(',', '.'))
    if (Number.isFinite(s) && s > 0 && s <= 100) effectiveScale = Math.round(s)
    n = Number(slash[1].replace(',', '.'))
  }
  n = Math.round(n * 10) / 10
  if (effectiveScale == null) {
    // Without a scale the API caller must supply one; refuse to assume 5.
    return { rating: null, scale: null, warning: `RATING "${shownRaw}" HAS NO RATING SCALE - LEFT BLANK` }
  }
  if (!Number.isFinite(n) || n <= 0 || n > effectiveScale) {
    return {
      rating: null,
      scale: effectiveScale,
      warning: `RATING "${shownRaw}" IS OUTSIDE 1-${effectiveScale} - LEFT BLANK`,
    }
  }
  return { rating: n, scale: effectiveScale, warning: null }
}

export function ratingRatio(rating: number | null | undefined, scale: number | null | undefined): number | null {
  if (rating == null || scale == null || scale <= 0) return null
  return Math.max(0, Math.min(1, rating / scale))
}

/**
 * Validate a source URL. Only http(s) is stored — anything else becomes null
 * (never `javascript:`). Returns undefined when the value was non-empty but
 * invalid, so callers can surface a warning/error.
 */
export function normaliseFeedbackSourceUrl(value: unknown): string | null | undefined {
  if (value == null) return null
  const raw = String(value).trim()
  if (!raw) return null
  if (raw.length > 2000) return undefined
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    return url.toString()
  } catch {
    return undefined
  }
}

/**
 * Sanitise optional per-source subscores (e.g. DishCult Food/Service). Keeps
 * finite non-negative numbers under trimmed labels; drops anything invalid.
 * Returns null when nothing usable remains.
 */
export function parseFeedbackSubscores(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const out: Record<string, number> = {}
  let count = 0
  for (const [rawKey, rawValue] of Object.entries(value as Record<string, unknown>)) {
    if (count >= 20) break
    const key = rawKey.replace(/\s+/g, ' ').trim().slice(0, 40)
    if (!key) continue
    const n = typeof rawValue === 'number' ? rawValue : typeof rawValue === 'string' && rawValue.trim() ? Number(rawValue) : NaN
    if (!Number.isFinite(n) || n < 0 || n > 100) continue
    out[key] = Math.round(n * 100) / 100
    count += 1
  }
  return count > 0 ? out : null
}

/** The five dimensions in the real ResDiary feedback-report `Ratings` cell. */
export const FEEDBACK_REPORT_RATING_DIMENSIONS = [
  'Likely To Recommend',
  'Food And Drink',
  'Atmosphere',
  'Service',
  'Value For Money',
] as const

const FEEDBACK_RATING_LABEL_ALIASES: Record<string, string> = {
  'likely to recommend': 'Likely To Recommend',
  'food and drink': 'Food And Drink',
  atmosphere: 'Atmosphere',
  service: 'Service',
  'value for money': 'Value For Money',
}

function cleanRatingDimensionLabel(raw: string): string {
  const stripped = raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+rating$/i, '')
    .trim()
  return FEEDBACK_RATING_LABEL_ALIASES[stripped.toLowerCase()] ?? stripped
}

/** True only when the cell carries a recognised canonical dimension label. */
function isCompositeRatingsCell(raw: string): boolean {
  if (!raw.includes(':')) return false
  const canonical = FEEDBACK_REPORT_RATING_DIMENSIONS as readonly string[]
  return raw.split(',').some((rawSegment) => {
    const colon = rawSegment.indexOf(':')
    if (colon < 1) return false
    const label = cleanRatingDimensionLabel(rawSegment.slice(0, colon))
    return canonical.includes(label)
  })
}

export interface FeedbackRatingsCellResult {
  rating: number | null
  scale: number | null
  subscores: Record<string, number> | null
  warnings: string[]
}

/**
 * Parse a ratings cell. A plain rating ("4", "4/5") goes through
 * `parseFeedbackRating` unchanged. A composite `Label: value, ...` cell (the
 * real ResDiary feedback report `Ratings` column) parses each labelled
 * dimension against the scale, strips a trailing " Rating" from labels, and
 * averages the five canonical dimensions for the overall rating. All five must
 * be valid — anything missing/invalid warns and leaves the overall null rather
 * than guessing. The other four dimensions (plus any extra labelled dimensions)
 * become subscores.
 */
export function parseFeedbackRatingsCell(
  value: unknown,
  scale: number | null | undefined,
): FeedbackRatingsCellResult {
  const raw = value == null ? '' : String(value).trim()
  const resolvedScale =
    scale != null && Number.isFinite(scale) && scale > 0 && scale <= 100 ? Math.round(scale) : null
  if (!raw) return { rating: null, scale: resolvedScale, subscores: null, warnings: [] }
  if (!isCompositeRatingsCell(raw)) {
    const parsed = parseFeedbackRating(raw, resolvedScale)
    return {
      rating: parsed.rating,
      scale: parsed.scale,
      subscores: null,
      warnings: parsed.warning ? [parsed.warning] : [],
    }
  }

  const warnings: string[] = []
  const dimensions = new Map<string, number>()
  for (const rawSegment of raw.split(',')) {
    const segment = rawSegment.trim()
    if (!segment) continue
    const colon = segment.indexOf(':')
    if (colon < 1) {
      warnings.push(`RATING SEGMENT "${segment.slice(0, 40)}" IS NOT "LABEL: VALUE" - IGNORED`)
      continue
    }
    const label = cleanRatingDimensionLabel(segment.slice(0, colon))
    const valueText = segment.slice(colon + 1).trim()
    if (!label) {
      warnings.push(`RATING SEGMENT "${segment.slice(0, 40)}" HAS NO DIMENSION LABEL - IGNORED`)
      continue
    }
    if (!valueText) {
      warnings.push(`RATING DIMENSION "${label}" HAS NO VALUE - OMITTED`)
      continue
    }
    const parsed = parseFeedbackRating(valueText, resolvedScale)
    if (parsed.rating == null) {
      const reason = parsed.warning
        ? parsed.warning.replace(/^RATING /, '').replace(/ - LEFT BLANK$/, '')
        : 'IS NOT A VALID RATING'
      warnings.push(`RATING DIMENSION "${label}" ${reason} - OMITTED`)
      continue
    }
    if (dimensions.has(label)) {
      warnings.push(`RATING DIMENSION "${label}" APPEARS MORE THAN ONCE - FIRST VALUE USED`)
      continue
    }
    dimensions.set(label, parsed.rating)
  }

  if (dimensions.size === 0) {
    return { rating: null, scale: resolvedScale, subscores: null, warnings }
  }

  const canonical = FEEDBACK_REPORT_RATING_DIMENSIONS as readonly string[]
  const missing = canonical.filter((label) => !dimensions.has(label))
  let rating: number | null = null
  if (missing.length === 0) {
    const sum = canonical.reduce((total, label) => total + (dimensions.get(label) as number), 0)
    rating = Math.round((sum / canonical.length) * 10) / 10
  } else {
    warnings.push(`RATING DIMENSIONS MISSING (${missing.join(', ')}) - OVERALL RATING LEFT BLANK`)
  }

  const subscoreInput: Record<string, number> = {}
  for (const [label, score] of dimensions) {
    if (label === 'Likely To Recommend') continue
    subscoreInput[label] = score
  }

  return {
    rating,
    scale: resolvedScale,
    subscores: parseFeedbackSubscores(subscoreInput),
    warnings,
  }
}

export function formatRating(rating: number | null | undefined, scale: number | null | undefined): string {
  if (rating == null) return 'NO RATING'
  if (scale == null) return String(rating)
  return `${Number.isInteger(rating) ? rating : rating.toFixed(1)}/${scale}`
}

export type FeedbackStarSlot = 'full' | 'half' | 'empty'

export interface FeedbackStarRating {
  slots: FeedbackStarSlot[]
  label: string
}

/**
 * Map a rating onto a 5-star track. Only the 5- and 10-point scales are shown;
 * any other scale (or a missing rating/scale) stays numeric-only. Values snap
 * DOWN to the nearest half star so stars never overstate the score (the exact
 * numeric still sits beside them), and out-of-range values clamp to 5 slots.
 */
export function starRating(
  rating: number | null | undefined,
  scale: number | null | undefined,
): FeedbackStarRating | null {
  if (rating == null || scale == null) return null
  if (scale !== 5 && scale !== 10) return null
  if (!Number.isFinite(rating)) return null
  const value = Math.max(0, Math.min(1, rating / scale)) * 5
  const snapped = Math.floor(value * 2 + 1e-9) / 2
  const slots: FeedbackStarSlot[] = Array.from({ length: 5 }, (_, index) => {
    const filled = snapped - index
    if (filled >= 1) return 'full'
    if (filled >= 0.5) return 'half'
    return 'empty'
  })
  const numeric = Number.isInteger(rating) ? String(rating) : rating.toFixed(1)
  return { slots, label: `${numeric} out of ${scale} stars` }
}

// ─── Idempotency key ────────────────────────────────────────────────────────

function fnv1a64(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= c
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

function upperKey(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toUpperCase()
}

/** Normalise CRLF -> LF, trim and cap free text (shared by routes + CSV preview). */
export function cleanFeedbackText(value: unknown, max: number): string {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  return String(value).replace(/\r\n?/g, '\n').trim().slice(0, max)
}

/** Single-line variant: collapse whitespace and cap (shared by routes + CSV preview). */
export function cleanFeedbackLine(value: unknown, max: number): string {
  return cleanFeedbackText(value, max * 4).replace(/\s+/g, ' ').trim().slice(0, max)
}

export interface FeedbackKeyInput {
  source: string
  externalId?: string | null
  authorLabel?: string | null
  authorEmail?: string | null
  rating?: number | null
  ratingScale?: number | null
  receivedAt?: string | Date | null
  body?: string | null
  sourceUrl?: string | null
}

/**
 * Venue-scoped de-dupe key. The external id wins when the source supplies one;
 * otherwise a deterministic FNV-1a hash of the stable fields means the same
 * row re-imported from the same CSV produces the same key. Client-safe (no
 * node:crypto).
 */
export function buildFeedbackIdempotencyKey(input: FeedbackKeyInput): string {
  const source = upperKey(input.source) || 'OTHER'
  const external = String(input.externalId ?? '').trim()
  if (external) return `${source}:ext:${external}`
  const basis = [
    upperKey(input.authorLabel),
    String(input.authorEmail ?? '').trim().toLowerCase(),
    input.rating == null ? '' : String(input.rating),
    input.ratingScale == null ? '' : String(input.ratingScale),
    feedbackDayKey(input.receivedAt),
    String(input.body ?? '').replace(/\s+/g, ' ').trim().slice(0, 800).toLowerCase(),
    String(input.sourceUrl ?? '').trim().toLowerCase(),
  ].join('|')
  return `${source}:h:${fnv1a64(basis)}`
}

export interface FeedbackImportKeyFields {
  source: string
  externalId?: unknown
  authorLabel?: unknown
  authorEmail?: unknown
  rating?: number | null
  ratingScale?: number | null
  receivedAt?: string | Date | null
  body?: unknown
  sourceUrl?: unknown
}

/**
 * Shared idempotency key for CSV preview and commit. Applies the same field
 * cleaning + email/URL validation on both sides so preview and commit can
 * never disagree about whether a row is a duplicate.
 */
export function buildFeedbackImportIdempotencyKey(fields: FeedbackImportKeyFields): string {
  const emailRaw = cleanFeedbackLine(fields.authorEmail, 254).toLowerCase() || null
  const authorEmail = emailRaw && normaliseEmail(emailRaw) ? emailRaw : null
  const sourceUrl = normaliseFeedbackSourceUrl(fields.sourceUrl) ?? null
  return buildFeedbackIdempotencyKey({
    source: fields.source,
    externalId: cleanFeedbackLine(fields.externalId, 200) || null,
    authorLabel: cleanFeedbackLine(fields.authorLabel, 200) || null,
    authorEmail,
    rating: fields.rating ?? null,
    ratingScale: fields.ratingScale ?? null,
    receivedAt: fields.receivedAt ?? null,
    body: cleanFeedbackText(fields.body, FEEDBACK_MAX_BODY * 2),
    sourceUrl,
  })
}

// ─── Summary counts (inbox header) ──────────────────────────────────────────

export interface FeedbackCounts {
  total: number
  new: number
  needsResponse: number
  open: number
  risk: number
  responded: number
  resolved: number
  archived: number
}

export function summariseFeedbackCounts(
  items: { status?: string | null; riskFlag?: boolean | null; deletedAt?: Date | string | null }[],
): FeedbackCounts {
  const counts: FeedbackCounts = {
    total: 0,
    new: 0,
    needsResponse: 0,
    open: 0,
    risk: 0,
    responded: 0,
    resolved: 0,
    archived: 0,
  }
  for (const item of items) {
    if (item.deletedAt) continue
    counts.total += 1
    if (item.status === 'NEW') {
      counts.new += 1
      counts.open += 1
    } else if (item.status === 'TRIAGED' || item.status === 'NEEDS_RESPONSE') {
      counts.open += 1
    }
    if (item.status === 'NEEDS_RESPONSE') counts.needsResponse += 1
    if (item.status === 'RESPONDED') {
      counts.responded += 1
      counts.open += 1
    }
    if (item.status === 'RESOLVED') counts.resolved += 1
    if (item.status === 'ARCHIVED') counts.archived += 1
    if (item.riskFlag) counts.risk += 1
  }
  return counts
}
