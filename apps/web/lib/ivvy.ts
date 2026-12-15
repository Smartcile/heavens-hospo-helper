// ── iVvy (read-only) ─────────────────────────────────────────────────────────
// Pure helpers for the read-only iVvy integration (#233). No Prisma, no DB —
// request signing, tolerant response parsing, status maps and the deterministic
// mapping from iVvy records to CalendarEvent fields.
//
// IMPORTANT: this module imports `node:crypto` for MD5 / HMAC-SHA1. It is
// server-only in practice (like `woo-oauth.ts`); client components must not
// import it. The settings/BEO UI receives already-mapped labels from the API.
//
// API shape (verified against iVvy docs, 2026-12):
//   • every call is  POST https://{host}/api/1.0/{namespace}?action={action}
//   • headers        X-Api-Authorization: IWS <key>:<signature>
//                    Content-MD5, Content-Type, IVVY-Date, X-Api-Version: 1.0
//   • list actions REQUIRE `perPage` alongside `start`; page with
//     `start` + `meta.totalResults` (collections cap at 100 per page)
//   • filters are flat modifier keys inside `filter`, never a nested object:
//       { filter: { dateEventStart__GREATERTHAN: '…', dateEventStart__LESSTHAN: '…' } }
//   • the signature is HEX HMAC-SHA1 over iVvy's documented canonical string:
//       {method}{contentSign}{date}{requestString}{apiVersion}{ivvyHeaders}
//     — a lowercased concatenation, NOT newline-joined:
//       method        = `post` (lowercase)
//       contentSign   = Content-MD5 + Content-Type
//       date          = empty when the IVVY-Date header carries the date
//       requestString = /api/1.0/{namespace}?action={action} (no host)
//       apiVersion    = 1.0
//       ivvyHeaders   = every IVVY* header, dashes/underscores removed,
//                       lowercased, alphabetical, joined with `&`
//     The WHOLE string is lowercased before signing. Base64 is rejected
//     (401 / specificCode 23002).
//   • IVVY-Date is `YYYY-MM-DD HH:mm:ss` in UTC — never an ISO timestamp.
//   • BEO `file.url` is a pre-signed S3 link valid for five minutes and may be
//     null while the PDF is still being built.

import { createHash, createHmac } from 'node:crypto'

export const IVVY_DEFAULT_HOST = 'api.ap-southeast-2.ivvy.com'
export const IVVY_API_VERSION = '1.0'
export const IVVY_PAGE_SIZE = 100

/** Status maps exactly as documented by iVvy. */
export const IVVY_BOOKING_STATUS: Record<number, string> = {
  1: 'PROSPECTIVE',
  2: 'TENTATIVE',
  3: 'CONFIRMED',
  4: 'CANCELLED',
  5: 'ORDERING',
  8: 'NOT ACCEPTED',
  9: 'PROSPECTIVE HOLD',
}

export const IVVY_BEO_STATUS: Record<number, string> = {
  1: 'BUILDING',
  2: 'BUILDING ERROR',
  3: 'DRAFT',
  4: 'GENERATED',
  5: 'SENT',
  8: 'COMPLETED',
  9: 'FINALISED',
}

/** BEO `beoType` exactly as documented (a number, not a name). */
export const IVVY_BEO_TYPE: Record<number, string> = {
  3: 'BOOKING BEO',
  6: 'SESSION BEO',
  11: 'E-BOOKING BEO',
  12: 'E-SESSION BEO',
}

/** Default booking statuses to import: prospective, tentative, confirmed, ordering. */
export const IVVY_DEFAULT_INCLUDE_STATUSES = [1, 2, 3, 5]

export const IVVY_SESSION_UID_PREFIX = 'ivvy-session-'
export const IVVY_BLOCKOUT_UID_PREFIX = 'ivvy-blockout-'

export function bookingStatusLabel(status: number | null | undefined): string | null {
  if (status == null) return null
  return IVVY_BOOKING_STATUS[status] ?? `STATUS ${status}`
}

export function beoStatusLabel(status: number | null | undefined): string | null {
  if (status == null) return null
  return IVVY_BEO_STATUS[status] ?? `STATUS ${status}`
}

/**
 * Readable label for a BEO type. iVvy returns a NUMBER (3 / 6 / 11 / 12); older
 * rows may carry a name, which passes straight through. Accepted as `unknown`
 * because it reads a tolerant field.
 */
