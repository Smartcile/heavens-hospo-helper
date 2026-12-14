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

/**
 * Compares an approved invoice `afterJson` with the re-read invoice row
 * (including its live lines, ordered by creation). Only fields present in the
 * approved state are checked, so an older change set cannot fail on a field it
 * never proposed. Money is compared to the same 2dp the commit rounds to.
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

  const lineChecks: { key: string; label: string; check: (a: unknown, b: unknown) => boolean }[] = [
    { key: 'inventoryItemId', label: 'item', check: sameId },
    { key: 'supplierSku', label: 'sku', check: sameId },
    { key: 'description', label: 'description', check: sameText },
    { key: 'qty', label: 'qty', check: sameNumber },
    { key: 'uomId', label: 'unit', check: sameId },
    { key: 'unitPrice', label: 'unit price', check: sameNumber },
    { key: 'lineTotal', label: 'line total', check: sameNumber },
    { key: 'purchaseOrderLineId', label: 'purchase order line', check: sameId },
    { key: 'matchStatus', label: 'match status', check: sameText },
  ]

  afterLines.forEach((expectedLine, index) => {
    const expected = asRecord(expectedLine)
    const actual = asRecord(rowLines[index])
    if (!expected || !actual) {
      mismatches.push(`LINES[${index}]`)
      return
    }
    for (const check of lineChecks) {
      if (!Object.prototype.hasOwnProperty.call(expected, check.key)) continue
      if (!check.check(expected[check.key], actual[check.key])) {
        mismatches.push(`LINES[${index}].${check.label}`)
      }
    }
  })

  return { ok: mismatches.length === 0, mismatches }
}
