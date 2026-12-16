// Food-safety inspection report model (#398). Pure and Prisma-free: the server
// half loads batched data, this file filters/groups it by scope and date range
// and the PDF renderer draws the result. Supplier sections are only included
// when `includeSuppliers` is true (the route gates that on ops.inventory.view).

import {
  RECORD_CATEGORIES,
  RECORD_TYPE_DEFS,
  buildRecordSummary,
  isFoodSafetyRecordType,
  isRecordCategory,
  recordFieldEntries,
  recordNeedsAttention,
  recordTypeLabel,
  typesInCategory,
  type FoodSafetyRecordType,
  type RecordCategoryId,
} from './food-safety-records'
import { methodTypeLabel, type MethodProofState } from './food-safety-methods'
import {
  certificateKindLabel,
  certificateStatusLabel,
  describeCertificateDate,
  type CertificateStatus,
} from './supplier-certificates'
import { formatDateKey } from './scheduling'

export const REPORT_SCOPES = ['full', 'category', 'type', 'methods', 'suppliers'] as const
export type ReportScope = (typeof REPORT_SCOPES)[number]

export function isReportScope(value: unknown): value is ReportScope {
  return typeof value === 'string' && (REPORT_SCOPES as readonly string[]).includes(value)
}

export const REPORT_MAX_RANGE_DAYS = 366
export const REPORT_DEFAULT_RANGE_DAYS = 90
export const REPORT_MAX_ROWS_PER_SECTION = 250

function isDayKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function shiftDay(key: string, days: number): string {
  const date = new Date(`${key}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00.000Z`) - Date.parse(`${a}T00:00:00.000Z`)) / 86_400_000)
}

export type ReportRangeResult =
  | { ok: true; from: string; to: string }
  | { ok: false; error: string }

/**
 * Validate/resolve the report date range. Default is the last 90 days ending
 * at the venue-local today; the span is capped at 366 days.
 */
export function parseReportRange(input: {
  from?: string | null
  to?: string | null
  today: string
  defaultDays?: number
}): ReportRangeResult {
  if (!isDayKey(input.today)) return { ok: false, error: 'TODAY IS NOT A VALID DATE' }
  const defaultDays = Math.max(1, Math.min(input.defaultDays ?? REPORT_DEFAULT_RANGE_DAYS, REPORT_MAX_RANGE_DAYS))
  const fromRaw = (input.from ?? '').trim()
  const toRaw = (input.to ?? '').trim()
  if (fromRaw && !isDayKey(fromRaw)) return { ok: false, error: 'THE FROM DATE IS NOT A VALID DATE' }
  if (toRaw && !isDayKey(toRaw)) return { ok: false, error: 'THE TO DATE IS NOT A VALID DATE' }
  const to = toRaw || input.today
  const from = fromRaw || shiftDay(to, -(defaultDays - 1))
  if (from > to) return { ok: false, error: 'THE FROM DATE CANNOT BE AFTER THE TO DATE' }
  if (dayDiff(from, to) > REPORT_MAX_RANGE_DAYS) {
    return { ok: false, error: `DATE RANGE TOO LARGE - MAX ${REPORT_MAX_RANGE_DAYS} DAYS` }
  }
  return { ok: true, from, to }
}

export interface ReportRecordInput {
  id: string
  type: FoodSafetyRecordType
  recordDate: string
  recordTime: string | null
  title: string | null
  summary: string | null
  result: string
  recordedByName: string | null
  notes: string | null
  data: Record<string, unknown> | null
  isProof: boolean
  methodName?: string | null
}

export interface ReportMethodInput {
  id: string
  name: string
  methodType: string
  menuItemName: string | null
  proof: MethodProofState
}

export interface ReportSupplierInput {
  id: string
  name: string
  contact: string | null
  email: string | null
  phone: string | null
  certificateCount: number
}

export interface ReportCertificateInput {
  id: string
  supplierName: string
  title: string
  kind: string
  reference: string | null
  issuedOn: string | null
  expiresOn: string | null
  status: CertificateStatus
  hasFile: boolean
  sourceUrl: string | null
}

