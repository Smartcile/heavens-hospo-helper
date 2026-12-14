// Staff licence register — pure rules shared by the admin register, the staff
// licence modal, the calendar lane and the dashboard ATTENTION line.
// Prisma-free on purpose: every one of those surfaces is (or feeds) a client
// component, and importing the server half would drag the pg driver into the
// browser bundle.
//
// A licence is a personal credential with an optional expiry date, typed by the
// venue's own catalogue (`LicenceType`). The app records and reminds — it makes
// no legal/verification claim; the type names are plain certificate labels.
//
// Status is judged against the VENUE-LOCAL calendar day (`getTodayDate` on the
// server, passed down as `today`). The expiry day itself is still valid until
// end of day, but it is flagged EXPIRES_TODAY.

import { formatDateDMY } from './date-nav'

export const LICENCE_NAME_MAX = 80
export const LICENCE_AUTHORITY_MAX = 120
export const LICENCE_NUMBER_MAX = 60
export const LICENCE_NOTES_MAX = 1000
export const LICENCE_REMINDER_MAX = 365
/** Certificate PDF size cap (matches the guide/event attachment policy). */
export const LICENCE_PDF_MAX_BYTES = 25 * 1024 * 1024

export type LicenceCategory = 'ALCOHOL' | 'FOOD_SAFETY' | 'OTHER'
export type LicenceStatus = 'EXPIRED' | 'EXPIRES_TODAY' | 'EXPIRING' | 'VALID' | 'NO_EXPIRY'

export const LICENCE_CATEGORIES: { key: LicenceCategory; label: string }[] = [
  { key: 'ALCOHOL', label: 'ALCOHOL' },
  { key: 'FOOD_SAFETY', label: 'FOOD SAFETY' },
  { key: 'OTHER', label: 'OTHER' },
]

export function isLicenceCategory(value: unknown): value is LicenceCategory {
  return typeof value === 'string' && LICENCE_CATEGORIES.some((c) => c.key === value)
}

export function licenceCategoryLabel(category: string): string {
  return LICENCE_CATEGORIES.find((c) => c.key === category)?.label ?? 'OTHER'
}

export const LICENCE_STATUSES: LicenceStatus[] = [
  'EXPIRED',
  'EXPIRES_TODAY',
  'EXPIRING',
  'VALID',
  'NO_EXPIRY',
]

export function isLicenceStatus(value: unknown): value is LicenceStatus {
  return typeof value === 'string' && (LICENCE_STATUSES as string[]).includes(value)
}

// ── Suggested catalogue (ADD SUGGESTED TYPES) ──────────────────────────────
// Plain NZ certificate labels. Deliberately no legal-verification wording: the
// register stores what the venue recorded, it does not validate the credential
// against the issuing authority.
export interface SuggestedLicenceType {
  name: string
  category: LicenceCategory
  issuingAuthority: string | null
  reminderDays: number
}

export const SUGGESTED_LICENCE_TYPES: SuggestedLicenceType[] = [
  { name: 'NZ MANAGERS CERTIFICATE', category: 'ALCOHOL', issuingAuthority: null, reminderDays: 30 },
  { name: 'LCQ', category: 'ALCOHOL', issuingAuthority: null, reminderDays: 30 },
  { name: 'FOOD SAFETY CERTIFICATE', category: 'FOOD_SAFETY', issuingAuthority: null, reminderDays: 30 },
  { name: 'FIRST AID CERTIFICATE', category: 'OTHER', issuingAuthority: null, reminderDays: 30 },
]

// ── Dates & status ─────────────────────────────────────────────────────────

const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/

