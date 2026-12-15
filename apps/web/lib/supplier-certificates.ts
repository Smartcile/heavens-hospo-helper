// Supplier certificates / food-safety documents (#398). Pure and Prisma-free.
//
// Expiry status mirrors the licence register shape (EXPIRED / EXPIRES_TODAY /
// EXPIRING / VALID / NO_EXPIRY) without importing licence-specific types.
// Certificate files are PDF or image (PDF/JPG/PNG/WEBP), 25 MB cap, stored
// privately under UPLOAD_PATH/supplier-certificates/<venueId>/<id>/.

import { formatDateDMY } from './date-nav'

export const SUPPLIER_CERTIFICATE_KINDS = [
  'FOOD_REGISTRATION',
  'FOOD_CONTROL_PLAN',
  'VERIFICATION',
  'CERTIFICATE_OF_ANALYSIS',
  'PUBLIC_LIABILITY',
  'OTHER',
] as const

export type SupplierCertificateKind = (typeof SUPPLIER_CERTIFICATE_KINDS)[number]

export const SUPPLIER_CERTIFICATE_KIND_LABELS: Record<SupplierCertificateKind, string> = {
  FOOD_REGISTRATION: 'FOOD REGISTRATION',
  FOOD_CONTROL_PLAN: 'FOOD CONTROL PLAN',
  VERIFICATION: 'VERIFICATION',
  CERTIFICATE_OF_ANALYSIS: 'CERTIFICATE OF ANALYSIS',
  PUBLIC_LIABILITY: 'PUBLIC LIABILITY',
  OTHER: 'OTHER',
}

export function isSupplierCertificateKind(value: unknown): value is SupplierCertificateKind {
  return typeof value === 'string' && (SUPPLIER_CERTIFICATE_KINDS as readonly string[]).includes(value)
}

export function certificateKindLabel(value: string): string {
  return isSupplierCertificateKind(value) ? SUPPLIER_CERTIFICATE_KIND_LABELS[value] : 'OTHER'
}

export type CertificateStatus = 'EXPIRED' | 'EXPIRES_TODAY' | 'EXPIRING' | 'VALID' | 'NO_EXPIRY'

export const CERTIFICATE_STATUSES: CertificateStatus[] = [
  'EXPIRED',
  'EXPIRES_TODAY',
  'EXPIRING',
  'VALID',
  'NO_EXPIRY',
]

export function isCertificateStatus(value: unknown): value is CertificateStatus {
  return typeof value === 'string' && (CERTIFICATE_STATUSES as string[]).includes(value)
}

export const CERTIFICATE_TITLE_MAX = 200
export const CERTIFICATE_REFERENCE_MAX = 120
export const CERTIFICATE_NOTES_MAX = 4000
export const CERTIFICATE_SOURCE_URL_MAX = 600
export const CERTIFICATE_REMINDER_MAX = 365
export const CERTIFICATE_FILE_MAX_BYTES = 25 * 1024 * 1024

// ─── Dates & status ──────────────────────────────────────────────────────────

export function isCertificateDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function certificateDayKey(value: string | Date | null | undefined): string | null {
  if (value == null) return null
  const key = typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10)
  return isCertificateDay(key) ? key : null
}

export function certificateDaysLeft(
  expiresOn: string | Date | null | undefined,
  today: string,
): number | null {
  const expiry = certificateDayKey(expiresOn)
  if (!expiry || !isCertificateDay(today)) return null
  return Math.round(
    (Date.parse(`${expiry}T00:00:00.000Z`) - Date.parse(`${today}T00:00:00.000Z`)) / 86_400_000,
  )
}

export function supplierCertificateStatus(input: {
  expiresOn: string | Date | null | undefined
  reminderDays: number
  today: string
}): CertificateStatus {
  const days = certificateDaysLeft(input.expiresOn, input.today)
  if (days === null) return 'NO_EXPIRY'
  if (days < 0) return 'EXPIRED'
  if (days === 0) return 'EXPIRES_TODAY'
  const window = Math.max(0, Math.trunc(input.reminderDays))
  if (days <= window) return 'EXPIRING'
  return 'VALID'
}

