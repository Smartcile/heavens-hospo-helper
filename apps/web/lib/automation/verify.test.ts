import { describe, expect, it } from 'vitest'
import { verifyInvoiceState } from './verify'

function afterLine(overrides: Record<string, unknown> = {}) {
  return {
    inventoryItemId: 'i1',
    supplierSku: 'FLOUR25',
    description: 'FLOUR 25KG',
    qty: 2,
    uomId: null,
    unitPrice: 10,
    lineTotal: 20,
    matchStatus: 'MATCHED',
    purchaseOrderLineId: null,
    ...overrides,
  }
}

function readLine(overrides: Record<string, unknown> = {}) {
  return { ...afterLine(overrides), deletedAt: null }
}

const AFTER = {
  supplierId: 'sup1',
  number: 'INV-42',
  invoiceDate: '2026-11-30T00:00:00.000Z',
  dueDate: null,
  currency: 'NZD',
  fileUrl: null,
  purchaseOrderId: null,
  notes: null,
  subtotal: 20,
  gst: 3,
  total: 23,
  lines: [afterLine()],
}

function invoice(overrides: Record<string, unknown> = {}) {
  return {
    supplierId: 'sup1',
    number: 'INV-42',
    invoiceDate: new Date('2026-11-30T00:00:00.000Z'),
    dueDate: null,
    currency: 'NZD',
    fileUrl: null,
    purchaseOrderId: null,
    notes: null,
    subtotal: 20,
    gst: 3,
    total: 23,
    lines: [readLine()],
    ...overrides,
  }
}

const MULTI_AFTER = {
  ...AFTER,
  lines: [
    afterLine(),
    afterLine({
      inventoryItemId: 'i2',
      supplierSku: 'SUGAR1',
      description: 'SUGAR 1KG',
      qty: 1,
      unitPrice: 3,
      lineTotal: 3,
    }),
    afterLine({
      inventoryItemId: 'i3',
      supplierSku: 'SALT1',
      description: 'SALT 1KG',
      qty: 4,
      unitPrice: 1,
      lineTotal: 4,
    }),
  ],
}

describe('verifyInvoiceState', () => {
  it('passes when the re-read invoice matches the approved after-state', () => {
    expect(verifyInvoiceState(AFTER, invoice())).toEqual({ ok: true, mismatches: [] })
  })

  it('compares lines as an unordered multiset (database order is not stable)', () => {
    const written = invoice({
      lines: [
        readLine({
          inventoryItemId: 'i3',
          supplierSku: 'SALT1',
          description: 'SALT 1KG',
          qty: 4,
          unitPrice: 1,
          lineTotal: 4,
        }),
        readLine(),
        readLine({
          inventoryItemId: 'i2',
          supplierSku: 'SUGAR1',
          description: 'SUGAR 1KG',
          qty: 1,
          unitPrice: 3,
          lineTotal: 3,
        }),
      ],
    })
    expect(verifyInvoiceState(MULTI_AFTER, written)).toEqual({ ok: true, mismatches: [] })
  })

  it('treats duplicate lines as a multiset, not as a set', () => {
    const after = { ...AFTER, lines: [afterLine(), afterLine()] }
    expect(verifyInvoiceState(after, invoice({ lines: [readLine(), readLine()] }))).toEqual({
      ok: true,
      mismatches: [],
    })
    expect(verifyInvoiceState(after, invoice({ lines: [readLine()] }))).toEqual({
      ok: false,
      mismatches: ['LINES.count'],
    })
  })

  it('reports a money mismatch', () => {
    const result = verifyInvoiceState(AFTER, invoice({ total: 99 }))
    expect(result.ok).toBe(false)
    expect(result.mismatches).toContain('TOTAL')
  })

  it('treats a sub-cent rounding difference as a match', () => {
    const result = verifyInvoiceState(AFTER, invoice({ total: 23.004 }))
    expect(result).toEqual({ ok: true, mismatches: [] })
  })

  it('reports a date mismatch', () => {
    const result = verifyInvoiceState(AFTER, invoice({ invoiceDate: new Date('2026-12-01T00:00:00.000Z') }))
    expect(result.mismatches).toContain('INVOICE_DATE')
  })

  it('reports a line count mismatch', () => {
    const result = verifyInvoiceState(AFTER, invoice({ lines: [] }))
    expect(result.mismatches).toEqual(['LINES.count'])
  })

  it('reports a line quantity mismatch', () => {
    const written = invoice()
    const result = verifyInvoiceState(AFTER, {
      ...written,
      lines: [{ ...written.lines[0], qty: 3 }],
    })
    expect(result.mismatches).toContain('LINES.qty')
  })

  it('reports a description mismatch', () => {
    const written = invoice()
    const result = verifyInvoiceState(AFTER, {
      ...written,
      lines: [{ ...written.lines[0], description: 'BREAD' }],
    })
    expect(result.mismatches).toEqual(['LINES.description'])
  })

  it('ignores a soft-deleted line so a purged row cannot mask a match', () => {
    const written = invoice()
    const result = verifyInvoiceState(AFTER, {
      ...written,
      lines: [{ ...written.lines[0], deletedAt: new Date() }],
    })
    expect(result.ok).toBe(false)
    expect(result.mismatches).toEqual(['LINES.count'])
  })

  it('compares pricesIncludeTax only when the approved state carries it', () => {
    const withFlag = { ...AFTER, pricesIncludeTax: true }
    expect(verifyInvoiceState(withFlag, invoice({ pricesIncludeTax: true }))).toEqual({
      ok: true,
      mismatches: [],
    })

    const mismatch = verifyInvoiceState(withFlag, invoice({ pricesIncludeTax: false }))
    expect(mismatch.ok).toBe(false)
    expect(mismatch.mismatches).toContain('PRICES_INCLUDE_TAX')

    // Older change sets never proposed the flag: the stored value is ignored.
    expect(verifyInvoiceState(AFTER, invoice({ pricesIncludeTax: true }))).toEqual({
      ok: true,
      mismatches: [],
    })
  })

  it('only checks fields present in the approved state', () => {
    const minimal = { supplierId: 'sup1', number: 'INV-42', lines: [] }
    const result = verifyInvoiceState(minimal, {
      supplierId: 'sup1',
      number: 'INV-42',
      total: 999,
      lines: [],
    })
    expect(result).toEqual({ ok: true, mismatches: [] })
  })

  it('does not flag the NZD default when the approved state proposed no currency', () => {
    const result = verifyInvoiceState(
      { supplierId: 'sup1', number: 'INV-42', currency: null, lines: [] },
      { supplierId: 'sup1', number: 'INV-42', currency: 'NZD', lines: [] },
    )
    expect(result).toEqual({ ok: true, mismatches: [] })
  })

  it('fails closed on a missing after-state or invoice', () => {
    expect(verifyInvoiceState(null, invoice())).toEqual({ ok: false, mismatches: ['AFTER_STATE'] })
    expect(verifyInvoiceState(AFTER, null)).toEqual({ ok: false, mismatches: ['INVOICE'] })
  })
})