export function beoTypeLabel(type: unknown): string | null {
  if (typeof type === 'number' && Number.isInteger(type) && type > 0) {
    return IVVY_BEO_TYPE[type] ?? `TYPE ${type}`
  }
  if (typeof type === 'string') {
    const trimmed = type.trim()
    if (!trimmed) return null
    const n = Number(trimmed)
    if (Number.isInteger(n) && n > 0) return IVVY_BEO_TYPE[n] ?? `TYPE ${n}`
    return trimmed
  }
  return null
}

/**
 * `includeStatuses` sanitising: whole numbers only, deduped, sorted. Cancelled
 * (4) is never stored — the sync always skips cancelled bookings.
 */
export function normaliseIncludeStatuses(input: unknown): number[] {
  const raw = Array.isArray(input) ? input : IVVY_DEFAULT_INCLUDE_STATUSES
  const out = new Set<number>()
  for (const value of raw) {
    const n = typeof value === 'number' ? value : Number(value)
    if (!Number.isInteger(n) || n <= 0 || n === 4) continue
    if (!IVVY_BOOKING_STATUS[n]) continue
    out.add(n)
  }
  return [...out].sort((a, b) => a - b)
}

/**
 * Whether a booking status is in the configured set. `includeStatuses` is an
 * explicit allow-list: an EMPTY list means "import nothing" (the settings UI
 * warns about it). Null/unknown statuses are imported only when at least one
 * status is selected, so an accidental empty save can never silently import
 * the default set. Cancelled (4) is always skipped.
 */
export function bookingIncluded(status: number | null, includeStatuses: number[]): boolean {
  if (includeStatuses.length === 0) return false
  if (status == null) return true
  if (status === 4) return false
  return includeStatuses.includes(status)
}

// ── Hosts ────────────────────────────────────────────────────────────────────

/**
 * Normalise and validate an iVvy host. Only `*.ivvy.com` hosts are accepted so
 * the stored API key can never be sent to an arbitrary server. Returns null on
 * anything else (callers surface a 422).
 */
export function normaliseIvvyHost(input: unknown): string | null {
  if (typeof input !== 'string') return null
  let host = input.trim().toLowerCase()
  if (!host) return null
  host = host.replace(/^https?:\/\//, '')
  host = host.replace(/\/.*$/, '')
  if (!/^[a-z0-9.-]+$/.test(host)) return null
  if (!/(^|\.)ivvy\.com$/.test(host)) return null
  return host
}

// ── Signing ──────────────────────────────────────────────────────────────────

export function md5Hex(value: string): string {
  return createHash('md5').update(value, 'utf8').digest('hex')
}

export function hmacSha1Hex(secret: string, value: string): string {
  return createHmac('sha1', secret).update(value, 'utf8').digest('hex')
}

export interface IvvyCanonicalParts {
  /** HTTP method — `post` for every iVvy action (the whole string is lowercased). */
  method: string
  contentMd5: string
  contentType: string
  /** Empty when the `IVVY-Date` header carries the date. */
  date?: string
  /** Path plus query, e.g. `/api/1.0/venue?action=getVenueList`. Never the host. */
  resource: string
  /** `X-Api-Version`; defaults to 1.0. */
  apiVersion?: string
  /** Headers that start with `IVVY` (e.g. `IVVY-Date`). Other headers are ignored. */
  ivvyHeaders?: Record<string, string>
}

function ivvyHeaderSegment(headers: Record<string, string> | undefined): string {
  if (!headers) return ''
  const pairs: Array<[string, string]> = []
  for (const [key, value] of Object.entries(headers)) {
    const normalised = key.replace(/[-_]/g, '').toLowerCase()
    if (!normalised.startsWith('ivvy')) continue
    pairs.push([normalised, value])
  }
  pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return pairs.map(([key, value]) => `${key}=${value}`).join('&')
}

/**
 * The documented iVvy signing string. It is a **lowercased concatenation**, not
 * a newline-joined AWS-style string:
 *
 *   {method}{contentMd5 + contentType}{date}{requestString}{apiVersion}{ivvyHeaders}
 *
 * `date` is empty because the date travels in the `IVVY-Date` header, which is
 * folded into the final `ivvydate=…` segment.
 */
export function ivvyCanonicalString(parts: IvvyCanonicalParts): string {
  const raw = [
    parts.method,
    `${parts.contentMd5}${parts.contentType}`,
    parts.date ?? '',
    parts.resource,
    parts.apiVersion ?? IVVY_API_VERSION,
    ivvyHeaderSegment(parts.ivvyHeaders),
  ].join('')
  return raw.toLowerCase()
}

/** `IVVY-Date` header value: `YYYY-MM-DD HH:mm:ss` in UTC. */
export function ivvyDateHeader(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())} ${pad(
    now.getUTCHours(),
  )}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}`
}

export interface IvvyRequestInput {
  host: string
  apiKey: string
  apiSecret: string
  /** `venue` (bookings/sessions/blockouts/spaces/BEOs). No write namespace is used. */
  namespace: string
  action: string
  /** JSON request body; serialised deterministically (key order as given). */
  params?: Record<string, unknown>
  /** Injectable for deterministic tests. */
  now?: Date
}

export interface IvvyRequestPlan {
  url: string
  method: 'POST'
  body: string
  headers: Record<string, string>
}

/**
 * Build a fully signed request. `Content-Type` is fixed to `application/json`
 * — the canonical string must use exactly the value sent.
 */
export function buildIvvyRequest(input: IvvyRequestInput): IvvyRequestPlan {
  const host = normaliseIvvyHost(input.host)
  if (!host) throw new Error('INVALID IVVY HOST')
  const date = ivvyDateHeader(input.now ?? new Date())
  const body = JSON.stringify(input.params ?? {})
  const contentType = 'application/json'
  const contentMd5 = md5Hex(body)
  const resource = `/api/1.0/${input.namespace}?action=${encodeURIComponent(input.action)}`
  const signature = hmacSha1Hex(
    input.apiSecret,
    ivvyCanonicalString({
      method: 'post',
      contentMd5,
      contentType,
      date: '',
      resource,
      apiVersion: IVVY_API_VERSION,
      ivvyHeaders: { 'IVVY-Date': date },
    }),
  )

  return {
    url: `https://${host}${resource}`,
    method: 'POST',
    body,
    headers: {
      'Content-Type': contentType,
      'Content-MD5': contentMd5,
      'IVVY-Date': date,
      'X-Api-Version': IVVY_API_VERSION,
      'X-Api-Authorization': `IWS ${input.apiKey}:${signature}`,
    },
  }
}

