// Food-safety importer adapter (#398). Pure — no Prisma imports.
//
// Copies old-platform exports / paper records converted by an LLM into the
// SSS record types, suppliers, supplier certificates and proven methods.
// Tolerant parser: strict JSON, fenced JSON or markdown tables. Import only
// ever CREATES or SKIPS (historical records are never overwritten); unknown
// references are row ERRORs defaulting to SKIP — never invented.

import { extractJsonBlock } from '@/lib/menu-import'
import { normaliseImportKey } from './similarity'
import type { ImportExisting, ImportIssue, ImportParseResult, ImportRow } from './types'
import {
  FOOD_SAFETY_RECORD_TYPES,
  RECORD_TYPE_DEFS,
  buildRecordSummary,
  isFoodSafetyRecordType,
  isFoodSafetyTime,
  normaliseRecordInput,
  normalizeRecordData,
  recordTypeLabel,
  type FoodSafetyRecordType,
} from '@/lib/food-safety-records'
import {
  FOOD_SAFETY_METHOD_TYPES,
  METHOD_TYPE_DEFS,
  isFoodSafetyMethodType,
  methodTypeLabel,
  type FoodSafetyMethodType,
} from '@/lib/food-safety-methods'
import {
  SUPPLIER_CERTIFICATE_KINDS,
  isCertificateDay,
  isSupplierCertificateKind,
  type SupplierCertificateKind,
} from '@/lib/supplier-certificates'

export type FoodSafetyImportKind = 'SUPPLIER' | 'SUPPLIER_CERTIFICATE' | 'METHOD' | 'RECORD'

export interface FoodSafetyImportValues {
  kind: FoodSafetyImportKind
  // Supplier
  supplierName: string
  contact: string | null
  email: string | null
  phone: string | null
  notes: string | null
  // Certificate
  certSupplierName: string | null
  certKind: SupplierCertificateKind
  certTitle: string | null
  certReference: string | null
  certIssuedOn: string | null
  certExpiresOn: string | null
  certReminderDays: number
  certSourceUrl: string | null
  certNotes: string | null
  // Method
  methodName: string | null
  methodType: FoodSafetyMethodType | null
  methodDescription: string | null
  menuItemName: string | null
  // Record
  recordType: FoodSafetyRecordType | null
  recordDate: string | null
  recordTime: string | null
  recordTitle: string | null
  recordSummary: string | null
  recordNotes: string | null
  recordedByName: string | null
  staffName: string | null
  supplierRefName: string | null
  methodRefName: string | null
  menuItemRefName: string | null
  inventoryItemName: string | null
  isProof: boolean
  data: Record<string, unknown>
}

export function emptyFoodSafetyImportValues(kind: FoodSafetyImportKind): FoodSafetyImportValues {
  return {
    kind,
    supplierName: '',
    contact: null,
    email: null,
    phone: null,
    notes: null,
    certSupplierName: null,
    certKind: 'OTHER',
    certTitle: null,
    certReference: null,
    certIssuedOn: null,
    certExpiresOn: null,
    certReminderDays: 30,
    certSourceUrl: null,
    certNotes: null,
    methodName: null,
    methodType: null,
    methodDescription: null,
    menuItemName: null,
    recordType: null,
    recordDate: null,
    recordTime: null,
    recordTitle: null,
    recordSummary: null,
    recordNotes: null,
    recordedByName: null,
    staffName: null,
    supplierRefName: null,
    methodRefName: null,
    menuItemRefName: null,
    inventoryItemName: null,
    isProof: false,
    data: {},
  }
}

export interface FoodSafetyImportRefs {
  suppliers: { id: string; name: string }[]
  staff: { id: string; name: string }[]
  menuItems: { id: string; name: string }[]
  inventoryItems: { id: string; name: string }[]
  methods: { id: string; name: string }[]
}

export interface FoodSafetyImportRefsWithExisting extends FoodSafetyImportRefs {
  certificates: { id: string; supplierName: string; title: string; reference: string | null }[]
  records: { id: string; type: string; recordDate: string; summary: string | null }[]
}

// ─── Prompt ──────────────────────────────────────────────────────────────────