/** True when `value` is a real YYYY-MM-DD calendar day (no month/day rollover). */
export function isLicenceDay(value: string): boolean {
  if (!DAY_KEY_RE.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** A stored `@db.Date` / ISO string rendered as a YYYY-MM-DD key (null when absent). */
export function licenceDayKey(value: string | Date | null | undefined): string | null {
  if (value == null) return null
  const key = typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10)
  return isLicenceDay(key) ? key : null
}

/** Whole days from `today` to `expiresOn` (negative = already past). */
export function licenceDaysLeft(
  expiresOn: string | Date | null | undefined,
  today: string,
): number | null {
  const expiry = licenceDayKey(expiresOn)
  if (!expiry || !isLicenceDay(today)) return null
  return Math.round(
    (Date.parse(`${expiry}T00:00:00.000Z`) - Date.parse(`${today}T00:00:00.000Z`)) / 86_400_000,
  )
}

/**
 * The single status rule:
 *   EXPIRED        daysLeft < 0
 *   EXPIRES_TODAY  daysLeft === 0
 *   EXPIRING       0 < daysLeft <= type.reminderDays
 *   VALID          daysLeft > reminderDays
 *   NO_EXPIRY      expiresOn is null (a type that never expires)
 */
export function licenceStatus(input: {
  expiresOn: string | Date | null | undefined
  reminderDays: number
  today: string
}): LicenceStatus {
  const days = licenceDaysLeft(input.expiresOn, input.today)
  if (days === null) return 'NO_EXPIRY'
  if (days < 0) return 'EXPIRED'
  if (days === 0) return 'EXPIRES_TODAY'
  const window = Math.max(0, Math.trunc(input.reminderDays))
  if (days <= window) return 'EXPIRING'
  return 'VALID'
}

export function licenceStatusLabel(status: LicenceStatus): string {
  switch (status) {
    case 'EXPIRED':
      return 'EXPIRED'
    case 'EXPIRES_TODAY':
      return 'EXPIRES TODAY'
    case 'EXPIRING':
      return 'EXPIRING'
    case 'VALID':
      return 'VALID'
    default:
      return 'NO EXPIRY'
  }
}

/** Badge variant for the DOS palette (danger / warning / success / default). */
export function licenceStatusVariant(
  status: LicenceStatus,
): 'default' | 'success' | 'warning' | 'danger' {
  switch (status) {
    case 'EXPIRED':
      return 'danger'
    case 'EXPIRES_TODAY':
    case 'EXPIRING':
      return 'warning'
    case 'VALID':
      return 'success'
    default:
      return 'default'
  }
}

/** "3 DAYS AGO" / "TODAY" / "IN 14 DAYS" / "—" for the days-left column. */
export function describeLicenceDaysLeft(daysLeft: number | null): string {
  if (daysLeft === null) return '—'
  if (daysLeft === 0) return 'TODAY'
  if (daysLeft < 0) {
    const ago = Math.abs(daysLeft)
    return `${ago} DAY${ago === 1 ? '' : 'S'} AGO`
  }
  return `IN ${daysLeft} DAY${daysLeft === 1 ? '' : 'S'}`
}

/** "12-11-2026" for a stored day key / date (day-first, never US ordering). */
export function describeLicenceDate(value: string | Date | null | undefined): string {
  const key = licenceDayKey(value)
  return key ? formatDateDMY(key) : '—'
}

export interface LicenceSummary {
  total: number
  expired: number
  expiresToday: number
  expiring: number
  valid: number
  noExpiry: number
  /** Everything that needs a manager's attention right now. */
  needsAttention: number
}

export function licenceSummary(rows: readonly { status: LicenceStatus }[]): LicenceSummary {
  const summary: LicenceSummary = {
    total: rows.length,
    expired: 0,
    expiresToday: 0,
    expiring: 0,
    valid: 0,
    noExpiry: 0,
    needsAttention: 0,
  }
  for (const row of rows) {
    switch (row.status) {
      case 'EXPIRED':
        summary.expired += 1
        break
      case 'EXPIRES_TODAY':
        summary.expiresToday += 1
        break
      case 'EXPIRING':
        summary.expiring += 1
        break
      case 'VALID':
        summary.valid += 1
        break
      default:
        summary.noExpiry += 1
    }
  }
  summary.needsAttention = summary.expired + summary.expiresToday + summary.expiring
  return summary
}

interface LicenceSortable {
  expiresOn: string | null
  staffName?: string | null
  typeName?: string | null
}

/**
 * EXPIRING-SOONEST: earliest expiry first (an overdue row is the most urgent),
 * no-expiry rows last, then person/type as a stable tie-break so a re-render
 * never reshuffles the list.
 */
export function sortLicencesByExpiry<T extends LicenceSortable>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    const aKey = a.expiresOn ?? ''
    const bKey = b.expiresOn ?? ''
    if (aKey !== bKey) {
      if (!aKey) return 1
      if (!bKey) return -1
      return aKey < bKey ? -1 : 1
    }
    const aName = `${a.staffName ?? ''} ${a.typeName ?? ''}`
    const bName = `${b.staffName ?? ''} ${b.typeName ?? ''}`
    return aName.localeCompare(bName)
  })
}

export interface LicenceFilters {
  staffId?: string
  licenceTypeId?: string
  status?: LicenceStatus
}

/** Anything with a `.get(key)` — URLSearchParams or a Next.js search-params map. */
export interface LicenceFilterSource {
  get(key: string): string | null | undefined
}

export function parseLicenceFilters(params: LicenceFilterSource): LicenceFilters {
  const filters: LicenceFilters = {}
  const staffId = (params.get('staffId') ?? '').trim()
  if (staffId) filters.staffId = staffId
  const licenceTypeId = (params.get('licenceTypeId') ?? '').trim()
  if (licenceTypeId) filters.licenceTypeId = licenceTypeId
  const status = (params.get('status') ?? '').trim().toUpperCase()
  if (isLicenceStatus(status)) filters.status = status
  return filters
}

/** The register's client-side filter (person / type / status). */
export function filterLicences<T extends { staffId: string; licenceTypeId: string; status: LicenceStatus }>(
  rows: readonly T[],
  filters: LicenceFilters,
): T[] {
  return rows.filter((row) => {
    if (filters.staffId && row.staffId !== filters.staffId) return false
    if (filters.licenceTypeId && row.licenceTypeId !== filters.licenceTypeId) return false
    if (filters.status && row.status !== filters.status) return false
    return true
  })
}

