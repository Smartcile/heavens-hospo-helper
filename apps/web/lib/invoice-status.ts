// Pure supplier-invoice status, match-status and line-validation helpers
// (#719). Extracted from the commit path so commit and edit derive match and
// invoice status the same way. No Prisma imports.

import { compareLineToPurchaseOrder } from './invoice-match'
import { toFiniteNumber } from './purchasing-api'

export type InvoiceLineMatchStatus = 'UNMATCHED' | 'MATCHED' | 'VARIANCE'

export type DerivedInvoiceStatus = 'DRAFT' | 'PENDING_MATCH' | 'MATCHED' | 'VARIANCE'

export const INVOICE_STATUSES = [
  'DRAFT',
  'PENDING_MATCH',
  'MATCHED',
  'VARIANCE',
  'APPROVED',
  'PAID',
  'CANCELLED',
] as const

export type SupplierInvoiceStatus = (typeof INVOICE_STATUSES)[number]

export const MANUAL_INVOICE_STATUSES = ['APPROVED', 'PAID', 'CANCELLED'] as const

export type ManualInvoiceStatus = (typeof MANUAL_INVOICE_STATUSES)[number]

const TRANSITIONS: Record<SupplierInvoiceStatus, readonly ManualInvoiceStatus[]> = {
  DRAFT: ['APPROVED', 'CANCELLED'],
  PENDING_MATCH: ['APPROVED', 'CANCELLED'],
  MATCHED: ['APPROVED', 'CANCELLED'],
  VARIANCE: ['APPROVED', 'CANCELLED'],
  APPROVED: ['PAID', 'CANCELLED'],
  PAID: [],
  CANCELLED: [],
}

export function isManualInvoiceStatus(status: string): status is ManualInvoiceStatus {
  return (MANUAL_INVOICE_STATUSES as readonly string[]).includes(status)
}

/** PAID and CANCELLED invoices are terminal: no edits or transitions. */
export function isInvoiceLocked(status: string): boolean {
  return status === 'PAID' || status === 'CANCELLED'
}

/** Manual status changes a user may request from `status`. */
export function allowedStatusTransitions(status: string): ManualInvoiceStatus[] {
  return [...(TRANSITIONS[status as SupplierInvoiceStatus] ?? [])]
}

/**
 * Line match status from the item link and the linked purchase-order line.
 * Same rule the commit path always used: no item => UNMATCHED, a differing PO
 * line => VARIANCE (wins), otherwise MATCHED.
 */
export function deriveLineMatchStatus(
  line: { inventoryItemId?: string | null; qty: number; unitPrice: number },
  poLine?: { qty: number; unitPrice: number } | null,
): InvoiceLineMatchStatus {
  let status: InvoiceLineMatchStatus = line.inventoryItemId ? 'MATCHED' : 'UNMATCHED'
  if (poLine) {
    const comparison = compareLineToPurchaseOrder(
      { qty: line.qty, unitPrice: line.unitPrice },
      { qty: poLine.qty, unitPrice: poLine.unitPrice },
    )
    if (comparison.status === 'VARIANCE') status = 'VARIANCE'
  }
  return status
}

/**
 * Invoice status derived from its lines: no lines => DRAFT, any VARIANCE =>
 * VARIANCE, every line MATCHED => MATCHED, otherwise PENDING_MATCH.
 */
export function deriveInvoiceStatus(
  lines: readonly { matchStatus?: string | null }[],
): DerivedInvoiceStatus {
  if (lines.length === 0) return 'DRAFT'
  if (lines.some((line) => line.matchStatus === 'VARIANCE')) return 'VARIANCE'
  if (lines.every((line) => line.matchStatus === 'MATCHED')) return 'MATCHED'
  return 'PENDING_MATCH'
}

export type ParsedInvoiceDate = { ok: true; value: Date | null } | { ok: false }

/** Parse a nullable invoice date; invalid input is rejected instead of NaN. */
export function parseInvoiceDate(value: unknown): ParsedInvoiceDate {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false }
  const trimmed = value.trim()
  if (!trimmed) return { ok: true, value: null }
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (dateOnly) {
    const date = new Date(`${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T00:00:00.000Z`)
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== trimmed) {
      return { ok: false }
    }
    return { ok: true, value: date }
  }
  const date = new Date(trimmed)
  if (Number.isNaN(date.getTime())) return { ok: false }
  return { ok: true, value: date }
}

export interface RawInvoiceLineInput {
  id?: unknown
  inventoryItemId?: unknown
  supplierSku?: unknown
  description?: unknown
  qty?: unknown
  uomId?: unknown
  unitPrice?: unknown
  purchaseOrderLineId?: unknown
  deliveryItemId?: unknown
}

export interface ValidatedInvoiceLineInput {
  id?: string
  inventoryItemId: string | null
  supplierSku: string | null
  description: string
  qty: number
  uomId: string | null
  unitPrice: number
  purchaseOrderLineId: string | null
  deliveryItemId: string | null
}

export type InvoiceLineValidation =
  | { ok: true; lines: ValidatedInvoiceLineInput[] }
  | { ok: false; error: string }

function idOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

function textOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const trimmed = String(value).trim()
  return trimmed || null
}

/**
 * Validate raw PUT lines (shape + scalar rules). Ownership of item / PO line /
 * delivery item and the PO-change rules are checked in the route because they
 * need the database. `matchStatus` is deliberately never read from input.
 */
export function validateInvoiceLines(
  rawLines: unknown,
  existingLineIds: Iterable<string>,
): InvoiceLineValidation {
  if (!Array.isArray(rawLines)) return { ok: false, error: 'lines must be an array' }
  if (rawLines.length === 0) return { ok: false, error: 'An invoice needs at least one line' }

  const existing = new Set(existingLineIds)
  const seen = new Set<string>()
  const lines: ValidatedInvoiceLineInput[] = []

  for (const raw of rawLines) {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'A line is not valid' }
    const line = raw as RawInvoiceLineInput

    let id: string | undefined
    if (line.id !== undefined && line.id !== null && line.id !== '') {
      if (typeof line.id !== 'string') {
        return { ok: false, error: 'A line does not belong to this invoice' }
      }
      id = line.id.trim() || undefined
    }
    if (id) {
      if (!existing.has(id)) return { ok: false, error: 'A line does not belong to this invoice' }
      if (seen.has(id)) return { ok: false, error: 'A line is listed more than once' }
      seen.add(id)
    }

    const description = String(line.description ?? '').trim()
    if (!description) return { ok: false, error: 'Every line needs a description' }
    if (description.length > 200) {
      return { ok: false, error: 'A line description cannot be longer than 200 characters' }
    }

    const qty = toFiniteNumber(line.qty)
    if (qty === null || qty <= 0) {
      return { ok: false, error: 'Every line needs a quantity greater than 0' }
    }

    const unitPrice = toFiniteNumber(line.unitPrice)
    if (unitPrice === null || unitPrice < 0) {
      return { ok: false, error: 'Every line needs a unit price of 0 or more' }
    }

    lines.push({
      id,
      inventoryItemId: idOrNull(line.inventoryItemId),
      supplierSku: textOrNull(line.supplierSku),
      description,
      qty,
      uomId: idOrNull(line.uomId),
      unitPrice,
      purchaseOrderLineId: idOrNull(line.purchaseOrderLineId),
      deliveryItemId: idOrNull(line.deliveryItemId),
    })
  }

  return { ok: true, lines }
}