// ── Errors ───────────────────────────────────────────────────────────────────

export interface IvvyErrorInfo {
  status: number
  code: string | null
  message: string
}

/**
 * Read `{ status, code, message }` from an unknown error without `instanceof`.
 * Next.js can load `ivvy.server` more than once (route bundles, hot reload), and
 * a duplicated `IvvyApiError` class fails an `instanceof` check across copies.
 * iVvy's `specificCode` (e.g. 23002) is surfaced separately from the HTTP status.
 */
export function ivvyErrorInfo(error: unknown): IvvyErrorInfo {
  const record =
    typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : null
  const status =
    typeof record?.status === 'number' && Number.isFinite(record.status) ? record.status : 0
  const rawCode = record?.code ?? record?.specificCode
  const code = rawCode == null || rawCode === '' ? null : String(rawCode)
  const message =
    typeof record?.message === 'string' && record.message.trim()
      ? record.message.trim()
      : typeof error === 'string' && error.trim()
        ? error.trim()
        : 'UNKNOWN ERROR'
  return { status, code, message }
}

// ── Paging ───────────────────────────────────────────────────────────────────

/** Offset for a zero-based page index (the API pages by `start`). */
export function ivvyPageStart(pageIndex: number): number {
  if (!Number.isFinite(pageIndex) || pageIndex < 0) return 0
  return Math.floor(pageIndex) * IVVY_PAGE_SIZE
}

/**
 * Next `start` offset, or null when the collection is exhausted. When the API
 * reports `meta.totalResults` use it; otherwise a full page means "maybe more"
 * and a short page means done.
 */
export function ivvyNextStart(
  totalResults: number | null,
  start: number,
  received: number,
): number | null {
  if (received <= 0) return null
  const next = start + received
  if (totalResults != null) return next < totalResults ? next : null
  return received >= IVVY_PAGE_SIZE ? next : null
}

export type IvvyRecord = Record<string, unknown>

export interface IvvyEnvelope {
  rows: IvvyRecord[]
  totalResults: number | null
}

function isRecord(value: unknown): value is IvvyRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Tolerant envelope parser. iVvy returns `{ data: [...], meta: { totalResults } }`
 * but the docs (and some endpoints) also use `result` / `items`, and a bare
 * array. Never throws — a malformed payload is an empty page.
 */
