// Licence register PDF report model (#417 PR 1). Pure — no Prisma imports, so
// the route and the PDF renderer share one shape and the tests are fast.

import {
  licenceCategoryLabel,
  licenceStatusLabel,
  type LicenceStatus,
} from './licences'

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

export interface LicenceReportFilters {
  staffName?: string | null
  typeName?: string | null
  status?: LicenceStatus | null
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
}

export function licenceReportFilterLabel(filters: LicenceReportFilters = {}): string {
  const parts: string[] = []
  const person = filters.staffName?.trim()
  const type = filters.typeName?.trim()
  if (person) parts.push(`PERSON ${person.toUpperCase()}`)
  if (type) parts.push(`TYPE ${type.toUpperCase()}`)
  if (filters.status) parts.push(`STATUS ${licenceStatusLabel(filters.status)}`)
  return parts.length > 0 ? parts.join(' · ') : 'ALL LICENCES'
}

export function licenceReportFileName(today: string, filters: LicenceReportFilters = {}): string {
  const parts = ['licence-register']
  if (filters.status) parts.push(filters.status.toLowerCase().replace(/_/g, '-'))
  parts.push(today)
  return `${parts.join('-')}.pdf`
}

export interface BuildLicenceReportInput {
  venueName: string
  today: string
  generatedAt?: string
  filters?: LicenceReportFilters
  rows: readonly LicenceReportRowInput[]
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
  return {
    venueName: input.venueName,
    title: 'LICENCE REGISTER',
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    today: input.today,
    filtersLabel: licenceReportFilterLabel(input.filters),
    rows,
    total: rows.length,
    truncated: rows.length >= LICENCE_REPORT_MAX_ROWS,
  }
}