/** A PDF only (by mime type or extension), 25MB cap. Null when the file passes. */
export function licenceFileError(file: { name: string; type: string; size: number }): string | null {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
  if (!isPdf) return 'ONLY PDF FILES ARE ALLOWED'
  if (file.size > LICENCE_PDF_MAX_BYTES) return 'THE PDF IS TOO LARGE (25MB MAX)'
  if (file.size === 0) return 'THE PDF IS EMPTY'
  return null
}

// ── Input validation ───────────────────────────────────────────────────────

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function optionalText(value: unknown, max: number): string | null {
  const clean = text(value)
  return clean ? clean.slice(0, max) : null
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function intOr(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === '') return fallback
  const n = typeof value === 'number' ? value : Number(text(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(Math.max(Math.trunc(n), min), max)
}

export interface LicenceTypeInput {
  name?: unknown
  category?: unknown
  issuingAuthority?: unknown
  requiresExpiry?: unknown
  reminderDays?: unknown
  isActive?: unknown
  sortOrder?: unknown
}

export interface LicenceTypeValues {
  /** ALL CAPS — the type catalogue's naming convention. */
  name: string
  category: LicenceCategory
  issuingAuthority: string | null
  requiresExpiry: boolean
  reminderDays: number
  isActive: boolean
  sortOrder: number
}

export type LicenceTypeValidation =
  | { ok: true; value: LicenceTypeValues }
  | { ok: false; error: string }

export function normaliseLicenceTypeInput(input: LicenceTypeInput): LicenceTypeValidation {
  const name = text(input.name).toUpperCase()
  if (!name) return { ok: false, error: 'ADD A LICENCE TYPE NAME' }
  if (name.length > LICENCE_NAME_MAX) {
    return { ok: false, error: `THE NAME MUST BE ${LICENCE_NAME_MAX} CHARACTERS OR LESS` }
  }

  const rawCategory = text(input.category).toUpperCase() || 'ALCOHOL'
  if (!isLicenceCategory(rawCategory)) return { ok: false, error: 'CHOOSE A CATEGORY' }

  return {
    ok: true,
    value: {
      name,
      category: rawCategory,
      issuingAuthority: optionalText(input.issuingAuthority, LICENCE_AUTHORITY_MAX),
      requiresExpiry: bool(input.requiresExpiry, true),
      reminderDays: intOr(input.reminderDays, 30, 0, LICENCE_REMINDER_MAX),
      isActive: bool(input.isActive, true),
      sortOrder: intOr(input.sortOrder, 0, -9999, 9999),
    },
  }
}

export interface LicenceInput {
  staffId?: unknown
  licenceTypeId?: unknown
  licenceNumber?: unknown
  issuedOn?: unknown
  expiresOn?: unknown
  notes?: unknown
}

export interface LicenceValues {
  staffId: string
  licenceTypeId: string
  /** Never uppercased — a licence number is recorded exactly as issued. */
  licenceNumber: string | null
  /** YYYY-MM-DD or null. */
  issuedOn: string | null
  /** YYYY-MM-DD or null (only when the type does not require an expiry). */
  expiresOn: string | null
  notes: string | null
}

export type LicenceValidation =
  | { ok: true; value: LicenceValues }
  | { ok: false; error: string }

/**
 * Validate + normalise a licence record. Mandatory: person and type. The type's
 * `requiresExpiry` rule is enforced here (the route supplies it), and an expiry
 * before the issue date is a typo, not a record.
 */
export function normaliseLicenceInput(
  input: LicenceInput,
  options: { requiresExpiry: boolean; today?: string },
): LicenceValidation {
  const staffId = text(input.staffId)
  if (!staffId) return { ok: false, error: 'CHOOSE A STAFF MEMBER' }

  const licenceTypeId = text(input.licenceTypeId)
  if (!licenceTypeId) return { ok: false, error: 'CHOOSE A LICENCE TYPE' }

  const licenceNumber = optionalText(input.licenceNumber, LICENCE_NUMBER_MAX)

  const issuedRaw = text(input.issuedOn)
  if (issuedRaw && !isLicenceDay(issuedRaw)) {
    return { ok: false, error: 'THE ISSUE DATE IS NOT A VALID DATE' }
  }
  const expiresRaw = text(input.expiresOn)
  if (expiresRaw && !isLicenceDay(expiresRaw)) {
    return { ok: false, error: 'THE EXPIRY DATE IS NOT A VALID DATE' }
  }

  if (options.requiresExpiry && !expiresRaw) {
    return { ok: false, error: 'THIS LICENCE TYPE REQUIRES AN EXPIRY DATE' }
  }
  if (issuedRaw && expiresRaw && expiresRaw < issuedRaw) {
    return { ok: false, error: 'THE EXPIRY DATE CANNOT BE BEFORE THE ISSUE DATE' }
  }

  return {
    ok: true,
    value: {
      staffId,
      licenceTypeId,
      licenceNumber,
      issuedOn: issuedRaw || null,
      expiresOn: expiresRaw || null,
      notes: optionalText(input.notes, LICENCE_NOTES_MAX),
    },
  }
}