export function buildFoodSafetyImportPrompt({ venueName }: { venueName?: string } = {}): string {
  const venue = venueName?.trim() ? ` for ${venueName.trim()}` : ''
  const recordLines = FOOD_SAFETY_RECORD_TYPES.map((type) => {
    const def = RECORD_TYPE_DEFS[type]
    const fields = def.fields.map((field) => `${field.key}${field.kind === 'number' ? ' (number)' : field.kind === 'date' ? ' (YYYY-MM-DD)' : field.kind === 'checkbox' ? ' (true/false)' : ''}`).join(', ')
    return `- ${type} (${def.label}): ${fields}`
  }).join('\n')

  return [
    `I'm importing historical food-safety records, trusted suppliers, supplier certificates and proven methods${venue} into a hospitality food-safety system.`,
    `Read the attached document(s) (old platform export, spreadsheet, paper record photos or text) and return STRICT JSON in one fenced \`\`\`json block.`,
    `Do not add commentary outside the block.`,
    ``,
    `JSON shape:`,
    `{`,
    `  "suppliers": [`,
    `    { "name": "BIDFOOD", "contact": "JANE SMITH", "email": "orders@example.com", "phone": "0800 123 456", "notes": "DELIVERS MON-THU" }`,
    `  ],`,
    `  "certificates": [`,
    `    { "supplier": "BIDFOOD", "kind": "FOOD_REGISTRATION", "title": "MPI FOOD IMPORTER REGISTRATION", "reference": "FIMP000345", "issuedOn": null, "expiresOn": "2027-08-02", "notes": "STATUS: REGISTERED" }`,
    `  ],`,
    `  "methods": [`,
    `    { "name": "ROAST CHICKEN", "methodType": "COOK_POULTRY_MINCE_LIVER", "description": "Oven 180C to 75C core", "menuItem": "ROAST CHICKEN" }`,
    `  ],`,
    `  "records": [`,
    `    {`,
    `      "type": "FRIDGE_TEMP",`,
    `      "recordDate": "2026-12-10",`,
    `      "recordTime": "08:15",`,
    `      "isProof": false,`,
    `      "method": null,`,
    `      "supplier": null,`,
    `      "staff": null,`,
    `      "menuItem": null,`,
    `      "inventoryItem": null,`,
    `      "recordedByName": "JANE SMITH",`,
    `      "notes": "MORNING CHECK",`,
    `      "data": { "fridgeName": "FRIDGE 1", "storageKind": "CHILLED", "temperatureC": 3.2, "initials": "JS" }`,
    `    }`,
    `  ]`,
    `}`,
    ``,
    `Rules:`,
    `- Dates are venue-local. Use YYYY-MM-DD (convert day-first DD/MM/YYYY carefully). Times use HH:mm (24 hour).`,
    `- Numbers are plain numbers (no units/degree symbols). Yes/No checkboxes in "data" are true/false.`,
    `- "certificates" kinds: ${SUPPLIER_CERTIFICATE_KINDS.join(', ')}.`,
    `- "methods" methodType: ${FOOD_SAFETY_METHOD_TYPES.map((t) => `${t} (${METHOD_TYPE_DEFS[t].label})`).join(', ')}.`,
    `- "records" type must be one of the record types below. Put the type-specific fields inside "data" using the exact keys listed.`,
    `- "recordDate" is required for every record. "type" is required for every record.`,
    `- Record references ("supplier", "staff", "method", "menuItem", "inventoryItem") are NAMES of existing things in the venue. Never invent a reference — use null when unsure.`,
    `- "suppliers" names, certificate "supplier" names and method "menuItem" names must match existing venue records (or a supplier in the same answer).`,
    `- Do not invent values. Leave a field out when the source record does not have it.`,
    `- Markdown tables with a heading per record type are also accepted if you cannot produce JSON.`,
    ``,
    `Record types and their data keys:`,
    recordLines,
  ].join('\n')
}

// ─── Date / time / enum helpers ──────────────────────────────────────────────

function textOrNull(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const trimmed = String(value).trim()
  return trimmed ? trimmed : null
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const cleaned = value.replace(/,/g, '').replace(/[^0-9.\-]/g, '')
  if (!cleaned || cleaned === '-' || cleaned === '.') return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

function realDayKey(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const date = new Date(`${iso}T00:00:00.000Z`)
  if (Number.isNaN(date.getTime())) return null
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return iso
}

const MONTH_NAMES: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
}

/** Tolerant day-first date parser → YYYY-MM-DD (null when blank/unparseable). */
export function parseFoodSafetyImportDate(value: unknown): string | null {
  const raw = textOrNull(value)
  if (!raw) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return isCertificateDay(raw) ? raw : null
  if (/^\d{4}-\d{2}-\d{2}[T ]/.test(raw)) {
    const key = raw.slice(0, 10)
    return isCertificateDay(key) ? key : null
  }
  const dmy = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2}|\d{4})$/.exec(raw)
  if (dmy) {
    const day = Number(dmy[1])
    const month = Number(dmy[2])
    let year = Number(dmy[3])
    if (year < 100) year += year >= 70 ? 1900 : 2000
    return realDayKey(year, month, day)
  }
  const named = /^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/i.exec(raw)
  if (named) {
    const month = MONTH_NAMES[named[2].toLowerCase()]
    if (month) return realDayKey(Number(named[3]), month, Number(named[1]))
  }
  const namedUs = /^([a-z]+)\s+(\d{1,2}),?\s+(\d{4})$/i.exec(raw)
  if (namedUs) {
    const month = MONTH_NAMES[namedUs[1].toLowerCase()]
    if (month) return realDayKey(Number(namedUs[3]), month, Number(namedUs[2]))
  }
  return null
}

export function parseFoodSafetyImportTime(value: unknown): string | null {
  const raw = textOrNull(value)
  if (!raw) return null
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(raw)
  if (!match) return null
  const h = Number(match[1])
  const m = Number(match[2])
  if (h < 0 || h > 23 || m < 0 || m > 59) return null
  const out = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  return isFoodSafetyTime(out) ? out : null
}

function headerKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

const RECORD_TYPE_BY_LABEL = new Map<string, FoodSafetyRecordType>(
  FOOD_SAFETY_RECORD_TYPES.flatMap((type) => [
    [headerKey(RECORD_TYPE_DEFS[type].label), type] as const,
    [headerKey(type), type] as const,
  ]),
)

export function parseImportRecordType(value: unknown): FoodSafetyRecordType | null {
  const raw = textOrNull(value)
  if (!raw) return null
  const candidates = raw.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_')
  if (isFoodSafetyRecordType(candidates)) return candidates
  return RECORD_TYPE_BY_LABEL.get(headerKey(raw)) ?? null
}

