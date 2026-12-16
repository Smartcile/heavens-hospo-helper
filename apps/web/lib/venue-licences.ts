// Venue-wide liquor licence register (#431) — pure rules shared by the venue
// licence panel, the report and the calendar lane. Prisma-free on purpose:
// every one of those surfaces is (or feeds) a client component.
//
// The four licence types are from the Sale and Supply of Alcohol Act 2012 and
// are stored as the exact uppercase label (string key, no enum migration) so a
// future type is a registry entry, not a schema change. A venue licence is
// venue-owned (visible and writable only at the recording venue), unlike the
// person-owned StaffLicence register.

import {
  describeLicenceDate,
  describeLicenceDaysLeft,
  isLicenceDay,
  isLicenceStatus,
  licenceDayKey,
  licenceDaysLeft,
  licenceFileError,
  licenceStatus,
  licenceStatusLabel,
  licenceStatusVariant,
  licenceSummary,
  LICENCE_NOTES_MAX,
  LICENCE_NUMBER_MAX,
  LICENCE_PDF_MAX_BYTES,
  type LicenceFilterSource,
  type LicenceStatus,
  type LicenceSummary,
} from './licences'

export type { LicenceStatus, LicenceSummary } from './licences'

export {
  describeLicenceDate,
  describeLicenceDaysLeft,
  isLicenceDay,
  licenceDayKey,
  licenceDaysLeft,
  licenceFileError,
  licenceStatus,
  licenceStatusLabel,
  licenceStatusVariant,
  licenceSummary,
  LICENCE_NOTES_MAX,
  LICENCE_NUMBER_MAX,
  LICENCE_PDF_MAX_BYTES,
}

/** Fixed expiry-reminder window for every venue licence (days before expiry). */
export const VENUE_LICENCE_REMINDER_DAYS = 30
export const VENUE_LICENCE_NAME_MAX = 120
export const VENUE_LICENCE_ADDRESS_MAX = 200
export const VENUE_LICENCE_NUMBER_MAX = LICENCE_NUMBER_MAX
export const VENUE_LICENCE_NOTES_MAX = LICENCE_NOTES_MAX

/** Shown on Team → LICENCES when the venue has alcohol tracking switched off. */
export const VENUE_LICENCE_DISABLED_NOTICE =
  'ALCOHOL LICENCE TRACKING IS OFF — TURN ON IN SETTINGS'

export type VenueLicenceType =
  | 'ON-LICENCE'
  | 'OFF-LICENCE'
  | 'CLUB LICENCE'
  | 'SPECIAL LICENCE'

export const VENUE_LICENCE_TYPES: { key: VenueLicenceType; label: string }[] = [
  { key: 'ON-LICENCE', label: 'ON-LICENCE' },
  { key: 'OFF-LICENCE', label: 'OFF-LICENCE' },
  { key: 'CLUB LICENCE', label: 'CLUB LICENCE' },
  { key: 'SPECIAL LICENCE', label: 'SPECIAL LICENCE' },
]

function compactTypeKey(value: string): string {
  return value.trim().toUpperCase().replace(/[\s_-]+/g, '')
}

const TYPE_BY_COMPACT: Record<string, VenueLicenceType> = {
  ONLICENCE: 'ON-LICENCE',
  OFFLICENCE: 'OFF-LICENCE',
  CLUBLICENCE: 'CLUB LICENCE',
  SPECIALLICENCE: 'SPECIAL LICENCE',
}

/**
 * Tolerant registry lookup: accepts the exact label plus hyphen/space/underscore
 * variants (e.g. `on licence`, `ON_LICENCE`, `off-licence`).
 */
export function normaliseVenueLicenceType(value: unknown): VenueLicenceType | null {
  if (typeof value !== 'string') return null
  return TYPE_BY_COMPACT[compactTypeKey(value)] ?? null
}

/** True only for the exact stored uppercase label. */
export function isVenueLicenceType(value: unknown): value is VenueLicenceType {
  return normaliseVenueLicenceType(value) === value
}

/** Display label for a stored type (fallback = the stored string). */
export function venueLicenceTypeLabel(value: string): string {
  return normaliseVenueLicenceType(value) ?? value
}

// ── Input validation ───────────────────────────────────────────────────────

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function optionalText(value: unknown, max: number): string | null {
  const clean = text(value)
  return clean ? clean.slice(0, max) : null
}

function optionalUpperText(value: unknown, max: number): string | null {
  const clean = text(value).toUpperCase()
  return clean ? clean.slice(0, max) : null
}

export interface VenueLicenceInput {
  licenceType?: unknown
  licenceNumber?: unknown
  licenseeName?: unknown
  premisesName?: unknown
  premisesAddress?: unknown
  issuedOn?: unknown
  expiresOn?: unknown
  notes?: unknown
}

export interface VenueLicenceValues {
  licenceType: VenueLicenceType
  /** Never uppercased — a licence number is recorded exactly as issued. */
  licenceNumber: string | null
  licenseeName: string | null
  premisesName: string | null
  /** Trimmed only — street addresses keep their recorded case. */
  premisesAddress: string | null
  /** YYYY-MM-DD or null. */
  issuedOn: string | null
  /** YYYY-MM-DD or null (blank = NO_EXPIRY). */
  expiresOn: string | null
  notes: string | null
}

export type VenueLicenceValidation =
  | { ok: true; value: VenueLicenceValues }
  | { ok: false; error: string }

/**
 * Validate + normalise a venue licence record. The licence type is required;
 * dates must be real calendar days (no rollover), an expiry before the issue
 * date is rejected, and a blank expiry is stored as null (NO_EXPIRY).
 */