export interface ReportAlertItem {
  message: string
  severity: string
  kind: string
  status: string
  createdAt: string
}

export interface ReportAlertSummary {
  openWarning: number
  openCritical: number
  resolved: number
  openItems: ReportAlertItem[]
}

export interface ReportRow {
  id: string
  date: string
  time: string | null
  type: string
  typeLabel: string
  title: string
  summary: string
  result: string
  recordedBy: string | null
  details: { label: string; value: string }[]
  methodName: string | null
  isProof: boolean
  notes: string | null
  failed: boolean
  needsAttention: boolean
}

export interface ReportMethodRow {
  id: string
  name: string
  typeLabel: string
  dish: string
  status: string
  label: string
  lastCheckOn: string | null
  batchDueOn: string | null
  attention: boolean
}

export interface ReportSupplierRow {
  id: string
  name: string
  contact: string
  email: string
  phone: string
  certificateCount: number
}

export interface ReportCertificateRow {
  id: string
  supplierName: string
  title: string
  kindLabel: string
  reference: string
  issued: string
  expires: string
  /** Raw ISO day keys (YYYY-MM-DD or null) for machine-readable exports (#408). */
  issuedOn: string | null
  expiresOn: string | null
  status: CertificateStatus
  statusLabel: string
  hasFile: boolean
  sourceUrl: string | null
}

export interface ReportSection {
  key: string
  title: string
  kind: 'records' | 'methods' | 'suppliers' | 'certificates' | 'alerts' | 'text'
  rows?: ReportRow[]
  methods?: ReportMethodRow[]
  suppliers?: ReportSupplierRow[]
  certificates?: ReportCertificateRow[]
  alerts?: ReportAlertSummary
  lines?: string[]
  truncatedCount?: number
}

export interface FoodSafetyReportModel {
  venueName: string
  timezone: string
  title: string
  scope: ReportScope
  from: string
  to: string
  generatedAt: string
  includeSuppliers: boolean
  recordCount: number
  sections: ReportSection[]
}

export interface BuildFoodSafetyReportInput {
  venueName: string
  timezone?: string
  from: string
  to: string
  generatedAt?: string
  scope: ReportScope
  category?: RecordCategoryId | null
  type?: FoodSafetyRecordType | null
  records: readonly ReportRecordInput[]
  methods?: readonly ReportMethodInput[]
  suppliers?: readonly ReportSupplierInput[]
  certificates?: readonly ReportCertificateInput[]
  includeSuppliers: boolean
  alerts?: ReportAlertSummary
  maxRowsPerSection?: number
}

export function reportTitle(scope: ReportScope, category?: RecordCategoryId | null, type?: FoodSafetyRecordType | null): string {
  if (scope === 'methods') return 'PROVEN METHODS REPORT'
  if (scope === 'suppliers') return 'SUPPLIER CERTIFICATES REPORT'
  if (scope === 'category') return `${category ? RECORD_CATEGORIES.find((c) => c.id === category)?.label ?? category : 'RECORDS'} REPORT`
  if (scope === 'type') return `${type ? recordTypeLabel(type) : 'RECORDS'} REPORT`
  return 'FOOD SAFETY INSPECTION REPORT'
}

export function reportFileBaseName(
  scope: ReportScope,
  from: string,
  to: string,
  options: { category?: string | null; type?: string | null } = {},
): string {
  const parts = ['food-safety-report']
  if (scope !== 'full') parts.push(scope)
  if (scope === 'category' && options.category) parts.push(options.category.toLowerCase().replace(/_/g, '-'))
  if (scope === 'type' && options.type) parts.push(options.type.toLowerCase().replace(/_/g, '-'))
  parts.push(`${from}-to-${to}`)
  return parts.join('-')
}