function parseCertificateKind(value: unknown): SupplierCertificateKind | null {
  const raw = textOrNull(value)
  if (!raw) return null
  const direct = raw.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
  if (isSupplierCertificateKind(direct)) return direct
  const byLabel = SUPPLIER_CERTIFICATE_KINDS.find((kind) => headerKey(kind.replace(/_/g, ' ')) === headerKey(raw))
  return byLabel ?? null
}

function parseMethodType(value: unknown): FoodSafetyMethodType | null {
  const raw = textOrNull(value)
  if (!raw) return null
  const direct = raw.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
  if (isFoodSafetyMethodType(direct)) return direct
  for (const type of FOOD_SAFETY_METHOD_TYPES) {
    if (headerKey(METHOD_TYPE_DEFS[type].label) === headerKey(raw)) return type
  }
  return null
}

function rowIssue(rowId: string, field: string, message: string, severity: ImportIssue['severity'] = 'ERROR', code = 'INVALID'): ImportIssue {
  return { code, severity, rowId, field, message }
}

function failRow<T extends { id: string; action: ImportRow<T>['action']; include: boolean; issues: ImportIssue[] }>(
  row: T,
  field: string,
  message: string,
  code = 'INVALID',
): T {
  row.issues.push(rowIssue(row.id, field, message, 'ERROR', code))
  row.action = 'SKIP'
  row.include = false
  return row
}

// ─── JSON parsing ────────────────────────────────────────────────────────────

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function isObjectRecord(value: unknown): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function buildSupplierRow(raw: Record<string, unknown>, index: number): ImportRow<FoodSafetyImportValues> {
  const issues: ImportIssue[] = []
  const values = emptyFoodSafetyImportValues('SUPPLIER')
  const name = textOrNull(raw.name ?? raw.supplierName ?? raw.businessName ?? raw.supplier)
  values.supplierName = name ? name.toUpperCase() : ''
  values.contact = textOrNull(raw.contact ?? raw.contactPerson ?? raw.contactName)
  values.email = textOrNull(raw.email)
  values.phone = textOrNull(raw.phone ?? raw.phoneNumber)
  values.notes = textOrNull(raw.notes ?? raw.comments ?? raw.address)
  const row: ImportRow<FoodSafetyImportValues> = {
    id: `supplier-${index + 1}`,
    values,
    include: true,
    action: 'CREATE',
    match: { status: 'NEW' },
    issues,
  }
  if (!values.supplierName) failRow(row, 'supplierName', 'SUPPLIER NAME IS REQUIRED - ROW SKIPPED', 'MISSING_NAME')
  return row
}

function buildCertificateRow(raw: Record<string, unknown>, index: number): ImportRow<FoodSafetyImportValues> {
  const values = emptyFoodSafetyImportValues('SUPPLIER_CERTIFICATE')
  const row: ImportRow<FoodSafetyImportValues> = {
    id: `certificate-${index + 1}`,
    values,
    include: true,
    action: 'CREATE',
    match: { status: 'NEW' },
    issues: [],
  }
  const supplier = textOrNull(raw.supplier ?? raw.supplierName ?? raw.businessName ?? raw.business)
  values.certSupplierName = supplier ? supplier.toUpperCase() : null
  const title = textOrNull(raw.title ?? raw.certificate ?? raw.document ?? raw.name)
  values.certTitle = title
  values.certReference = textOrNull(raw.reference ?? raw.registrationNumber ?? raw.siteRegistrationNumber ?? raw.number)
  const kindRaw = raw.kind ?? raw.type ?? raw.certificateKind
  if (textOrNull(kindRaw)) {
    const parsed = parseCertificateKind(kindRaw)
    if (!parsed) {
      failRow(row, 'certKind', `UNKNOWN CERTIFICATE KIND "${String(kindRaw)}" - ROW SKIPPED`, 'UNKNOWN_KIND')
    } else {
      values.certKind = parsed
    }
  } else {
    values.certKind = 'OTHER'
  }
  const issued = parseFoodSafetyImportDate(raw.issuedOn ?? raw.issued ?? raw.issueDate)
  if (textOrNull(raw.issuedOn ?? raw.issued ?? raw.issueDate) && !issued) {
    failRow(row, 'certIssuedOn', 'THE ISSUE DATE IS NOT A VALID DATE - ROW SKIPPED', 'INVALID_DATE')
  }
  const expires = parseFoodSafetyImportDate(raw.expiresOn ?? raw.expires ?? raw.expiryDate ?? raw.expiry)
  if (textOrNull(raw.expiresOn ?? raw.expires ?? raw.expiryDate ?? raw.expiry) && !expires) {
    failRow(row, 'certExpiresOn', 'THE EXPIRY DATE IS NOT A VALID DATE - ROW SKIPPED', 'INVALID_DATE')
  }
  values.certIssuedOn = issued
  values.certExpiresOn = expires
  const reminder = numberOrNull(raw.reminderDays)
  values.certReminderDays = reminder != null ? Math.min(365, Math.max(0, Math.trunc(reminder))) : 30
  values.certSourceUrl = textOrNull(raw.sourceUrl)
  values.certNotes = textOrNull(raw.notes)
  if (!values.certSupplierName) failRow(row, 'certSupplierName', 'CERTIFICATE SUPPLIER IS REQUIRED - ROW SKIPPED', 'MISSING_SUPPLIER')
  if (!values.certTitle) failRow(row, 'certTitle', 'CERTIFICATE TITLE IS REQUIRED - ROW SKIPPED', 'MISSING_TITLE')
  return row
}