export function parseIvvyEnvelope(payload: unknown): IvvyEnvelope {
  if (Array.isArray(payload)) return { rows: payload.filter(isRecord), totalResults: null }
  if (!isRecord(payload)) return { rows: [], totalResults: null }

  let rows: IvvyRecord[] = []
  for (const key of ['data', 'result', 'items', 'results', 'rows']) {
    const value = payload[key]
    if (Array.isArray(value)) {
      rows = value.filter(isRecord)
      break
    }
    if (isRecord(value) && Array.isArray(value.rows)) {
      rows = value.rows.filter(isRecord)
      break
    }
  }

  const meta = isRecord(payload.meta) ? payload.meta : isRecord(payload.pagination) ? payload.pagination : null
  const totalRaw = meta?.totalResults ?? meta?.total ?? payload.totalResults ?? payload.total
  const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) ? totalRaw : null
  return { rows, totalResults: total != null && total >= 0 ? total : null }
}

// ── Tolerant field access ────────────────────────────────────────────────────

function valueAt(record: IvvyRecord, path: string): unknown {
  const parts = path.split('.')
  let current: unknown = record
  for (const part of parts) {
    if (!isRecord(current)) return undefined
    current = current[part]
  }
  return current
}

export function readField(record: IvvyRecord, keys: string[]): unknown {
  for (const key of keys) {
    const value = valueAt(record, key)
    if (value !== undefined && value !== null && value !== '') return value
  }
  return undefined
}

export function readString(record: IvvyRecord, keys: string[]): string | null {
  const value = readField(record, keys)
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || null
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

export function readNumber(record: IvvyRecord, keys: string[]): number | null {
  const value = readField(record, keys)
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function readId(record: IvvyRecord, keys: string[]): number | null {
  const n = readNumber(record, keys)
  return n != null && Number.isInteger(n) && n > 0 ? n : null
}

// ── Wall-clock parsing ───────────────────────────────────────────────────────

const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/
const TIME_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/

/** True when the value carries a time component, not just a date. */
export function hasTimeComponent(value: string | null | undefined): boolean {
  if (!value) return false
  return DATE_TIME_RE.test(value.trim()) && /[T ]\d{2}:\d{2}/.test(value.trim())
}

/**
 * Parse an iVvy timestamp as a VENUE WALL-CLOCK value stored in UTC parts — the
 * same convention as `lib/ical.ts` / `external-sync.ts`. Any offset in the
 * source value is deliberately ignored: iVvy returns event times in the venue's
 * own local time, and the calendar stores local wall clock.
 */
export function parseIvvyWallClock(value: string | null | undefined): Date | null {
  if (!value) return null
  const match = DATE_TIME_RE.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = match[4] ? Number(match[4]) : 0
  const minute = match[5] ? Number(match[5]) : 0
  const second = match[6] ? Number(match[6]) : 0
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second))
}