export function normaliseVenueLicenceInput(input: VenueLicenceInput): VenueLicenceValidation {
  const licenceType = normaliseVenueLicenceType(input.licenceType)
  if (!licenceType) return { ok: false, error: 'CHOOSE A VENUE LICENCE TYPE' }

  const issuedRaw = text(input.issuedOn)
  if (issuedRaw && !isLicenceDay(issuedRaw)) {
    return { ok: false, error: 'THE ISSUE DATE IS NOT A VALID DATE' }
  }
  const expiresRaw = text(input.expiresOn)
  if (expiresRaw && !isLicenceDay(expiresRaw)) {
    return { ok: false, error: 'THE EXPIRY DATE IS NOT A VALID DATE' }
  }
  if (issuedRaw && expiresRaw && expiresRaw < issuedRaw) {
    return { ok: false, error: 'THE EXPIRY DATE CANNOT BE BEFORE THE ISSUE DATE' }
  }

  return {
    ok: true,
    value: {
      licenceType,
      licenceNumber: optionalText(input.licenceNumber, VENUE_LICENCE_NUMBER_MAX),
      licenseeName: optionalUpperText(input.licenseeName, VENUE_LICENCE_NAME_MAX),
      premisesName: optionalUpperText(input.premisesName, VENUE_LICENCE_NAME_MAX),
      premisesAddress: optionalText(input.premisesAddress, VENUE_LICENCE_ADDRESS_MAX),
      issuedOn: issuedRaw || null,
      expiresOn: expiresRaw || null,
      notes: optionalText(input.notes, VENUE_LICENCE_NOTES_MAX),
    },
  }
}

// ── Sorting + current licence ──────────────────────────────────────────────

export interface VenueLicenceSortable {
  licenceType: string
  expiresOn: string | null
  createdAt?: string | null
}

/**
 * EXPIRING-SOONEST: earliest expiry first (overdue is most urgent), no-expiry
 * rows last, then the licence type as a stable tie-break.
 */
export function sortVenueLicencesByExpiry<T extends VenueLicenceSortable>(
  rows: readonly T[],
): T[] {
  return [...rows].sort((a, b) => {
    const aKey = a.expiresOn ?? ''
    const bKey = b.expiresOn ?? ''
    if (aKey !== bKey) {
      if (!aKey) return 1
      if (!bKey) return -1
      return aKey < bKey ? -1 : 1
    }
    return a.licenceType.localeCompare(b.licenceType)
  })
}

/** History order: latest expiry first, then newest record, then type. */
export function sortVenueLicencesNewestFirst<T extends VenueLicenceSortable>(
  rows: readonly T[],
): T[] {
  return [...rows].sort((a, b) => {
    const aKey = a.expiresOn ?? ''
    const bKey = b.expiresOn ?? ''
    if (aKey !== bKey) {
      if (!aKey) return 1
      if (!bKey) return -1
      return aKey < bKey ? 1 : -1
    }
    const aCreated = a.createdAt ?? ''
    const bCreated = b.createdAt ?? ''
    if (aCreated !== bCreated) return aCreated < bCreated ? 1 : -1
    return a.licenceType.localeCompare(b.licenceType)
  })
}

/**
 * The current venue licence = the live row with the latest expiry (a null
 * expiry only wins when every row has none, then the newest record wins).
 */
export function pickCurrentVenueLicence<T extends VenueLicenceSortable>(
  rows: readonly T[],
): T | null {
  if (rows.length === 0) return null
  const withExpiry = rows.filter((row) => row.expiresOn)
  const pool = withExpiry.length > 0 ? withExpiry : rows
  return [...pool].sort((a, b) => {
    const aKey = a.expiresOn ?? ''
    const bKey = b.expiresOn ?? ''
    if (aKey !== bKey) return aKey < bKey ? 1 : -1
    const aCreated = a.createdAt ?? ''
    const bCreated = b.createdAt ?? ''
    if (aCreated !== bCreated) return aCreated < bCreated ? 1 : -1
    return a.licenceType.localeCompare(b.licenceType)
  })[0]
}

// ── Filters + report facet summary ─────────────────────────────────────────

export interface VenueLicenceFilters {
  licenceType?: VenueLicenceType
  status?: LicenceStatus
}

/** Read `venueLicenceType` + `status` from URLSearchParams / search params. */
export function parseVenueLicenceFilters(params: LicenceFilterSource): VenueLicenceFilters {
  const filters: VenueLicenceFilters = {}
  const type = normaliseVenueLicenceType(params.get('venueLicenceType'))
  if (type) filters.licenceType = type
  const status = (params.get('status') ?? '').trim().toUpperCase()
  if (isLicenceStatus(status)) filters.status = status
  return filters
}

export function filterVenueLicences<
  T extends { licenceType: string; status: LicenceStatus },
>(rows: readonly T[], filters: VenueLicenceFilters): T[] {
  return rows.filter((row) => {
    if (
      filters.licenceType &&
      normaliseVenueLicenceType(row.licenceType) !== filters.licenceType
    ) {
      return false
    }
    if (filters.status && row.status !== filters.status) return false
    return true
  })
}

export interface VenueLicenceTypeSummary extends LicenceSummary {
  licenceType: VenueLicenceType
  label: string
}

/** The four licence types as report/filter facets (always all four, in order). */
export function venueLicenceTypeSummary(
  rows: readonly { licenceType: string; status: LicenceStatus }[],
): VenueLicenceTypeSummary[] {
  return VENUE_LICENCE_TYPES.map(({ key, label }) => ({
    licenceType: key,
    label,
    ...licenceSummary(rows.filter((row) => normaliseVenueLicenceType(row.licenceType) === key)),
  }))
}