function buildMethodRow(raw: Record<string, unknown>, index: number): ImportRow<FoodSafetyImportValues> {
  const values = emptyFoodSafetyImportValues('METHOD')
  const row: ImportRow<FoodSafetyImportValues> = {
    id: `method-${index + 1}`,
    values,
    include: true,
    action: 'CREATE',
    match: { status: 'NEW' },
    issues: [],
  }
  values.methodName = textOrNull(raw.name ?? raw.methodName ?? raw.method)
  values.methodDescription = textOrNull(raw.description ?? raw.notes)
  values.menuItemName = textOrNull(raw.menuItem ?? raw.menuItemName ?? raw.dish)
  const typeRaw = raw.methodType ?? raw.type ?? raw.kind
  if (textOrNull(typeRaw)) {
    const parsed = parseMethodType(typeRaw)
    if (!parsed) {
      failRow(row, 'methodType', `UNKNOWN METHOD TYPE "${String(typeRaw)}" - ROW SKIPPED`, 'UNKNOWN_KIND')
    } else {
      values.methodType = parsed
    }
  }
  if (!values.methodName) failRow(row, 'methodName', 'METHOD NAME IS REQUIRED - ROW SKIPPED', 'MISSING_NAME')
  if (!values.methodType) failRow(row, 'methodType', 'METHOD TYPE IS REQUIRED - ROW SKIPPED', 'MISSING_TYPE')
  return row
}

function buildRecordRow(raw: Record<string, unknown>, index: number): ImportRow<FoodSafetyImportValues> {
  const values = emptyFoodSafetyImportValues('RECORD')
  const row: ImportRow<FoodSafetyImportValues> = {
    id: `record-${index + 1}`,
    values,
    include: true,
    action: 'CREATE',
    match: { status: 'NEW' },
    issues: [],
  }
  const typeRaw = raw.type ?? raw.recordType
  const type = parseImportRecordType(typeRaw)
  if (!type) {
    failRow(
      row,
      'recordType',
      typeRaw == null ? 'RECORD TYPE IS REQUIRED - ROW SKIPPED' : `UNKNOWN RECORD TYPE "${String(typeRaw)}" - ROW SKIPPED`,
      'UNKNOWN_TYPE',
    )
    return row
  }
  values.recordType = type

  const dateRaw = raw.recordDate ?? raw.date
  const date = parseFoodSafetyImportDate(dateRaw)
  if (!date) {
    failRow(
      row,
      'recordDate',
      textOrNull(dateRaw) ? 'THE RECORD DATE IS NOT A VALID DATE - ROW SKIPPED' : 'RECORD DATE IS REQUIRED - ROW SKIPPED',
      'INVALID_DATE',
    )
  } else {
    values.recordDate = date
  }

  const timeRaw = raw.recordTime ?? raw.time
  if (textOrNull(timeRaw)) {
    const time = parseFoodSafetyImportTime(timeRaw)
    if (!time) failRow(row, 'recordTime', 'THE RECORD TIME IS NOT VALID (USE HH:mm) - ROW SKIPPED', 'INVALID_TIME')
    else values.recordTime = time
  }

  const rawData: Record<string, unknown> = {}
  const nested = asObject(raw.data) ?? asObject(raw.values)
  if (nested) Object.assign(rawData, nested)
  for (const field of RECORD_TYPE_DEFS[type].fields) {
    if (raw[field.key] !== undefined && rawData[field.key] === undefined) rawData[field.key] = raw[field.key]
  }
  values.data = normalizeRecordData(type, rawData)

  values.isProof = raw.isProof === true || raw.proof === true || (nested?.isProof === true)
  values.recordTitle = textOrNull(raw.title ?? raw.recordTitle)
  values.recordSummary = textOrNull(raw.summary) || buildRecordSummary(type, values.data) || null
  values.recordNotes = textOrNull(raw.notes ?? raw.note)
  values.recordedByName = textOrNull(raw.recordedByName ?? raw.recordedBy ?? raw.checker)
  values.staffName = textOrNull(raw.staff ?? raw.staffName)
  values.supplierRefName = textOrNull(raw.supplier ?? raw.supplierName)
  values.methodRefName = textOrNull(raw.method ?? raw.methodName)
  values.menuItemRefName = textOrNull(raw.menuItem ?? raw.menuItemName)
  values.inventoryItemName = textOrNull(raw.inventoryItem ?? raw.inventoryItemName)
  return row
}

function collectIssuesOrphans(rows: ImportRow<FoodSafetyImportValues>[]): ImportIssue[] {
  const general: ImportIssue[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    for (const issue of row.issues) {
      const key = `${row.id}|${issue.code}|${issue.message}`
      if (seen.has(key)) continue
      seen.add(key)
      general.push(issue)
    }
  }
  return general
}

function parseJsonAnswer(root: Record<string, unknown>): ImportParseResult<FoodSafetyImportValues> | { error: string } {
  const suppliers = asArray(root.suppliers)
  const certificates = asArray(root.certificates ?? root.supplierCertificates)
  const methods = asArray(root.methods)
  const records = asArray(root.records)
  if (suppliers.length + certificates.length + methods.length + records.length === 0) {
    return { error: 'THE ANSWER HAS NO SUPPLIERS, CERTIFICATES, METHODS OR RECORDS' }
  }
  const rows: ImportRow<FoodSafetyImportValues>[] = []
  suppliers.forEach((item, i) => {
    const obj = asObject(item)
    if (obj) rows.push(buildSupplierRow(obj, i))
  })
  certificates.forEach((item, i) => {
    const obj = asObject(item)
    if (obj) rows.push(buildCertificateRow(obj, i))
  })
  methods.forEach((item, i) => {
    const obj = asObject(item)
    if (obj) rows.push(buildMethodRow(obj, i))
  })
  records.forEach((item, i) => {
    const obj = asObject(item)
    if (obj) rows.push(buildRecordRow(obj, i))
  })
  return { rows, issues: collectIssuesOrphans(rows) }
}