function toRow(record: ReportRecordInput): ReportRow {
  const def = isFoodSafetyRecordType(record.type) ? RECORD_TYPE_DEFS[record.type] : null
  const data = record.data && typeof record.data === 'object' ? record.data : {}
  const details = isFoodSafetyRecordType(record.type) ? recordFieldEntries(record.type, data) : []
  const summary = record.summary?.trim()
    || (isFoodSafetyRecordType(record.type) ? buildRecordSummary(record.type, data) : '')
  return {
    id: record.id,
    date: record.recordDate,
    time: record.recordTime,
    type: record.type,
    typeLabel: def?.label ?? recordTypeLabel(record.type),
    title: record.title?.trim() || def?.label || recordTypeLabel(record.type),
    summary,
    result: record.result,
    recordedBy: record.recordedByName,
    details,
    methodName: record.methodName ?? null,
    isProof: record.isProof,
    notes: record.notes,
    failed: record.result === 'FAIL',
    needsAttention: recordNeedsAttention(record),
  }
}

function sortRecordInputs(records: readonly ReportRecordInput[]): ReportRecordInput[] {
  return [...records].sort((a, b) => {
    if (a.recordDate !== b.recordDate) return a.recordDate < b.recordDate ? -1 : 1
    const ta = a.recordTime ?? ''
    const tb = b.recordTime ?? ''
    if (ta !== tb) return ta < tb ? -1 : 1
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

function buildRecordSection(args: {
  key: string
  title: string
  records: readonly ReportRecordInput[]
  maxRows: number
}): ReportSection {
  const all = sortRecordInputs(args.records).map(toRow)
  const truncatedCount = all.length > args.maxRows ? all.length - args.maxRows : 0
  return {
    key: args.key,
    title: args.title,
    kind: 'records',
    rows: truncatedCount > 0 ? all.slice(0, args.maxRows) : all,
    ...(truncatedCount > 0 ? { truncatedCount } : {}),
  }
}

export function buildFoodSafetyReportModel(input: BuildFoodSafetyReportInput): FoodSafetyReportModel {
  const scope = input.scope
  const records = input.records.filter((r) => r.recordDate >= input.from && r.recordDate <= input.to)
  const maxRows = Math.max(1, Math.trunc(input.maxRowsPerSection ?? REPORT_MAX_ROWS_PER_SECTION))
  const sections: ReportSection[] = []

  const includeRecordSections = scope === 'full' || scope === 'category' || scope === 'type'
  if (includeRecordSections) {
    if (scope === 'type' && input.type) {
      sections.push(buildRecordSection({
        key: `type_${input.type}`,
        title: recordTypeLabel(input.type),
        records: records.filter((r) => r.type === input.type),
        maxRows,
      }))
    } else if (scope === 'category' && input.category) {
      const allowed = new Set(typesInCategory(input.category))
      sections.push(buildRecordSection({
        key: `category_${input.category}`,
        title: RECORD_CATEGORIES.find((c) => c.id === input.category)?.label ?? input.category,
        records: records.filter((r) => allowed.has(r.type)),
        maxRows,
      }))
    } else {
      for (const category of RECORD_CATEGORIES) {
        const allowed = new Set(typesInCategory(category.id))
        sections.push(buildRecordSection({
          key: `category_${category.id}`,
          title: category.label,
          records: records.filter((r) => allowed.has(r.type)),
          maxRows,
        }))
      }
    }
  }

  if (scope === 'full' || scope === 'methods') {
    const methods = [...(input.methods ?? [])].sort((a, b) => a.name.localeCompare(b.name))
    sections.push({
      key: 'methods',
      title: 'PROVEN METHODS',
      kind: 'methods',
      methods: methods.map((m) => ({
        id: m.id,
        name: m.name,
        typeLabel: methodTypeLabel(m.methodType),
        dish: m.menuItemName ?? 'NO DISH LINKED',
        status: m.proof.status,
        label: m.proof.label,
        lastCheckOn: m.proof.lastCheckOn,
        batchDueOn: m.proof.batchDueOn,
        attention: m.proof.attention,
      })),
    })
  }

  if (scope === 'full' || scope === 'suppliers') {
    if (input.includeSuppliers) {
      const suppliers = [...(input.suppliers ?? [])].sort((a, b) => a.name.localeCompare(b.name))
      const certificates = sortCertificates(input.certificates ?? [])
      sections.push({
        key: 'suppliers',
        title: 'SUPPLIER REGISTER',
        kind: 'suppliers',
        suppliers: suppliers.map((s) => ({
          id: s.id,
          name: s.name,
          contact: s.contact ?? '',
          email: s.email ?? '',
          phone: s.phone ?? '',
          certificateCount: s.certificateCount,
        })),
      })
      const truncatedCount = certificates.length > maxRows ? certificates.length - maxRows : 0
      sections.push({
        key: 'certificates',
        title: 'SUPPLIER CERTIFICATES',
        kind: 'certificates',
        certificates: (truncatedCount > 0 ? certificates.slice(0, maxRows) : certificates).map((c) => ({
          id: c.id,
          supplierName: c.supplierName,
          title: c.title,
          kindLabel: certificateKindLabel(c.kind),
          reference: c.reference ?? '',
          issued: describeCertificateDate(c.issuedOn),
          expires: describeCertificateDate(c.expiresOn),
          issuedOn: c.issuedOn ?? null,
          expiresOn: c.expiresOn ?? null,
          status: c.status,
          statusLabel: certificateStatusLabel(c.status),
          hasFile: c.hasFile,
          sourceUrl: c.sourceUrl,
        })),
        ...(truncatedCount > 0 ? { truncatedCount } : {}),
      })
    } else if (scope === 'suppliers') {
      sections.push({
        key: 'suppliers_omitted',
        title: 'SUPPLIER CERTIFICATES',
        kind: 'text',
        lines: ['SUPPLIER INFORMATION IS NOT AVAILABLE FOR THIS REPORT - INVENTORY VIEW ACCESS IS REQUIRED'],
      })
    }
  }

  if (scope === 'full') {
    sections.push({
      key: 'alerts',
      title: 'ALERTS SUMMARY',
      kind: 'alerts',
      alerts: input.alerts ?? { openWarning: 0, openCritical: 0, resolved: 0, openItems: [] },
    })
  }

  return {
    venueName: input.venueName,
    timezone: input.timezone || 'Pacific/Auckland',
    title: reportTitle(scope, input.category, input.type),
    scope,
    from: input.from,
    to: input.to,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    includeSuppliers: input.includeSuppliers,
    recordCount: records.length,
    sections,
  }
}

function sortCertificates(rows: readonly ReportCertificateInput[]): ReportCertificateInput[] {
  return [...rows].sort((a, b) => {
    const ak = a.expiresOn ?? ''
    const bk = b.expiresOn ?? ''
    if (ak !== bk) {
      if (!ak) return 1
      if (!bk) return -1
      return ak < bk ? -1 : 1
    }
    return `${a.supplierName} ${a.title}`.localeCompare(`${b.supplierName} ${b.title}`)
  })
}

/**
 * Venue-local "today" as YYYY-MM-DD for a timezone — shared by the report
 * route so the default range ends on the venue's own calendar day.
 */
export function todayKeyForTimezone(timezone: string | null | undefined, now: Date = new Date()): string {
  const tz = timezone || 'Pacific/Auckland'
  try {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now)
    const y = parts.find((p) => p.type === 'year')?.value
    const m = parts.find((p) => p.type === 'month')?.value
    const d = parts.find((p) => p.type === 'day')?.value
    if (y && m && d) return `${y}-${m}-${d}`
  } catch {
    // fall through to the date-key helper
  }
  return formatDateKey(now)
}

export function emptySectionCheck(section: ReportSection): boolean {
  if (section.kind === 'records') return !(section.rows?.length)
  if (section.kind === 'methods') return !(section.methods?.length)
  if (section.kind === 'suppliers') return !(section.suppliers?.length)
  if (section.kind === 'certificates') return !(section.certificates?.length)
  if (section.kind === 'text') return !(section.lines?.length)
  if (section.kind === 'alerts') return false
  return true
}

export { isRecordCategory }
