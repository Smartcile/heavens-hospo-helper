// Licence register PDF report model (#417 PR 1, venue licences #431). Pure —
// no Prisma imports, so the route and the PDF renderer share one shape and the
// tests are fast.

import {
  licenceCategoryLabel,
  licenceStatusLabel,
  type LicenceStatus,
} from './licences'
import {
  normaliseVenueLicenceType,
  venueLicenceTypeLabel,
  venueLicenceTypeSummary,
  type VenueLicenceTypeSummary,
} from './venue-licences'

/** `listLicences` returns at most this many rows; the report surfaces it. */
export const LICENCE_REPORT_MAX_ROWS = 1000

export interface LicenceReportRowInput {
  staffName: string
  typeName: string
  typeCategory: string
  licenceNumber: string | null
  issuedOn: string | null
  expiresOn: string | null
  status: LicenceStatus
  /** True when the acting venue recorded the row (false = OTHER VENUE). */
  writable: boolean
}

export interface LicenceReportRow {
  holder: string
  typeName: string
  categoryLabel: string
  licenceNumber: string | null
  issuedOn: string | null
  expiresOn: string | null
  status: LicenceStatus
  statusLabel: string
  recordedVenue: string
  isOtherVenue: boolean
}

export interface VenueLicenceReportRowInput {
  licenceType: string
  licenceNumber: string | null
  licenseeName: string | null
  premisesName: string | null
  issuedOn: string | null
  expiresOn: string | null
  status: LicenceStatus
}

export interface VenueLicenceReportRow {
  licenceType: string
  licenceNumber: string | null
  licenseeName: string | null
  premisesName: string | null
  issuedOn: string | null
  expiresOn: string | null
  status: LicenceStatus
  statusLabel: string
}

export interface LicenceReportFilters {
  staffName?: string | null
  typeName?: string | null
  status?: LicenceStatus | null
  /** Venue-liquor-licence type facet (one of the four registry labels). */
  venueLicenceType?: string | null
}

export interface LicenceReportModel {
  venueName: string
  title: string
  generatedAt: string
  today: string
  filtersLabel: string
  rows: LicenceReportRow[]
  total: number
  truncated: boolean
  /** Venue-wide liquor licences (#431) — default `[]` for older callers. */
  venueLicences?: VenueLicenceReportRow[]
  /** Per-type venue-licence summary (the four registry types). */
  venueLicenceSummary?: VenueLicenceTypeSummary[]
}

function venueLicenceFilterLabel(value: string | null | undefined): string | null {
  const raw = value?.trim()
  if (!raw) return null
  const type = normaliseVenueLicenceType(raw)
  return type ?? raw.toUpperCase()
}

export function licenceReportFilterLabel(filters: LicenceReportFilters = {}): string {
  const parts: string[] = []
  const person = filters.staffName?.trim()
  const type = filters.typeName?.trim()
  const venueType = venueLicenceFilterLabel(filters.venueLicenceType)
  if (person) parts.push(`PERSON ${person.toUpperCase()}`)
  if (type) parts.push(`TYPE ${type.toUpperCase()}`)
  if (filters.status) parts.push(`STATUS ${licenceStatusLabel(filters.status)}`)
  if (venueType) parts.push(`VENUE LICENCE ${venueType}`)
  return parts.length > 0 ? parts.join(' · ') : 'ALL LICENCES'
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function licenceReportFileName(today: string, filters: LicenceReportFilters = {}): string {
  const parts = ['licence-register']
  if (filters.status) parts.push(filters.status.toLowerCase().replace(/_/g, '-'))
  const venueType = venueLicenceFilterLabel(filters.venueLicenceType)
  if (venueType) parts.push(`venue-${slug(venueType)}`)
  parts.push(today)
  return `${parts.join('-')}.pdf`
}

export interface BuildLicenceReportInput {
  venueName: string
  today: string
  generatedAt?: string
  filters?: LicenceReportFilters
  rows: readonly LicenceReportRowInput[]
  venueLicences?: readonly VenueLicenceReportRowInput[]
}

export function buildLicenceReportModel(input: BuildLicenceReportInput): LicenceReportModel {
  const rows: LicenceReportRow[] = input.rows.map((row) => ({
    holder: row.staffName,
    typeName: row.typeName,
    categoryLabel: licenceCategoryLabel(row.typeCategory),
    licenceNumber: row.licenceNumber,
    issuedOn: row.issuedOn,
    expiresOn: row.expiresOn,
    status: row.status,
    statusLabel: licenceStatusLabel(row.status),
    recordedVenue: row.writable ? input.venueName : 'OTHER VENUE',
    isOtherVenue: !row.writable,
  }))
  const venueLicences: VenueLicenceReportRow[] = (input.venueLicences ?? []).map((row) => ({
    licenceType: venueLicenceTypeLabel(row.licenceType),
    licenceNumber: row.licenceNumber,
    licenseeName: row.licenseeName,
    premisesName: row.premisesName,
    issuedOn: row.issuedOn,
    expiresOn: row.expiresOn,
    status: row.status,
    statusLabel: licenceStatusLabel(row.status),
  }))
  return {
    venueName: input.venueName,
    title: 'LICENCE REGISTER',
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    today: input.today,
    filtersLabel: licenceReportFilterLabel(input.filters),
    rows,
    total: rows.length,
    truncated: rows.length >= LICENCE_REPORT_MAX_ROWS,
    venueLicences,
    venueLicenceSummary: venueLicenceTypeSummary(venueLicences),
  }
}