// ─── Markdown table fallback ─────────────────────────────────────────────────

interface MdTable {
  context: string
  headers: string[]
  rows: string[][]
}

function splitMdRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
  return trimmed.split('|').map((cell) => cell.trim())
}

function parseMarkdownTables(text: string): MdTable[] {
  const lines = text.split(/\r?\n/)
  const tables: MdTable[] = []
  let context = ''
  let index = 0
  while (index < lines.length) {
    const line = lines[index].trim()
    const heading = /^#{1,6}\s+(.+)$/.exec(line)
    if (heading) {
      context = heading[1].replace(/[#*_`]/g, '').trim()
      index += 1
      continue
    }
    if (line.startsWith('|') && line.endsWith('|') && line.includes('|')) {
      const headerCells = splitMdRow(line)
      const next = (lines[index + 1] ?? '').trim()
      const sepCells = next.startsWith('|') ? splitMdRow(next) : []
      const isSeparator = sepCells.length > 0 && sepCells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s/g, '')))
      if (headerCells.length > 0 && isSeparator) {
        const rows: string[][] = []
        let cursor = index + 2
        while (cursor < lines.length) {
          const rowLine = lines[cursor].trim()
          if (!rowLine.startsWith('|') || !rowLine.endsWith('|')) break
          const cells = splitMdRow(rowLine)
          if (cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s/g, '')))) {
            cursor += 1
            continue
          }
          rows.push(cells)
          cursor += 1
        }
        tables.push({ context, headers: headerCells, rows })
        index = cursor
        continue
      }
    }
    index += 1
  }
  return tables
}

function fieldForHeader(type: FoodSafetyRecordType, header: string) {
  const def = RECORD_TYPE_DEFS[type]
  const key = headerKey(header)
  const direct = def.fields.find((field) => headerKey(field.key) === key || headerKey(field.label) === key)
  if (direct) return direct
  if (['temperature', 'temperaturec', 'temp', 'tempc'].includes(key)) {
    const temp = def.fields.find((field) => ['temperatureC', 'tempC', 'coreTempC', 'cookedTempC', 'internalEndTempC'].includes(field.key))
    if (temp) return temp
  }
  if (['initials', 'checkerinitials', 'initialssignature', 'signedby'].includes(key)) {
    return def.fields.find((field) => field.key === 'initials')
  }
  return null
}

function markdownRecordTables(tables: MdTable[]): ImportParseResult<FoodSafetyImportValues> {
  const rows: ImportRow<FoodSafetyImportValues>[] = []
  let recordIndex = 0
  for (const table of tables) {
    const headers = table.headers
    const hKeys = headers.map(headerKey)
    const contextType = parseImportRecordType(table.context)
    const recordTypeCol = hKeys.findIndex((key) => key === 'recordtype')
    const dateCol = hKeys.findIndex((key) => key === 'date' || key === 'recorddate')
    const typeColCandidate = hKeys.findIndex((key) => key === 'type')
    const isRecordTable = !!contextType
      || (recordTypeCol >= 0)
      || (dateCol >= 0 && typeColCandidate >= 0 && table.rows.some((row) => !!parseImportRecordType(row[typeColCandidate])))
    if (!isRecordTable) continue

    for (const cells of table.rows) {
      let type: FoodSafetyRecordType | null = contextType
      if (!type && recordTypeCol >= 0) type = parseImportRecordType(cells[recordTypeCol])
      if (!type && typeColCandidate >= 0) type = parseImportRecordType(cells[typeColCandidate])
      if (!type) continue
      const raw: Record<string, unknown> = { type }
      for (let i = 0; i < headers.length; i += 1) {
        const cell = (cells[i] ?? '').trim()
        if (!cell) continue
        const hk = hKeys[i]
        const header = headers[i]
        if (i === recordTypeCol) continue
        if (headerKey(header) === 'type' && parseImportRecordType(cell) && type && parseImportRecordType(cell) === type) continue
        if (hk === 'date' || hk === 'recorddate') { raw.recordDate = cell; continue }
        if (hk === 'time' || hk === 'recordtime') { raw.recordTime = cell; continue }
        if (hk === 'title') { raw.title = cell; continue }
        if (hk === 'notes' || hk === 'note') { raw.notes = cell; continue }
        if (hk === 'staff' || hk === 'staffname') { raw.staff = cell; continue }
        if (hk === 'supplier' || hk === 'suppliername') { raw.supplier = cell; continue }
        if (hk === 'method' || hk === 'methodname') { raw.method = cell; continue }
        if (hk === 'recordedby' || hk === 'recordedbyname' || hk === 'checker') { raw.recordedByName = cell; continue }
        const field = fieldForHeader(type, header)
        if (field) {
          raw[field.key] = cell
        } else if (headerKey(header) === 'type') {
          const typeField = fieldForHeader(type, 'type')
          if (typeField) raw[typeField.key] = cell
        }
      }
      rows.push(buildRecordRow(raw, recordIndex))
      recordIndex += 1
    }
  }
  return { rows, issues: collectIssuesOrphans(rows) }
}