/** `YYYY-MM-DD` from a wall-clock date (UTC parts). */
export function wallClockDateKey(value: Date): string {
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-${String(
    value.getUTCDate(),
  ).padStart(2, '0')}`
}

/** `HH:mm` from a wall-clock date (UTC parts). */
export function wallClockTime(value: Date): string {
  return `${String(value.getUTCHours()).padStart(2, '0')}:${String(value.getUTCMinutes()).padStart(2, '0')}`
}

/** Venue-local date key for an instant (used for the sync window / cron marker). */
export function venueDateKey(now: Date, timezone: string): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const parts = fmt.formatToParts(now)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '01'
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** Add (or subtract) whole days to a `YYYY-MM-DD` key. */
export function addDaysToKey(key: string, days: number): string {
  const [y, m, d] = key.split('-').map(Number)
  const date = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1))
  date.setUTCDate(date.getUTCDate() + days)
  return wallClockDateKey(date)
}

export interface IvvyWindow {
  /** Inclusive first date, `YYYY-MM-DD` venue-local. */
  from: string
  /** Inclusive last date, `YYYY-MM-DD` venue-local. */
  to: string
}

export function ivvyWindow(
  now: Date,
  timezone: string,
  pastDays: number,
  futureDays: number,
): IvvyWindow {
  const today = venueDateKey(now, timezone)
  const back = Math.max(0, Math.min(3650, Math.round(pastDays)))
  const forward = Math.max(0, Math.min(3650, Math.round(futureDays)))
  return { from: addDaysToKey(today, -back), to: addDaysToKey(today, forward) }
}

/**
 * A date-range filter as iVvy documents it: FLAT modifier keys inside `filter`
 * (`field__GREATERTHAN` / `field__LESSTHAN`), never a nested object per field.
 * Values use the iVvy timestamp format (venue-local date + time).
 */
export function ivvyDateRangeFilter(
  field: string,
  from: string,
  to: string,
): Record<string, string> {
  return {
    [`${field}__GREATERTHAN`]: `${from} 00:00:00`,
    [`${field}__LESSTHAN`]: `${to} 23:59:59`,
  }
}

// ── Records ──────────────────────────────────────────────────────────────────

export interface IvvyBookingRecord {
  id: number
  code: string | null
  name: string
  status: number | null
  dateStart: string | null
  dateEnd: string | null
  contactName: string | null
  contactEmail: string | null
  contactPhone: string | null
  guestCount: number | null
}

export function parseIvvyBooking(raw: IvvyRecord): IvvyBookingRecord | null {
  const id = readId(raw, ['id', 'bookingId', 'booking.id'])
  if (id == null) return null
  const first = readString(raw, ['contactFirstName', 'contact.firstName'])
  const last = readString(raw, ['contactLastName', 'contact.lastName'])
  const combined = [first, last].filter(Boolean).join(' ').trim()
  return {
    id,
    code: readString(raw, ['code', 'bookingCode', 'reference', 'number']),
    name:
      readString(raw, ['name', 'bookingName', 'eventName', 'title']) ??
      readString(raw, ['contactName', 'contact.name']) ??
      `BOOKING ${id}`,
    status: readNumber(raw, ['currentStatus', 'status', 'statusId', 'bookingStatus']),
    dateStart: readString(raw, ['dateEventStart', 'dateStart', 'eventDate', 'startDate', 'start']),
    dateEnd: readString(raw, ['dateEventEnd', 'dateEnd', 'eventEnd', 'endDate', 'end']),
    contactName: readString(raw, ['contactName', 'contact.name']) ?? (combined || null),
    contactEmail: readString(raw, ['contactEmail', 'contact.email', 'email']),
    contactPhone: readString(raw, ['contactPhone', 'contact.phone', 'phone', 'contactMobile']),
    guestCount: readNumber(raw, [
      'guestNumber',
      'guestCount',
      'pax',
      'numberOfGuests',
      'guests',
      'totalGuests',
    ]),
  }
}

/** Attendee counts a session carries (expected / agreed / guaranteed / set / actual). */
export interface IvvySessionAttendees {
  expected: number | null
  agreed: number | null
  guaranteed: number | null
  set: number | null
  actual: number | null
}

export interface IvvySessionRecord {
  id: number
  bookingId: number | null
  spaceId: number | null
  name: string | null
  dateStart: string | null
  dateEnd: string | null
  startTime: string | null
  endTime: string | null
  /** `expectedAttendees` … `actualAttendees`; the booking list carries no pax. */
  attendees: IvvySessionAttendees
  /** Embedded booking when `includeBookingDetails` was requested. */
  booking: IvvyBookingRecord | null
}

export function parseIvvySession(raw: IvvyRecord): IvvySessionRecord | null {
  const id = readId(raw, ['id', 'sessionId'])
  if (id == null) return null
  const embedded = isRecord(raw.booking) ? parseIvvyBooking(raw.booking) : null
  return {
    id,
    bookingId: readId(raw, ['bookingId', 'booking.id', 'booking.bookingId']),
    spaceId: readId(raw, [
      'spaceId',
      'functionSpaceId',
      'space.id',
      'roomId',
      'room.id',
      'locationId',
    ]),
    name: readString(raw, ['name', 'title', 'description']),
    dateStart: readString(raw, ['startDate', 'dateStart', 'start', 'startDateTime', 'date', 'from']),
    dateEnd: readString(raw, ['endDate', 'dateEnd', 'end', 'endDateTime', 'to']),
    startTime: readString(raw, ['startTime', 'timeStart']),
    endTime: readString(raw, ['endTime', 'timeEnd']),
    attendees: {
      expected: readNumber(raw, ['expectedAttendees']),
      agreed: readNumber(raw, ['agreedAttendees']),
      guaranteed: readNumber(raw, ['guaranteedAttendees']),
      set: readNumber(raw, ['setAttendees']),
      actual: readNumber(raw, ['actualAttendees']),
    },
    booking: embedded,
  }
}

/**
 * Pax for a session: the first attendee count iVvy reports, else null so the
 * caller can fall back to the booking's guest count.
 */
export function sessionPax(session: Pick<IvvySessionRecord, 'attendees'>): number | null {
  const a = session.attendees
  return a.expected ?? a.agreed ?? a.guaranteed ?? a.set ?? a.actual
}

export interface IvvyBlockoutRecord {
  id: number
  spaceId: number | null
  name: string
  description: string | null
  dateStart: string | null
  dateEnd: string | null
  startTime: string | null
  endTime: string | null
  allDay: boolean
}

export function parseIvvyBlockout(raw: IvvyRecord): IvvyBlockoutRecord | null {
  const id = readId(raw, ['id', 'blockoutId'])
  if (id == null) return null
  return {
    id,
    spaceId: readId(raw, ['spaceId', 'functionSpaceId', 'space.id', 'roomId', 'room.id']),
    name:
      readString(raw, ['name', 'title', 'description', 'reason']) ??
      `BLOCKOUT ${id}`,
    description: readString(raw, ['description', 'notes', 'reason', 'comment']),
    dateStart: readString(raw, ['startDate', 'dateStart', 'start', 'dateFrom', 'from', 'date']),
    dateEnd: readString(raw, ['endDate', 'dateEnd', 'end', 'dateTo', 'to']),
    startTime: readString(raw, ['startTime', 'timeStart']),
    endTime: readString(raw, ['endTime', 'timeEnd']),
    allDay: raw.allDay === true || raw.isAllDay === true,
  }
}

export interface IvvySpaceRecord {
  id: number
  name: string
}

export function parseIvvySpace(raw: IvvyRecord): IvvySpaceRecord | null {
  const id = readId(raw, ['id', 'spaceId', 'functionSpaceId'])
  if (id == null) return null
  return {
    id,
    name: readString(raw, ['name', 'title', 'spaceName']) ?? `SPACE ${id}`,
  }
}

// ── Sessions / blockouts → CalendarEvent fields ──────────────────────────────

export interface IvvyCalendarEventFields {
  uid: string
  title: string
  description: string | null
  location: string | null
  startsAt: Date
  endsAt: Date | null
  allDay: boolean
  pax: number | null
  areaId: string | null
}

export function ivvySessionUid(bookingId: number, sessionId: number): string {
  return `${IVVY_SESSION_UID_PREFIX}${bookingId}-${sessionId}`
}

export function ivvyBlockoutUid(blockoutId: number): string {
  return `${IVVY_BLOCKOUT_UID_PREFIX}${blockoutId}`
}

/** Booking id encoded in an IVVY session uid, or null. */
export function bookingIdFromUid(uid: string): number | null {
  const match = new RegExp(`^${IVVY_SESSION_UID_PREFIX}(\\d+)-(\\d+)$`).exec(uid)
  return match ? Number(match[1]) : null
}

export interface IvvySessionDedupeKey {
  bookingId: number
  spaceId: number | null
  sessionId: number
  startsAt: Date
  endsAt: Date | null
}

export interface IvvySessionDedupeResult<T> {
  kept: T[]
  dropped: T[]
  duplicateSessions: number
}

/**
 * Collapse vendor-returned duplicate sessions for the same booking + space +
 * identical start/end, keeping the lowest session id. Sessions in different
 * rooms or at different times all stay. Pure and deterministic.
 */
export function dedupeIvvySessions<T extends IvvySessionDedupeKey>(
  sessions: T[],
): IvvySessionDedupeResult<T> {
  const keyOf = (session: T): string => {
    const end = session.endsAt ? session.endsAt.getTime() : 'null'
    return `${session.bookingId}:${session.spaceId ?? 'null'}:${session.startsAt.getTime()}:${end}`
  }
  const chosenByKey = new Map<string, number>()
  sessions.forEach((session, index) => {
    const key = keyOf(session)
    const existing = chosenByKey.get(key)
    if (existing === undefined) {
      chosenByKey.set(key, index)
    } else if (session.sessionId < sessions[existing].sessionId) {
      chosenByKey.set(key, index)
    }
  })
  const keep = new Set(chosenByKey.values())
  const kept: T[] = []
  const dropped: T[] = []
  sessions.forEach((session, index) => {
    if (keep.has(index)) kept.push(session)
    else dropped.push(session)
  })
  return { kept, dropped, duplicateSessions: dropped.length }
}

/** Session start: dateStart (with time) or the date plus `startTime`. */
export function sessionDate(date: string | null, time: string | null): Date | null {
  const parsed = parseIvvyWallClock(date)
  if (!parsed) return null
  if (hasTimeComponent(date)) return parsed
  const timeMatch = time ? TIME_RE.exec(time.trim()) : null
  if (!timeMatch) return parsed
  const hour = Number(timeMatch[1])
  const minute = Number(timeMatch[2])
  const second = timeMatch[3] ? Number(timeMatch[3]) : 0
  if (hour > 23 || minute > 59) return parsed
  return new Date(
    Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate(), hour, minute, second),
  )
}

function line(label: string, value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim()
  return trimmed ? `${label}: ${trimmed}` : null
}

function describeBooking(
  booking: IvvyBookingRecord,
  beoNumbers: string[],
  pax: number | null,
): string | null {
  const contact = [booking.contactName, booking.contactEmail, booking.contactPhone]
    .filter(Boolean)
    .join(' · ')
  const lines = [
    line('BOOKING', booking.code ?? String(booking.id)),
    line('STATUS', bookingStatusLabel(booking.status)),
    line('CONTACT', contact),
    line('PAX', pax == null ? null : String(pax)),
    line('BEO', beoNumbers.length ? beoNumbers.join(', ') : null),
  ].filter((l): l is string => Boolean(l))
  return lines.length ? lines.join('\n') : null
}

/**
 * One CalendarEvent per session. Title = booking name, description carries the
 * code / status / contact / pax / BEO numbers the calendar detail shows. Pax is
 * the session's attendee count, falling back to the booking's guest count.
 */
export function mapIvvySessionToEvent(input: {
  booking: IvvyBookingRecord
  session: IvvySessionRecord
  areaId: string | null
  spaceName?: string | null
  beoNumbers?: string[]
}): IvvyCalendarEventFields | null {
  const startsAt = sessionDate(input.session.dateStart, input.session.startTime)
  if (!startsAt) return null
  const endsAt = sessionDate(input.session.dateEnd, input.session.endTime)
  const pax = sessionPax(input.session) ?? input.booking.guestCount
  return {
    uid: ivvySessionUid(input.booking.id, input.session.id),
    title: (input.booking.name || input.session.name || `BOOKING ${input.booking.id}`)
      .trim()
      .toUpperCase(),
    description: describeBooking(input.booking, input.beoNumbers ?? [], pax),
    location: input.spaceName?.trim() || null,
    startsAt,
    endsAt,
    allDay: false,
    pax,
    areaId: input.areaId,
  }
}

/** True for a blockout covering the whole day (00:00 → 23:59). */
export function isAllDayBlockout(start: Date, end: Date | null): boolean {
  if (end == null) return false
  return (
    start.getUTCHours() === 0 &&
    start.getUTCMinutes() === 0 &&
    start.getUTCSeconds() === 0 &&
    end.getUTCHours() === 23 &&
    end.getUTCMinutes() === 59
  )
}

/** One CalendarEvent per blockout, titled `BLOCKED — <name>`. */
export function mapIvvyBlockoutToEvent(input: {
  blockout: IvvyBlockoutRecord
  areaId: string | null
  spaceName?: string | null
}): IvvyCalendarEventFields | null {
  const startsAt = sessionDate(input.blockout.dateStart, input.blockout.startTime)
  if (!startsAt) return null
  const endsAt = sessionDate(input.blockout.dateEnd, input.blockout.endTime)
  return {
    uid: ivvyBlockoutUid(input.blockout.id),
    title: `BLOCKED — ${input.blockout.name}`.toUpperCase(),
    description: input.blockout.description?.trim() || null,
    location: input.spaceName?.trim() || null,
    startsAt,
    endsAt,
    allDay: input.blockout.allDay || isAllDayBlockout(startsAt, endsAt),
    pax: null,
    areaId: input.areaId,
  }
}

/** True when a wall-clock date falls inside the (inclusive) window keys. */
export function withinWindow(date: Date, window: IvvyWindow): boolean {
  const key = wallClockDateKey(date)
  return key >= window.from && key <= window.to
}

// ── BEO documents ────────────────────────────────────────────────────────────

export interface IvvyBeoRecord {
  id: number
  bookingId: number | null
  beoNumber: string
  beoType: string | null
  templateName: string | null
  status: number | null
  version: string | null
  /** Pre-signed download URL — valid for ~5 minutes, never stored. */
  url: string | null
  filename: string | null
}

export function parseIvvyBeo(raw: IvvyRecord): IvvyBeoRecord | null {
  const id = readId(raw, ['id', 'beoId', 'bookingBeoId'])
  if (id == null) return null
  const versionRaw = readField(raw, ['version', 'versionNumber', 'revision'])
  const version =
    typeof versionRaw === 'number'
      ? String(versionRaw)
      : typeof versionRaw === 'string' && versionRaw.trim()
        ? versionRaw.trim()
        : null
  return {
    id,
    bookingId: readId(raw, ['bookingId', 'booking.id', 'booking.bookingId']),
    beoNumber:
      readString(raw, ['beoNumber', 'number', 'code', 'beoNumberText']) ?? `BEO ${id}`,
    beoType: beoTypeLabel(readField(raw, ['beoType', 'type', 'beoTypeName'])),
    templateName: readString(raw, ['templateName', 'template', 'template.name']),
    status: readNumber(raw, ['status', 'statusId']),
    version,
    url: readString(raw, ['file.url', 'fileUrl', 'url', 'documentUrl', 'file.downloadUrl']),
    filename: readString(raw, ['file.filename', 'fileName', 'file.name', 'documentName']),
  }
}

/** The newest BEO (highest version, then id) — latest only, no history. */
export function pickLatestBeo(rows: IvvyBeoRecord[]): IvvyBeoRecord | null {
  let best: IvvyBeoRecord | null = null
  for (const row of rows) {
    if (!best) {
      best = row
      continue
    }
    const bestVersion = Number(best.version ?? '0')
    const rowVersion = Number(row.version ?? '0')
    const rowIsNewer =
      row.version != null && !Number.isNaN(rowVersion) && !Number.isNaN(bestVersion)
        ? rowVersion > bestVersion
        : false
    if (rowIsNewer || (row.version == null && best.version == null && row.id > best.id)) {
      best = row
    }
  }
  return best
}

/** Safe filename for a BEO document: `<beoNumber>.pdf` with path chars removed. */
export function beoStorageFilename(beo: Pick<IvvyBeoRecord, 'id' | 'beoNumber'>): string {
  const base = beo.beoNumber
    .trim()
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 80)
  return `${base || `beo-${beo.id}`}.pdf`
}

/**
 * Whether a BEO must be downloaded again. The file is the source of truth: a
 * missing file always downloads. A remote version equal to the stored one is
 * unchanged. When the vendor omits the version we keep the cached copy rather
 * than re-downloading every run (documented conservative choice).
 */
export function beoNeedsDownload(
  remoteVersion: string | null,
  storedVersion: string | null,
  fileExists: boolean,
): boolean {
  if (!fileExists) return true
  if (remoteVersion == null) return false
  return remoteVersion !== storedVersion
}

/**
 * `now` for the daily sync. Returns true when the venue's last sync was not on
 * today's venue-local date — the persisted once-a-day marker.
 */
export function ivvySyncDue(
  lastSyncAt: Date | null | undefined,
  now: Date,
  timezone: string,
): boolean {
  if (!lastSyncAt) return true
  return venueDateKey(lastSyncAt, timezone) !== venueDateKey(now, timezone)
}

export interface IvvyBookingDescription {
  code: string | null
  status: string | null
  contact: string | null
  pax: string | null
  beoNumbers: string[]
}

/** Read back the summary lines `describeBooking` writes into a session event. */
export function parseIvvyBookingDescription(description: string | null): IvvyBookingDescription {
  const out: IvvyBookingDescription = {
    code: null,
    status: null,
    contact: null,
    pax: null,
    beoNumbers: [],
  }
  for (const raw of (description ?? '').split('\n')) {
    const line = raw.trim()
    const match = /^([A-Z]+):\s*(.+)$/.exec(line)
    if (!match) continue
    const key = match[1]
    const value = match[2].trim()
    if (key === 'BOOKING') out.code = value
    else if (key === 'STATUS') out.status = value
    else if (key === 'CONTACT') out.contact = value
    else if (key === 'PAX') out.pax = value
    else if (key === 'BEO') out.beoNumbers = value.split(',').map((s) => s.trim()).filter(Boolean)
  }
  return out
}
