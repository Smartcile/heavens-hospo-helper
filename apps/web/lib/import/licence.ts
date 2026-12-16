// Staff licence importer adapter (#417 PR 1). Pure — no Prisma imports.
//
// Copies an old register / spreadsheet converted by an LLM into the licence
// register. Tolerant parser: strict JSON, fenced JSON or Markdown tables.
// Import only ever CREATES or SKIPS (licences are append-only history; a
// renewal is a new row). Unknown or ambiguous staff / licence types are row
// ERRORs defaulting to SKIP — never invented.

import { extractJsonBlock } from '@/lib/menu-import'
import { parseLicenceDate } from '@/lib/licence-extract'
import { normaliseImportKey } from './similarity'
import { headerKey, parseMarkdownTables } from './markdown-table'
import type { ImportExisting, ImportIssue, ImportParseResult, ImportRow } from './types'

export interface LicenceImportValues {
  staffName: string
  licenceTypeName: string
  licenceNumber: string | null
  /** YYYY-MM-DD or null. */
  issuedOn: string | null
  /** YYYY-MM-DD or null. */
  expiresOn: string | null
  notes: string | null
}

export interface LicenceImportRefs {
  staff: { id: string; name: string }[]
  licenceTypes: { id: string; name: string; requiresExpiry: boolean; isActive: boolean }[]
}

export interface LicenceImportRefsWithExisting extends LicenceImportRefs {
  licences: {
    id: string
    staffName: string
    licenceTypeName: string
    licenceNumber: string | null
    expiresOn: string | null
  }[]
}

export function emptyLicenceImportValues(): LicenceImportValues {
  return {
    staffName: '',
    licenceTypeName: '',
    licenceNumber: null,
    issuedOn: null,
    expiresOn: null,
    notes: null,
  }
}

// ─── Prompt ──────────────────────────────────────────────────────────────────