function supplierNameFromHeader(header: string): boolean {
  const key = headerKey(header)
  return ['supplier', 'suppliername', 'businessname', 'name', 'trustedsupplier', 'business'].includes(key)
}

function markdownSupplierTables(tables: MdTable[]): { suppliers: ImportRow<FoodSafetyImportValues>[]; certificates: ImportRow<FoodSafetyImportValues>[] } {
  const suppliers: ImportRow<FoodSafetyImportValues>[] = []
  const certificates: ImportRow<FoodSafetyImportValues>[] = []
  let supplierIndex = 0
  let certIndex = 0
  for (const table of tables) {
    const hKeys = table.headers.map(headerKey)
    const hasSupplier = hKeys.some(supplierNameFromHeader)
    if (!hasSupplier) continue
    // Skip tables already consumed as record tables (have a record type context).
    if (parseImportRecordType(table.context)) continue
    const hasDateRecord = hKeys.includes('date') && hKeys.some((k) => k === 'recordtype' || k === 'recorddate')
    if (hasDateRecord) continue

    const hasContact = hKeys.some((k) => ['contactperson', 'contact', 'phone', 'email', 'address'].includes(k))
    const hasCert = hKeys.some((k) => ['certificate', 'title', 'kind', 'certificatekind', 'document'].includes(k))
    const hasExpiryOrReg = hKeys.some((k) => ['expiry', 'expires', 'expirydate', 'registrationexpirydate', 'registrationnumber', 'siteregistrationnumber', 'reference'].includes(k))

    if (hasContact && !hasCert) {
      for (const cells of table.rows) {
        const raw: Record<string, unknown> = {}
        for (let i = 0; i < table.headers.length; i += 1) {
          const cell = (cells[i] ?? '').trim()
          if (!cell) continue
          const key = hKeys[i]
          if (supplierNameFromHeader(table.headers[i])) raw.name = cell
          else if (['contactperson', 'contact', 'contactname'].includes(key)) raw.contact = cell
          else if (key === 'phone' || key === 'phonenumber') raw.phone = cell
          else if (key === 'email') raw.email = cell
          else if (['notes', 'comments', 'address', 'goods', 'goodssupplied'].includes(key)) {
            raw.notes = raw.notes ? `${raw.notes} | ${table.headers[i]}: ${cell}` : `${table.headers[i]}: ${cell}`
          } else if (hasExpiryOrReg || key.includes('registration') || key.includes('expiry')) {
            raw.notes = raw.notes ? `${raw.notes} | ${table.headers[i]}: ${cell}` : `${table.headers[i]}: ${cell}`
          }
        }
        if (raw.name) {
          suppliers.push(buildSupplierRow(raw, supplierIndex))
          supplierIndex += 1
        }
      }
      continue
    }

    if (hasCert || hasExpiryOrReg) {
      for (const cells of table.rows) {
        const raw: Record<string, unknown> = {}
        for (let i = 0; i < table.headers.length; i += 1) {
          const cell = (cells[i] ?? '').trim()
          if (!cell) continue
          const key = hKeys[i]
          if (supplierNameFromHeader(table.headers[i])) raw.supplier = cell
          else if (['certificate', 'title', 'document', 'certificatetitle'].includes(key)) raw.title = cell
          else if (['kind', 'type', 'certificatekind'].includes(key)) raw.kind = cell
          else if (['reference', 'registrationnumber', 'siteregistrationnumber', 'number'].includes(key)) raw.reference = cell
          else if (['expiry', 'expires', 'expirydate', 'registrationexpirydate'].includes(key)) raw.expiresOn = cell
          else if (['issued', 'issuedon', 'issueddate'].includes(key)) raw.issuedOn = cell
          else if (key === 'notes' || key === 'comments') raw.notes = cell
        }
        if (!raw.title) {
          const reg = textOrNull(raw.reference)
          if (reg) raw.title = `FOOD REGISTRATION ${reg}`
        }
        if (raw.supplier && raw.title) {
          certificates.push(buildCertificateRow(raw, certIndex))
          certIndex += 1
        }
      }
    }
  }
  return { suppliers, certificates }
}

function parseMarkdownAnswer(raw: string): ImportParseResult<FoodSafetyImportValues> | null {
  const tables = parseMarkdownTables(raw)
  if (tables.length === 0) return null
  const recordResult = markdownRecordTables(tables)
  const { suppliers, certificates } = markdownSupplierTables(tables)
  const rows = [...suppliers, ...certificates, ...recordResult.rows]
  if (rows.length === 0) return null
  return { rows, issues: collectIssuesOrphans(rows) }
}

export function parseFoodSafetyImportAnswer(
  raw: string,
): ImportParseResult<FoodSafetyImportValues> | { error: string } {
  const json = extractJsonBlock(raw)
  if (json) {
    let parsed: unknown
    try {
      parsed = JSON.parse(json)
    } catch {
      return { error: 'THE ANSWER IS NOT VALID JSON' }
    }
    const root = asObject(parsed)
    if (!root) return { error: 'THE ANSWER MUST BE A JSON OBJECT' }
    return parseJsonAnswer(root)
  }
  const md = parseMarkdownAnswer(raw)
  if (md) return md
  return { error: 'NO JSON OR RECOGNISED TABLE FOUND IN THE ANSWER' }
}

// ─── Ref resolution + duplicate matching ─────────────────────────────────────

