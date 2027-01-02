// Pure helpers shared by the purchasing API routes. No Prisma imports so this
// can be imported from route handlers without dragging DB code into a bundle.

export const GST_RATE = 0.15

export type PurchasingSessionUser = {
  venueId: string
  availableVenueIds?: string[]
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const cleaned = value.replace(/[^0-9.\-]/g, '')
  if (!cleaned || cleaned === '-' || cleaned === '.' || cleaned === '-.') return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

/**
 * A single-venue session is always bound to its own venue. A multi-venue
 * session may name any venue in its accessible set (falling back to home).
 * Returns null when the requested venue is not accessible.
 */
export function resolvePurchasingVenue(
  user: PurchasingSessionUser,
  requested?: string | null,
): string | null {
  const accessible = user.availableVenueIds ?? [user.venueId]
  if (accessible.length <= 1) return user.venueId
  const venueId = String(requested || user.venueId || '').trim()
  if (!venueId) return null
  return accessible.includes(venueId) ? venueId : null
}

export function lineTotals(line: { qty: number; unitPrice: number }): number {
  return round2((Number(line.qty) || 0) * (Number(line.unitPrice) || 0))
}

export type InvoiceTaxOptions = {
  pricesIncludeTax?: boolean
}

/**
 * Net / GST / gross for one invoice line. When the invoice records
 * tax-inclusive prices (`pricesIncludeTax`), the printed unit price is gross:
 * total = qty × price, net = total / 1.15 and tax = total − net (so net + tax
 * always equals total). Otherwise the unit price is ex-GST and GST is added.
 */
export function invoiceLineTax(
  line: { qty: number; unitPrice: number },
  options: InvoiceTaxOptions = {},
): { net: number; tax: number; total: number } {
  const amount = lineTotals(line)
  if (options.pricesIncludeTax) {
    const total = amount
    const net = round2(total / (1 + GST_RATE))
    return { net, tax: round2(total - net), total }
  }
  const net = amount
  const tax = round2(net * GST_RATE)
  return { net, tax, total: round2(net + tax) }
}

export function invoiceTotals(
  lines: { qty: number; unitPrice: number }[],
  options: InvoiceTaxOptions = {},
): {
  subtotal: number
  gst: number
  total: number
} {
  if (options.pricesIncludeTax) {
    const total = round2(
      lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.unitPrice) || 0), 0),
    )
    const subtotal = round2(total / (1 + GST_RATE))
    const tax = round2(total - subtotal)
    return { subtotal, gst: tax, total }
  }
  const subtotal = round2(
    lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.unitPrice) || 0), 0),
  )
  const gst = round2(subtotal * GST_RATE)
  return { subtotal, gst, total: round2(subtotal + gst) }
}

/**
 * Ordered vs received quantities for the received-invoice view. PO-linked
 * lines show the PO line's ordered qty and its `receivedQty` when anything was
 * received; otherwise (or for non-PO lines) the invoice line qty is used.
 */
export function deriveInvoiceLineQuantities(line: {
  qty: number
  purchaseOrderLine?: { qty: number; receivedQty?: number | null } | null
}): { qtyOrdered: number; qtyReceived: number } {
  const poLine = line.purchaseOrderLine ?? null
  const qtyOrdered = poLine ? Number(poLine.qty) : Number(line.qty)
  const received = poLine ? Number(poLine.receivedQty) : 0
  const qtyReceived = poLine && Number.isFinite(received) && received > 0 ? received : Number(line.qty)
  return { qtyOrdered, qtyReceived }
}

/** Latest delivery date (ISO string) across the given deliveries, else null. */
export function deriveReceivedDate(
  deliveries: { deliveredAt?: Date | string | null }[] | null | undefined,
): string | null {
  let latest: Date | null = null
  for (const delivery of deliveries ?? []) {
    const raw = delivery?.deliveredAt
    if (!raw) continue
    const date = raw instanceof Date ? raw : new Date(String(raw))
    if (Number.isNaN(date.getTime())) continue
    if (!latest || date.getTime() > latest.getTime()) latest = date
  }
  return latest ? latest.toISOString() : null
}

export function safePdfFilename(originalName: string | undefined | null): string {
  const base = String(originalName ?? 'invoice.pdf')
    .replace(/[^a-z0-9.]+/gi, '_')
    .replace(/_+/g, '_')
  const withExt = base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`
  return `invoice-${crypto.randomUUID()}-${withExt}`
}
