import { describe, expect, it } from 'vitest'
import {
  deriveInvoiceLineQuantities,
  deriveReceivedDate,
  invoiceLineTax,
  invoiceTotals,
} from './purchasing-api'

describe('invoiceTotals', () => {
  it('keeps the exclusive (default) GST maths unchanged', () => {
    expect(invoiceTotals([{ qty: 3, unitPrice: 3.33 }])).toEqual({
      subtotal: 9.99,
      gst: 1.5,
      total: 11.49,
    })
    expect(invoiceTotals([{ qty: 2, unitPrice: 10 }], { pricesIncludeTax: false })).toEqual({
      subtotal: 20,
      gst: 3,
      total: 23,
    })
  })

  it('treats printed prices as gross when pricesIncludeTax is true', () => {
    expect(invoiceTotals([{ qty: 1, unitPrice: 115 }], { pricesIncludeTax: true })).toEqual({
      subtotal: 100,
      gst: 15,
      total: 115,
    })
    expect(invoiceTotals([{ qty: 1, unitPrice: 10 }], { pricesIncludeTax: true })).toEqual({
      subtotal: 8.7,
      gst: 1.3,
      total: 10,
    })
    expect(
      invoiceTotals(
        [
          { qty: 2, unitPrice: 10 },
          { qty: 1, unitPrice: 5 },
        ],
        { pricesIncludeTax: true },
      ),
    ).toEqual({ subtotal: 21.74, gst: 3.26, total: 25 })
  })

  it('always satisfies subtotal + gst === total in both modes', () => {
    const lines = [
      { qty: 3, unitPrice: 3.33 },
      { qty: 1.5, unitPrice: 7.77 },
      { qty: 7, unitPrice: 0.99 },
    ]
    for (const pricesIncludeTax of [false, true]) {
      const totals = invoiceTotals(lines, { pricesIncludeTax })
      expect(Math.round((totals.subtotal + totals.gst) * 100) / 100).toBe(totals.total)
    }
  })
})

describe('invoiceLineTax', () => {
  it('adds GST to an exclusive line', () => {
    expect(invoiceLineTax({ qty: 2, unitPrice: 10 })).toEqual({ net: 20, tax: 3, total: 23 })
    expect(invoiceLineTax({ qty: 3, unitPrice: 3.33 }, { pricesIncludeTax: false })).toEqual({
      net: 9.99,
      tax: 1.5,
      total: 11.49,
    })
  })

  it('splits GST out of an inclusive line', () => {
    expect(invoiceLineTax({ qty: 1, unitPrice: 115 }, { pricesIncludeTax: true })).toEqual({
      net: 100,
      tax: 15,
      total: 115,
    })
    expect(invoiceLineTax({ qty: 1, unitPrice: 10 }, { pricesIncludeTax: true })).toEqual({
      net: 8.7,
      tax: 1.3,
      total: 10,
    })
    const line = invoiceLineTax({ qty: 2, unitPrice: 10 }, { pricesIncludeTax: true })
    expect(Math.round((line.net + line.tax) * 100) / 100).toBe(line.total)
  })
})

describe('deriveInvoiceLineQuantities', () => {
  it('uses the PO line ordered qty and its received qty when received', () => {
    expect(
      deriveInvoiceLineQuantities({
        qty: 2,
        purchaseOrderLine: { qty: 5, receivedQty: 4 },
      }),
    ).toEqual({ qtyOrdered: 5, qtyReceived: 4 })
  })

  it('falls back to the invoice qty when nothing is received yet or there is no PO line', () => {
    expect(
      deriveInvoiceLineQuantities({
        qty: 2,
        purchaseOrderLine: { qty: 5, receivedQty: 0 },
      }),
    ).toEqual({ qtyOrdered: 5, qtyReceived: 2 })
    expect(deriveInvoiceLineQuantities({ qty: 3, purchaseOrderLine: null })).toEqual({
      qtyOrdered: 3,
      qtyReceived: 3,
    })
    expect(deriveInvoiceLineQuantities({ qty: 3 })).toEqual({
      qtyOrdered: 3,
      qtyReceived: 3,
    })
  })
})

describe('deriveReceivedDate', () => {
  it('returns the latest deliveredAt as an ISO string', () => {
    expect(
      deriveReceivedDate([
        { deliveredAt: '2026-11-02T00:00:00.000Z' },
        { deliveredAt: new Date('2026-11-05T00:00:00.000Z') },
        { deliveredAt: null },
      ]),
    ).toBe('2026-11-05T00:00:00.000Z')
  })

  it('returns null when there are no usable deliveries', () => {
    expect(deriveReceivedDate([])).toBeNull()
    expect(deriveReceivedDate(null)).toBeNull()
    expect(deriveReceivedDate([{ deliveredAt: 'not-a-date' }])).toBeNull()
  })
})