function refLookup(items: readonly { id: string; name: string }[]): Map<string, { id: string; name: string } | 'AMBIGUOUS'> {
  const map = new Map<string, { id: string; name: string } | 'AMBIGUOUS'>()
  for (const item of items) {
    const key = normaliseImportKey(item.name)
    if (!key) continue
    if (map.has(key)) map.set(key, 'AMBIGUOUS')
    else map.set(key, { id: item.id, name: item.name })
  }
  return map
}

export function resolveFoodSafetyImportRefs(
  rows: ImportRow<FoodSafetyImportValues>[],
  refs: FoodSafetyImportRefs,
): ImportRow<FoodSafetyImportValues>[] {
  const suppliers = refLookup(refs.suppliers)
  const staff = refLookup(refs.staff)
  const menuItems = refLookup(refs.menuItems)
  const inventoryItems = refLookup(refs.inventoryItems)
  const methods = refLookup(refs.methods)

  const batchSupplierNames = new Set(
    rows
      .filter((row) => row.values.kind === 'SUPPLIER' && row.values.supplierName)
      .map((row) => normaliseImportKey(row.values.supplierName)),
  )
  const batchMethodNames = new Set(
    rows
      .filter((row) => row.values.kind === 'METHOD' && row.values.methodName)
      .map((row) => normaliseImportKey(row.values.methodName ?? '')),
  )

  const supplierKnown = (name: string): boolean => {
    const key = normaliseImportKey(name)
    if (!key) return false
    if (batchSupplierNames.has(key)) return true
    const found = suppliers.get(key)
    return !!found && found !== 'AMBIGUOUS'
  }
  const exactLookup = (map: Map<string, { id: string; name: string } | 'AMBIGUOUS'>, name: string): boolean => {
    const found = map.get(normaliseImportKey(name))
    return !!found && found !== 'AMBIGUOUS'
  }

  return rows.map((row) => {
    if (row.action === 'SKIP') return row
    const next: ImportRow<FoodSafetyImportValues> = { ...row, values: { ...row.values }, issues: [...row.issues] }
    const v = next.values
    if (v.kind === 'SUPPLIER_CERTIFICATE') {
      if (!v.certSupplierName || !supplierKnown(v.certSupplierName)) {
        failRow(next, 'certSupplierName', `SUPPLIER "${v.certSupplierName ?? ''}" NOT FOUND - ROW SKIPPED`, 'UNKNOWN_REF')
      }
    } else if (v.kind === 'METHOD') {
      if (v.menuItemName && !exactLookup(menuItems, v.menuItemName)) {
        failRow(next, 'menuItemName', `MENU ITEM "${v.menuItemName}" NOT FOUND - ROW SKIPPED`, 'UNKNOWN_REF')
      }
    } else if (v.kind === 'RECORD') {
      if (v.supplierRefName && !supplierKnown(v.supplierRefName)) {
        failRow(next, 'supplierRefName', `SUPPLIER "${v.supplierRefName}" NOT FOUND - ROW SKIPPED`, 'UNKNOWN_REF')
      }
      if (next.action !== 'SKIP' && v.staffName && !exactLookup(staff, v.staffName)) {
        failRow(next, 'staffName', `STAFF "${v.staffName}" NOT FOUND - ROW SKIPPED`, 'UNKNOWN_REF')
      }
      if (next.action !== 'SKIP' && v.methodRefName) {
        const key = normaliseImportKey(v.methodRefName)
        const knownMethod = batchMethodNames.has(key) || exactLookup(methods, v.methodRefName)
        if (!knownMethod) failRow(next, 'methodRefName', `METHOD "${v.methodRefName}" NOT FOUND - ROW SKIPPED`, 'UNKNOWN_REF')
      }
      if (next.action !== 'SKIP' && v.menuItemRefName && !exactLookup(menuItems, v.menuItemRefName)) {
        failRow(next, 'menuItemRefName', `MENU ITEM "${v.menuItemRefName}" NOT FOUND - ROW SKIPPED`, 'UNKNOWN_REF')
      }
      if (next.action !== 'SKIP' && v.inventoryItemName && !exactLookup(inventoryItems, v.inventoryItemName)) {
        failRow(next, 'inventoryItemName', `INVENTORY ITEM "${v.inventoryItemName}" NOT FOUND - ROW SKIPPED`, 'UNKNOWN_REF')
      }
    }
    return next
  })
}

/**
 * Duplicate key shared by the import preview and the POST route: type + date +
 * the summary that normaliseRecordInput will store (400-char cap / derived
 * fallback). Keeping this in one place means preview SKIP matches commit SKIP.
 */
export function foodSafetyRecordDuplicateKey(
  type: string,
  recordDate: string | null | undefined,
  summary: string | null | undefined,
): string {
  return `${normaliseImportKey(type)}|${normaliseImportKey(recordDate ?? '')}|${normaliseImportKey(summary ?? '')}`
}

function committedRecordSummary(values: FoodSafetyImportValues): string {
  if (!values.recordType || !values.recordDate) return values.recordSummary ?? ''
  const parsed = normaliseRecordInput({
    type: values.recordType,
    recordDate: values.recordDate,
    recordTime: values.recordTime,
    summary: values.recordSummary,
    data: values.data,
  })
  return parsed.ok ? parsed.value.summary : values.recordSummary ?? ''
}

