// Pure post-write verification for supplier-document automation (#231 Phase E1).
//
// "The UI said success" is not proof: after a write the caller re-reads the
// record and compares it with the approved `afterJson`. Any mismatch is
// reported — the caller never retries a mismatch, because the commit is real
// and a human has to look at it.
import { round2 } from '@/lib/purchasing-api'

export interface VerificationResult {
  ok: boolean
  mismatches: string[]
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  return value
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function asTime(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null
  if (typeof value === 'string') {
    const parsed = new Date(value)
    return Number.isFinite(parsed.getTime()) ? parsed.getTime() : null
  }
  return null
}

function sameText(expected: unknown, actual: unknown): boolean {
  return asText(expected) === asText(actual)
}

function sameNumber(expected: unknown, actual: unknown): boolean {
  const left = asNumber(expected)
  const right = asNumber(actual)
  if (left === null || right === null) return left === right
  return Math.abs(round2(left) - round2(right)) < 0.005
}

function sameDate(expected: unknown, actual: unknown): boolean {
  if (expected === null || expected === undefined || expected === '') {
    return actual === null || actual === undefined
  }
  return asTime(expected) === asTime(actual)
}

function sameId(expected: unknown, actual: unknown): boolean {
  const left = asText(expected)
  const right = asText(actual)
  return (left ?? null) === (right ?? null)
}

function sameBoolean(expected: unknown, actual: unknown): boolean {
  return Boolean(expected) === Boolean(actual)
}

/**
 * Compares an approved invoice `afterJson` with the re-read invoice row.
 *
 * The header, dates and money are compared field-by-field. Lines are compared
 * as an **unordered multiset**, because every line is created in one
 * transaction and therefore shares the same `createdAt`; Postgres is free to
 * return them in any order, and a positional comparison would fail a correctly
 * written invoice. The compared line fields are the ones common to every
 * approved line, so an older change set cannot fail on a field it never
 * proposed. Money is compared to the same 2dp the commit rounds to.
 */
export function verifyInvoiceState(afterJson: unknown, invoice: unknown): VerificationResult {
  const after = asRecord(afterJson)
  if (!after) return { ok: false, mismatches: ['AFTER_STATE'] }
  const row = asRecord(invoice)
  if (!row) return { ok: false, mismatches: ['INVOICE'] }

  const mismatches: string[] = []

  const compare = (
    label: string,
    key: string,
    check: (expected: unknown, actual: unknown) => boolean,
  ) => {
    if (!Object.prototype.hasOwnProperty.call(after, key)) return
    if (!check(after[key], row[key])) mismatches.push(label)
  }

  compare('SUPPLIER', 'supplierId', sameId)
  compare('NUMBER', 'number', sameText)
  // The commit defaults a missing currency to NZD, so only compare one the
  // approved state actually proposed.
  if (after.currency !== null && after.currency !== undefined) {
    compare('CURRENCY', 'currency', sameText)
  }
  compare('PURCHASE_ORDER', 'purchaseOrderId', sameId)
  compare('FILE', 'fileUrl', sameId)
  compare('NOTES', 'notes', sameText)
  compare('INVOICE_DATE', 'invoiceDate', sameDate)
  compare('DUE_DATE', 'dueDate', sameDate)
  // Older approved change sets do not carry the tax-mode flag; only compare it
  // when the after-state actually proposed it.
  compare('PRICES_INCLUDE_TAX', 'pricesIncludeTax', sameBoolean)
  compare('SUBTOTAL', 'subtotal', sameNumber)
  compare('GST', 'gst', sameNumber)
  compare('TOTAL', 'total', sameNumber)

  const afterLines = Array.isArray(after.lines) ? after.lines : null
  if (!afterLines) {
    mismatches.push('LINES')
    return { ok: mismatches.length === 0, mismatches }
  }
  const rowLines = Array.isArray(row.lines)
    ? row.lines.filter((line) => {
        const record = asRecord(line)
        return record ? !record.deletedAt : false
      })
    : null
  if (!rowLines) {
    mismatches.push('LINES')
    return { ok: false, mismatches }
  }
  if (afterLines.length !== rowLines.length) {
    mismatches.push('LINES.count')
    return { ok: false, mismatches }
  }

  const expectedLines = afterLines.map(asRecord)
  const actualLines = rowLines.map(asRecord)
  if (expectedLines.some((line) => line === null) || actualLines.some((line) => line === null)) {
    mismatches.push('LINES')
    return { ok: false, mismatches }
  }

  const lineChecks: LineFieldCheck[] = [
    { key: 'inventoryItemId', label: 'item', kind: 'text' },
    { key: 'supplierSku', label: 'sku', kind: 'text' },
    { key: 'description', label: 'description', kind: 'text' },
    { key: 'qty', label: 'qty', kind: 'number' },
    { key: 'uomId', label: 'unit', kind: 'text' },
    { key: 'unitPrice', label: 'unit price', kind: 'number' },
    { key: 'lineTotal', label: 'line total', kind: 'number' },
    { key: 'purchaseOrderLineId', label: 'purchase order line', kind: 'text' },
    { key: 'matchStatus', label: 'match status', kind: 'text' },
  ]
  // Only fields present on EVERY approved line are compared. The manual-import
  // bridge and the future planner emit a consistent line shape, so this is the
  // same field set as before while making an absent field unambiguous.
  const comparedFields = lineChecks.filter((check) =>
    expectedLines.every(
      (line) => line !== null && Object.prototype.hasOwnProperty.call(line, check.key),
    ),
  )

  const fieldCounts = (lines: (Record<string, unknown> | null)[], check: LineFieldCheck) => {
    const counts = new Map<string, number>()
    for (const line of lines) {
      const value = canonicalLineValue(check, line ? line[check.key] : undefined)
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    return counts
  }

  const lineKey = (line: Record<string, unknown> | null) =>
    JSON.stringify(comparedFields.map((check) => [check.key, canonicalLineValue(check, line?.[check.key])]))

  const expectedKeys = expectedLines.map(lineKey)
  const actualKeys = actualLines.map(lineKey)
  const expectedKeyCounts = countKeys(expectedKeys)
  const actualKeyCounts = countKeys(actualKeys)
  const linesMatch =
    expectedKeys.length === actualKeys.length &&
    expectedKeyCounts.size === actualKeyCounts.size &&
    [...expectedKeyCounts].every(([key, count]) => actualKeyCounts.get(key) === count)

  if (!linesMatch) {
    let reported = false
    for (const check of comparedFields) {
      if (!sameCounts(fieldCounts(expectedLines, check), fieldCounts(actualLines, check))) {
        mismatches.push(`LINES.${check.label}`)
        reported = true
      }
    }
    if (!reported) mismatches.push('LINES')
  }

  return { ok: mismatches.length === 0, mismatches }
}

type LineFieldKind = 'text' | 'number'

interface LineFieldCheck {
  key: string
  label: string
  kind: LineFieldKind
}

function canonicalLineValue(check: LineFieldCheck, value: unknown): string {
  if (check.kind === 'number') {
    const number = asNumber(value)
    return number === null ? 'null' : `n:${round2(number).toFixed(2)}`
  }
  const text = asText(value)
  return text === null ? 'null' : `t:${text}`
}

function countKeys(keys: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
  return counts
}

function sameCounts(left: Map<string, number>, right: Map<string, number>): boolean {
  if (left.size !== right.size) return false
  for (const [key, count] of left) {
    if (right.get(key) !== count) return false
  }
  return true
}