export function buildLicenceImportPrompt({ venueName }: { venueName?: string } = {}): string {
  const venue = venueName?.trim() ? ` for ${venueName.trim()}` : ''
  return [
    `I'm importing historical staff licences and certificates${venue} into a hospitality licence register.`,
    `Read the attached document(s) (old register export, spreadsheet, paper certificates or text) and return STRICT JSON in one fenced \`\`\`json block.`,
    `Do not add commentary outside the block.`,
    ``,
    `JSON shape:`,
    `{`,
    `  "licences": [`,
    `    {`,
    `      "staffName": "JANE DOE",`,
    `      "licenceTypeName": "LCQ",`,
    `      "licenceNumber": "LCQ-1234",`,
    `      "issuedOn": "2026-01-15",`,
    `      "expiresOn": "2027-01-15",`,
    `      "notes": "RENEWED 2026"`,
    `    }`,
    `  ]`,
    `}`,
    ``,
    `Rules:`,
    `- Dates are venue-local. Use YYYY-MM-DD (convert day-first DD/MM/YYYY carefully).`,
    `- "licenceNumber" is the reference exactly as printed — keep its case, slashes and dashes. Never uppercase it. Use null when absent.`,
    `- "staffName" and "licenceTypeName" are NAMES of existing staff members and licence types in this venue. Never invent a name — leave the field out when unsure.`,
    `- One row per certificate or renewal. Renewals are new rows (never overwrite history).`,
    `- Do not invent values. Leave a field out when the source record does not have it.`,
    `- Markdown tables with columns for staff/holder, licence type, licence number, issued, expires and notes are also accepted if you cannot produce JSON.`,
  ].join('\n')
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function textOrNull(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const trimmed = String(value).trim()
  return trimmed ? trimmed : null
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function rowIssue(
  rowId: string,
  field: string,
  message: string,
  severity: ImportIssue['severity'] = 'ERROR',
  code = 'INVALID',
): ImportIssue {
  return { code, severity, rowId, field, message }
}

function failRow(
  row: ImportRow<LicenceImportValues>,
  field: string,
  message: string,
  code = 'INVALID',
): ImportRow<LicenceImportValues> {
  row.issues.push(rowIssue(row.id, field, message, 'ERROR', code))
  row.action = 'SKIP'
  row.include = false
  return row
}

function collectIssues(rows: ImportRow<LicenceImportValues>[]): ImportIssue[] {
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

function buildLicenceRow(raw: Record<string, unknown>, index: number): ImportRow<LicenceImportValues> {
  const values = emptyLicenceImportValues()
  const row: ImportRow<LicenceImportValues> = {
    id: `licence-${index + 1}`,
    values,
    include: true,
    action: 'CREATE',
    match: { status: 'NEW' },
    issues: [],
  }

  values.staffName =
    textOrNull(
      raw.staffName ?? raw.staff ?? raw.holderName ?? raw.holder ?? raw.person ?? raw.employee ?? raw.name,
    ) ?? ''
  values.licenceTypeName =
    textOrNull(
      raw.licenceTypeName ??
        raw.licenceType ??
        raw.licenseType ??
        raw.type ??
        raw.licenceClass ??
        raw.class ??
        raw.certificateType,
    ) ?? ''
  // Preserve exactly as printed — trim only, never uppercase or strip punctuation.
  values.licenceNumber = textOrNull(
    raw.licenceNumber ??
      raw.licenseNumber ??
      raw.licenceNo ??
      raw.licenseNo ??
      raw.number ??
      raw.certificateNumber ??
      raw.certificateNo ??
      raw.reference,
  )
  values.notes = textOrNull(raw.notes ?? raw.note ?? raw.comments)

  const issuedRaw = raw.issuedOn ?? raw.issued ?? raw.issueDate ?? raw.dateOfIssue ?? raw.dateIssued
  const issuedText = textOrNull(issuedRaw)
  if (issuedText) {
    const parsed = parseLicenceDate(issuedText)
    if (!parsed) failRow(row, 'issuedOn', 'THE ISSUE DATE IS NOT A VALID DATE - ROW SKIPPED', 'INVALID_DATE')
    else values.issuedOn = parsed
  }

  const expiresRaw =
    raw.expiresOn ?? raw.expires ?? raw.expiry ?? raw.expiryDate ?? raw.dateOfExpiry ?? raw.validUntil
  const expiresText = textOrNull(expiresRaw)
  if (expiresText) {
    const parsed = parseLicenceDate(expiresText)
    if (!parsed) failRow(row, 'expiresOn', 'THE EXPIRY DATE IS NOT A VALID DATE - ROW SKIPPED', 'INVALID_DATE')
    else values.expiresOn = parsed
  }

  if (!values.staffName) {
    failRow(row, 'staffName', 'STAFF NAME IS REQUIRED - ROW SKIPPED', 'MISSING_STAFF')
  }
  if (!values.licenceTypeName) {
    failRow(row, 'licenceTypeName', 'LICENCE TYPE NAME IS REQUIRED - ROW SKIPPED', 'MISSING_TYPE')
  }
  if (values.issuedOn && values.expiresOn && values.expiresOn < values.issuedOn) {
    failRow(row, 'expiresOn', 'THE EXPIRY DATE CANNOT BE BEFORE THE ISSUE DATE - ROW SKIPPED', 'INVALID_RANGE')
  }
  return row
}

// ─── JSON + Markdown parsing ─────────────────────────────────────────────────

function parseJsonAnswer(parsed: unknown): ImportParseResult<LicenceImportValues> | { error: string } {
  let items: unknown[] | null = null
  if (Array.isArray(parsed)) {
    items = parsed
  } else {
    const root = asObject(parsed)
    if (!root) return { error: 'THE ANSWER MUST BE A JSON OBJECT' }
    if (Array.isArray(root.licences)) items = root.licences
    else if (Array.isArray(root.licenses)) items = root.licenses
    else if (
      root.staffName !== undefined ||
      root.staff !== undefined ||
      root.holderName !== undefined ||
      root.licenceTypeName !== undefined
    ) {
      items = [root]
    }
  }
  if (!items || items.length === 0) return { error: 'THE ANSWER HAS NO LICENCES' }
  const rows: ImportRow<LicenceImportValues>[] = []
  items.forEach((item, i) => {
    const obj = asObject(item)
    if (obj) rows.push(buildLicenceRow(obj, i))
  })
  if (rows.length === 0) return { error: 'THE ANSWER HAS NO LICENCES' }
  return { rows, issues: collectIssues(rows) }
}

const STAFF_HEADERS = new Set([
  'staff',
  'staffname',
  'person',
  'holder',
  'holdername',
  'licenceholder',
  'licenseholder',
  'nameofholder',
  'employee',
  'name',
])
const TYPE_HEADERS = new Set([
  'licencetype',
  'licensetype',
  'type',
  'licenceclass',
  'licenseclass',
  'class',
  'certificatetype',
  'typeoflicence',
  'typeoflicense',
])
const NUMBER_HEADERS = new Set([
  'licencenumber',
  'licensenumber',
  'licenceno',
  'licenseno',
  'licence',
  'license',
  'number',
  'no',
  'certificatenumber',
  'certificateno',
  'reference',
  'referenceno',
])
const ISSUED_HEADERS = new Set(['issued', 'issuedon', 'issuedate', 'dateofissue', 'dateissued'])
const EXPIRES_HEADERS = new Set([
  'expires',
  'expireson',
  'expiry',
  'expirydate',
  'dateofexpiry',
  'expirationdate',
  'validuntil',
])
const NOTES_HEADERS = new Set(['notes', 'note', 'comments'])

function parseMarkdownAnswer(raw: string): ImportParseResult<LicenceImportValues> | null {
  const tables = parseMarkdownTables(raw)
  if (tables.length === 0) return null
  const rows: ImportRow<LicenceImportValues>[] = []
  let rowIndex = 0
  for (const table of tables) {
    const hKeys = table.headers.map(headerKey)
    const staffCol = hKeys.findIndex((key) => STAFF_HEADERS.has(key))
    const typeCol = hKeys.findIndex((key) => TYPE_HEADERS.has(key))
    const numberCol = hKeys.findIndex((key) => NUMBER_HEADERS.has(key))
    const issuedCol = hKeys.findIndex((key) => ISSUED_HEADERS.has(key))
    const expiresCol = hKeys.findIndex((key) => EXPIRES_HEADERS.has(key))
    const notesCol = hKeys.findIndex((key) => NOTES_HEADERS.has(key))
    if (staffCol < 0) continue
    if (typeCol < 0 && numberCol < 0 && expiresCol < 0) continue
    for (const cells of table.rows) {
      const cell = (index: number): string => (index >= 0 ? (cells[index] ?? '').trim() : '')
      if (cells.every((value) => !value.trim())) continue
      const rawObj: Record<string, unknown> = {
        staffName: cell(staffCol),
        licenceTypeName: cell(typeCol),
        licenceNumber: cell(numberCol),
        issuedOn: cell(issuedCol),
        expiresOn: cell(expiresCol),
        notes: cell(notesCol),
      }
      rows.push(buildLicenceRow(rawObj, rowIndex))
      rowIndex += 1
    }
  }
  if (rows.length === 0) return null
  return { rows, issues: collectIssues(rows) }
}

export function parseLicenceImportAnswer(
  raw: string,
): ImportParseResult<LicenceImportValues> | { error: string } {
  const json = extractJsonBlock(raw)
  if (json) {
    let parsed: unknown
    try {
      parsed = JSON.parse(json)
    } catch {
      return { error: 'THE ANSWER IS NOT VALID JSON' }
    }
    return parseJsonAnswer(parsed)
  }
  const md = parseMarkdownAnswer(raw)
  if (md) return md
  return { error: 'NO JSON OR RECOGNISED TABLE FOUND IN THE ANSWER' }
}

// ─── Duplicate matching + ref resolution ─────────────────────────────────────

/**
 * Duplicate key shared by the import preview and the POST route: staff + type
 * (normalised names) + licence number + expiry day. Keeping this in one place
 * means preview SKIP matches commit SKIP.
 */
export function licenceImportDuplicateKey(values: {
  staffName?: string | null
  licenceTypeName?: string | null
  licenceNumber?: string | null
  expiresOn?: string | null
}): string {
  return [
    normaliseImportKey(values.staffName ?? ''),
    normaliseImportKey(values.licenceTypeName ?? ''),
    normaliseImportKey(values.licenceNumber ?? ''),
    normaliseImportKey(values.expiresOn ?? ''),
  ].join('|')
}

/** Convert loaded refs into the flat `ImportExisting[]` shape ImportModal wants. */
export function licenceImportRefsToExisting(refs: LicenceImportRefsWithExisting): ImportExisting[] {
  return refs.licences.map((licence) => ({
    id: `licence:${licence.id}`,
    name: licenceImportDuplicateKey(licence),
  }))
}

export function matchLicenceImportRows(
  rows: ImportRow<LicenceImportValues>[],
  existing: readonly ImportExisting[],
): ImportRow<LicenceImportValues>[] {
  const existingByKey = new Map<string, string>()
  for (const item of existing) {
    if (!item.id.startsWith('licence:')) continue
    existingByKey.set(normaliseImportKey(item.name), item.id.slice('licence:'.length))
  }
  const seenInFile = new Set<string>()
  return rows.map((row) => {
    const next: ImportRow<LicenceImportValues> = { ...row, issues: [...row.issues], values: { ...row.values } }
    if (next.action === 'SKIP') return next
    const key = normaliseImportKey(licenceImportDuplicateKey(next.values))
    const label = `${next.values.staffName} — ${next.values.licenceTypeName}`.trim()
    const existingId = existingByKey.get(key)
    if (existingId) {
      next.match = { status: 'MATCH', targetId: existingId, label }
      next.action = 'SKIP'
      next.include = false
      next.issues.push(rowIssue(next.id, 'staffName', 'DUPLICATE LICENCE - ALREADY EXISTS, SKIPPED', 'WARNING', 'DUPLICATE'))
      return next
    }
    if (seenInFile.has(key)) {
      next.match = { status: 'DUPLICATE_IN_FILE', label }
      next.action = 'SKIP'
      next.include = false
      next.issues.push(rowIssue(next.id, 'staffName', 'DUPLICATE IN THIS IMPORT - SKIPPED', 'WARNING', 'DUPLICATE_IN_FILE'))
      return next
    }
    seenInFile.add(key)
    next.match = { status: 'NEW' }
    return next
  })
}

function refLookup<T extends { id: string; name: string }>(
  items: readonly T[],
): Map<string, T | 'AMBIGUOUS'> {
  const map = new Map<string, T | 'AMBIGUOUS'>()
  for (const item of items) {
    const key = normaliseImportKey(item.name)
    if (!key) continue
    if (map.has(key)) map.set(key, 'AMBIGUOUS')
    else map.set(key, item)
  }
  return map
}

export function resolveLicenceImportRefs(
  rows: ImportRow<LicenceImportValues>[],
  refs: LicenceImportRefs,
): ImportRow<LicenceImportValues>[] {
  const staff = refLookup(refs.staff)
  const types = refLookup(refs.licenceTypes)
  return rows.map((row) => {
    if (row.action === 'SKIP') return row
    const next: ImportRow<LicenceImportValues> = { ...row, issues: [...row.issues], values: { ...row.values } }
    const v = next.values

    const staffKey = normaliseImportKey(v.staffName)
    const staffFound = staff.get(staffKey)
    if (!staffFound) {
      failRow(next, 'staffName', `STAFF "${v.staffName}" NOT FOUND - ROW SKIPPED`, 'UNKNOWN_STAFF')
      return next
    }
    if (staffFound === 'AMBIGUOUS') {
      failRow(next, 'staffName', `STAFF "${v.staffName}" IS AMBIGUOUS IN THIS VENUE - ROW SKIPPED`, 'AMBIGUOUS_STAFF')
      return next
    }

    const typeKey = normaliseImportKey(v.licenceTypeName)
    const typeFound = types.get(typeKey)
    if (!typeFound) {
      failRow(next, 'licenceTypeName', `LICENCE TYPE "${v.licenceTypeName}" NOT FOUND - ROW SKIPPED`, 'UNKNOWN_TYPE')
      return next
    }
    if (typeFound === 'AMBIGUOUS') {
      failRow(
        next,
        'licenceTypeName',
        `LICENCE TYPE "${v.licenceTypeName}" IS AMBIGUOUS IN THIS VENUE - ROW SKIPPED`,
        'AMBIGUOUS_TYPE',
      )
      return next
    }
    if (!typeFound.isActive) {
      failRow(
        next,
        'licenceTypeName',
        `LICENCE TYPE "${v.licenceTypeName}" IS INACTIVE - ROW SKIPPED`,
        'INACTIVE_TYPE',
      )
      return next
    }
    if (typeFound.requiresExpiry && !v.expiresOn) {
      failRow(next, 'expiresOn', 'THIS LICENCE TYPE REQUIRES AN EXPIRY DATE - ROW SKIPPED', 'REQUIRES_EXPIRY')
      return next
    }
    return next
  })
}

/** Title/meta for the ImportModal preview rows. */
export function licenceImportRowSummary(values: LicenceImportValues): { title: string; meta?: string | null } {
  const title = values.staffName
    ? `${values.staffName} - ${values.licenceTypeName || 'UNKNOWN TYPE'}`
    : 'UNNAMED LICENCE'
  const meta =
    [
      values.licenceNumber,
      values.issuedOn ? `ISSUED ${values.issuedOn}` : null,
      values.expiresOn ? `EXPIRES ${values.expiresOn}` : null,
    ]
      .filter(Boolean)
      .join(' · ') || null
  return { title, meta }
}

/** Collect issues from every row (component/route summary convenience). */
export function collectLicenceImportIssues(rows: ImportRow<LicenceImportValues>[]): ImportIssue[] {
  return collectIssues(rows)
}
