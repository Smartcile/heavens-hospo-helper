// CSV / JSON renderers for the food-safety inspection report (#408). Pure and
// Prisma-free: the export route feeds the same FoodSafetyReportModel the PDF
// renders. CSV is a scope-driven flat table (records for full/category/type,
// methods for methods, one row per certificate for suppliers); JSON is the
// pretty-printed model with lossless sections and truncatedCount.

import { toCsv } from './csv'
import {
  isFoodSafetyRecordType,
  recordCategoryForType,
  recordCategoryLabel,
} from './food-safety-records'
import {
  reportFileBaseName,
  type FoodSafetyReportModel,
  type ReportScope,
  type ReportSupplierRow,
} from './food-safety-report'

export const REPORT_EXPORT_FORMATS = ['csv', 'json'] as const
export type ReportExportFormat = (typeof REPORT_EXPORT_FORMATS)[number]

export function isReportExportFormat(value: unknown): value is ReportExportFormat {
  return typeof value === 'string' && (REPORT_EXPORT_FORMATS as readonly string[]).includes(value)
}

export function reportExportFilename(
  scope: ReportScope,
  from: string,
  to: string,
  format: ReportExportFormat,
  options: { category?: string | null; type?: string | null } = {},
): string {
  return `${reportFileBaseName(scope, from, to, options)}.${format}`
}

const FORMULA_PREFIX = /^[=+\-@\t\r]/

/**
 * CSV formula-injection guard: prefix string cells that a spreadsheet could
 * interpret as a formula (`=`, `+`, `-`, `@`, tab, CR) with an apostrophe.
 * Numeric columns stay numeric and are never touched.
 */
export function guardCsvFormula(value: string): string {
  return FORMULA_PREFIX.test(value) ? `'${value}` : value
}

type CsvCell = string | number | null | undefined

function csvRow(cells: CsvCell[]): (string | number)[] {
  return cells.map((cell) =>
    typeof cell === 'number' ? cell : guardCsvFormula(cell == null ? '' : String(cell)),
  )
}

const RECORD_HEADERS = [
  'Date',
  'Time',
  'Type',
  'Type label',
  'Category',
  'Title',
  'Summary',
  'Result',
  'Recorded by',
  'Method',
  'Proof run',
  'Needs attention',
  'Notes',
  'Details',
]

function recordCategoryValue(type: string): string {
  if (!isFoodSafetyRecordType(type)) return ''
  return recordCategoryLabel(recordCategoryForType(type))
}

function formatDetails(details: { label: string; value: string }[]): string {
  return details.map((d) => `${d.label}: ${d.value}`).join('; ')
}

function recordsCsv(model: FoodSafetyReportModel): string {
  const rows = model.sections
    .filter((section) => section.kind === 'records')
    .flatMap((section) => section.rows ?? [])
  const body = rows.map((row) =>
    csvRow([
      row.date,
      row.time ?? '',
      row.type,
      row.typeLabel,
      recordCategoryValue(row.type),
      row.title,
      row.summary,
      row.result,
      row.recordedBy ?? '',
      row.methodName ?? '',
      row.isProof ? 'YES' : 'NO',
      row.needsAttention ? 'YES' : 'NO',
      row.notes ?? '',
      formatDetails(row.details),
    ]),
  )
  return toCsv([RECORD_HEADERS, ...body])
}

const METHOD_HEADERS = [
  'Name',
  'Type',
  'Dish',
  'Status',
  'Label',
  'Last check',
  'Next check due',
  'Needs attention',
]

function methodsCsv(model: FoodSafetyReportModel): string {
  const methods = model.sections
    .filter((section) => section.kind === 'methods')
    .flatMap((section) => section.methods ?? [])
  const body = methods.map((method) =>
    csvRow([
      method.name,
      method.typeLabel,
      method.dish,
      method.status,
      method.label,
      method.lastCheckOn ?? '',
      method.batchDueOn ?? '',
      method.attention ? 'YES' : 'NO',
    ]),
  )
  return toCsv([METHOD_HEADERS, ...body])
}

const CERTIFICATE_HEADERS = [
  'Supplier',
  'Contact',
  'Email',
  'Phone',
  'Title',
  'Type',
  'Reference',
  'Issued on (YYYY-MM-DD)',
  'Expires on (YYYY-MM-DD)',
  'Status',
  'File stored',
  'Source URL',
]

function supplierIndex(model: FoodSafetyReportModel): Map<string, ReportSupplierRow> {
  const map = new Map<string, ReportSupplierRow>()
  for (const section of model.sections) {
    if (section.kind !== 'suppliers') continue
    for (const supplier of section.suppliers ?? []) {
      map.set(supplier.name.trim().toUpperCase(), supplier)
    }
  }
  return map
}

function certificatesCsv(model: FoodSafetyReportModel): string {
  const certificates = model.sections
    .filter((section) => section.kind === 'certificates')
    .flatMap((section) => section.certificates ?? [])
  const suppliers = supplierIndex(model)
  const body = certificates.map((cert) => {
    const supplier = suppliers.get(cert.supplierName.trim().toUpperCase())
    return csvRow([
      cert.supplierName,
      supplier?.contact ?? '',
      supplier?.email ?? '',
      supplier?.phone ?? '',
      cert.title,
      cert.kindLabel,
      cert.reference,
      cert.issuedOn ?? '',
      cert.expiresOn ?? '',
      cert.statusLabel,
      cert.hasFile ? 'YES' : 'NO',
      cert.sourceUrl ?? '',
    ])
  })
  return toCsv([CERTIFICATE_HEADERS, ...body])
}

function textCsv(model: FoodSafetyReportModel): string {
  const lines = model.sections
    .filter((section) => section.kind === 'text')
    .flatMap((section) => section.lines ?? [])
  return toCsv(lines.map((line) => csvRow([line])))
}

export function formatFoodSafetyReportCsv(model: FoodSafetyReportModel): string {
  if (model.scope === 'methods') return methodsCsv(model)
  if (model.scope === 'suppliers') {
    const hasCertificates = model.sections.some((section) => section.kind === 'certificates')
    return hasCertificates ? certificatesCsv(model) : textCsv(model)
  }
  return recordsCsv(model)
}

export function formatFoodSafetyReportJson(model: FoodSafetyReportModel): string {
  return JSON.stringify(model, null, 2)
}