/** Convert loaded refs into the flat `ImportExisting[]` shape ImportModal wants. */
export function foodSafetyRefsToExisting(refs: FoodSafetyImportRefsWithExisting): ImportExisting[] {
  return [
    ...refs.suppliers.map((s) => ({ id: `supplier:${s.id}`, name: s.name })),
    ...refs.methods.map((m) => ({ id: `method:${m.id}`, name: m.name })),
    ...refs.certificates.map((c) => ({
      id: `cert:${c.id}`,
      name: `${normaliseImportKey(c.supplierName)}|${normaliseImportKey(c.title)}|${normaliseImportKey(c.reference ?? '')}`,
    })),
    ...refs.records.map((r) => ({
      id: `record:${r.id}`,
      name: foodSafetyRecordDuplicateKey(r.type, r.recordDate, r.summary),
    })),
  ]
}

function valuesForExistingId(id: string): { kind: string; targetId: string } {
  const [kind, ...rest] = id.split(':')
  return { kind, targetId: rest.join(':') }
}

export function matchFoodSafetyImportRows(
  rows: ImportRow<FoodSafetyImportValues>[],
  existing: readonly ImportExisting[],
): ImportRow<FoodSafetyImportValues>[] {
  const supplierIds = new Map<string, string>()
  const methodIds = new Map<string, string>()
  const certIds = new Map<string, string>()
  const recordIds = new Map<string, string>()
  for (const item of existing) {
    const { kind, targetId } = valuesForExistingId(item.id)
    if (kind === 'supplier') supplierIds.set(normaliseImportKey(item.name), targetId)
    else if (kind === 'method') methodIds.set(normaliseImportKey(item.name), targetId)
    else if (kind === 'cert') certIds.set(normaliseImportKey(item.name), targetId)
    else if (kind === 'record') recordIds.set(normaliseImportKey(item.name), targetId)
  }

  return rows.map((row) => {
    const next: ImportRow<FoodSafetyImportValues> = { ...row, issues: [...row.issues], values: { ...row.values } }
    const v = next.values
    if (v.kind === 'SUPPLIER') {
      const existingId = supplierIds.get(normaliseImportKey(v.supplierName))
      next.match = existingId ? { status: 'MATCH', targetId: existingId, label: v.supplierName } : { status: 'NEW' }
    } else if (v.kind === 'METHOD') {
      const name = v.methodName ?? ''
      const existingId = methodIds.get(normaliseImportKey(name))
      next.match = existingId ? { status: 'MATCH', targetId: existingId, label: name } : { status: 'NEW' }
    } else if (v.kind === 'SUPPLIER_CERTIFICATE') {
      const key = `${normaliseImportKey(v.certSupplierName ?? '')}|${normaliseImportKey(v.certTitle ?? '')}|${normaliseImportKey(v.certReference ?? '')}`
      const existingId = certIds.get(key)
      if (existingId && next.action !== 'SKIP') {
        next.match = { status: 'MATCH', targetId: existingId, label: v.certTitle ?? '' }
        next.action = 'SKIP'
        next.include = false
        next.issues.push(rowIssue(next.id, 'certTitle', 'DUPLICATE CERTIFICATE - ALREADY EXISTS, SKIPPED', 'WARNING', 'DUPLICATE'))
      } else if (!existingId) {
        next.match = { status: 'NEW' }
      }
    } else if (v.kind === 'RECORD') {
      const key = foodSafetyRecordDuplicateKey(
        v.recordType ?? '',
        v.recordDate,
        committedRecordSummary(v),
      )
      const existingId = recordIds.get(key)
      if (existingId && next.action !== 'SKIP') {
        next.match = { status: 'MATCH', targetId: existingId, label: v.recordSummary ?? v.recordType ?? '' }
        next.action = 'SKIP'
        next.include = false
        next.issues.push(rowIssue(next.id, 'recordSummary', 'DUPLICATE RECORD - ALREADY EXISTS, SKIPPED', 'WARNING', 'DUPLICATE'))
      } else if (!existingId) {
        next.match = { status: 'NEW' }
      }
    }
    return next
  })
}

/** Titles/meta for the ImportModal preview rows. */
export function foodSafetyImportRowSummary(values: FoodSafetyImportValues): { title: string; meta?: string | null } {
  switch (values.kind) {
    case 'SUPPLIER':
      return { title: `SUPPLIER: ${values.supplierName || 'UNNAMED'}`, meta: [values.contact, values.phone, values.email].filter(Boolean).join(' · ') || null }
    case 'SUPPLIER_CERTIFICATE':
      return {
        title: `CERT: ${values.certTitle ?? 'UNTITLED'}`,
        meta: [values.certSupplierName, values.certExpiresOn ? `EXPIRES ${values.certExpiresOn}` : null].filter(Boolean).join(' · ') || null,
      }
    case 'METHOD':
      return {
        title: `METHOD: ${values.methodName ?? 'UNNAMED'}`,
        meta: [values.methodType ? methodTypeLabel(values.methodType) : null, values.menuItemName].filter(Boolean).join(' · ') || null,
      }
    default:
      return {
        title: `RECORD: ${values.recordType ? recordTypeLabel(values.recordType) : 'UNKNOWN'}`,
        meta: [values.recordDate, values.recordSummary].filter(Boolean).join(' · ') || null,
      }
  }
}

/** Collect issues from every row (component/route summary convenience). */
export function collectFoodSafetyImportIssues(rows: ImportRow<FoodSafetyImportValues>[]): ImportIssue[] {
  return collectIssuesOrphans(rows)
}

/** True only for a known record type (re-exported for tests/route validation). */
export function isImportedRecordType(value: unknown): value is FoodSafetyRecordType {
  return isFoodSafetyRecordType(value)
}