export function certificateStatusLabel(status: CertificateStatus): string {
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

export function certificateStatusVariant(status: CertificateStatus): 'default' | 'success' | 'warning' | 'danger' {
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

export function describeCertificateDate(value: string | Date | null | undefined): string {
  const key = certificateDayKey(value)
  return key ? formatDateDMY(key) : '—'
}

export interface CertificateSummary {
  total: number
  expired: number
  expiresToday: number
  expiring: number
  valid: number
  noExpiry: number
  needsAttention: number
}

export function certificateSummary(rows: readonly { status: CertificateStatus }[]): CertificateSummary {
  const summary: CertificateSummary = {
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

export function sortCertificatesByExpiry<T extends { expiresOn: string | null }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    const ak = a.expiresOn ?? ''
    const bk = b.expiresOn ?? ''
    if (ak === bk) return 0
    if (!ak) return 1
    if (!bk) return -1
    return ak < bk ? -1 : 1
  })
}

// ─── Input validation ────────────────────────────────────────────────────────

export interface SupplierCertificateInput {
  supplierId?: unknown
  kind?: unknown
  title?: unknown
  reference?: unknown
  issuedOn?: unknown
  expiresOn?: unknown
  reminderDays?: unknown
  notes?: unknown
  sourceUrl?: unknown
}

export interface SupplierCertificateValues {
  supplierId: string
  kind: SupplierCertificateKind
  title: string
  reference: string | null
  issuedOn: string | null
  expiresOn: string | null
  reminderDays: number
  notes: string | null
  sourceUrl: string | null
}

export type CertificateValidation =
  | { ok: true; value: SupplierCertificateValues }
  | { ok: false; error: string }

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function optionalText(value: unknown, max: number): string | null {
  const clean = text(value)
  return clean ? clean.slice(0, max) : null
}

function intOr(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === '') return fallback
  const n = typeof value === 'number' ? value : Number(text(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(Math.max(Math.trunc(n), min), max)
}

export function normaliseSupplierCertificateInput(input: SupplierCertificateInput): CertificateValidation {
  const supplierId = text(input.supplierId)
  if (!supplierId) return { ok: false, error: 'CHOOSE A SUPPLIER' }

  const kind = text(input.kind).toUpperCase() || 'OTHER'
  if (!isSupplierCertificateKind(kind)) return { ok: false, error: 'CHOOSE A CERTIFICATE TYPE' }

  const title = optionalText(input.title, CERTIFICATE_TITLE_MAX)
  if (!title) return { ok: false, error: 'ADD A CERTIFICATE TITLE' }

  const issuedRaw = text(input.issuedOn)
  if (issuedRaw && !isCertificateDay(issuedRaw)) {
    return { ok: false, error: 'THE ISSUE DATE IS NOT A VALID DATE' }
  }
  const expiresRaw = text(input.expiresOn)
  if (expiresRaw && !isCertificateDay(expiresRaw)) {
    return { ok: false, error: 'THE EXPIRY DATE IS NOT A VALID DATE' }
  }
  if (issuedRaw && expiresRaw && expiresRaw < issuedRaw) {
    return { ok: false, error: 'THE EXPIRY DATE CANNOT BE BEFORE THE ISSUE DATE' }
  }

  let sourceUrl = optionalText(input.sourceUrl, CERTIFICATE_SOURCE_URL_MAX)
  if (sourceUrl && !/^https?:\/\/\S+$/i.test(sourceUrl)) {
    return { ok: false, error: 'THE SOURCE LINK MUST START WITH http:// OR https://' }
  }
  if (sourceUrl) sourceUrl = sourceUrl.replace(/\s+/g, '')

  return {
    ok: true,
    value: {
      supplierId,
      kind,
      title,
      reference: optionalText(input.reference, CERTIFICATE_REFERENCE_MAX),
      issuedOn: issuedRaw || null,
      expiresOn: expiresRaw || null,
      reminderDays: intOr(input.reminderDays, 30, 0, CERTIFICATE_REMINDER_MAX),
      notes: optionalText(input.notes, CERTIFICATE_NOTES_MAX),
      sourceUrl,
    },
  }
}

// ─── Private file validation ─────────────────────────────────────────────────

export type CertificateFileType = 'pdf' | 'jpg' | 'png' | 'webp'

function extOf(name: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(name.trim())
  return match ? match[1].toLowerCase() : ''
}

export function certificateFileType(file: { name: string; type: string }): CertificateFileType | null {
  const ext = extOf(file.name)
  const mime = (file.type || '').toLowerCase()
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (mime === 'image/jpeg' || ext === 'jpg' || ext === 'jpeg') return 'jpg'
  if (mime === 'image/png' || ext === 'png') return 'png'
  if (mime === 'image/webp' || ext === 'webp') return 'webp'
  return null
}

export function certificateFileError(file: { name: string; type: string; size: number }): string | null {
  if (!certificateFileType(file)) return 'ONLY PDF, JPG, PNG OR WEBP FILES ARE ALLOWED'
  if (file.size > CERTIFICATE_FILE_MAX_BYTES) return 'THE FILE IS TOO LARGE (25MB MAX)'
  if (file.size === 0) return 'THE FILE IS EMPTY'
  return null
}

export function certificateContentType(fileName: string): string {
  switch (extOf(fileName)) {
    case 'pdf':
      return 'application/pdf'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'png':
      return 'image/png'
    case 'webp':
      return 'image/webp'
    default:
      return 'application/octet-stream'
  }
}
