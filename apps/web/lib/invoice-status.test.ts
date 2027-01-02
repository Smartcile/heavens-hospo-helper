import { describe, expect, it } from 'vitest'
import {
  allowedStatusTransitions,
  deriveInvoiceStatus,
  deriveLineMatchStatus,
  isInvoiceLocked,
  isManualInvoiceStatus,
  parseInvoiceDate,
  validateInvoiceLines,
} from './invoice-status'

describe('deriveLineMatchStatus', () => {
  it('is UNMATCHED without an inventory item', () => {
    expect(deriveLineMatchStatus({ inventoryItemId: null, qty: 2, unitPrice: 3 })).toBe('UNMATCHED')
  })

  it('is MATCHED with an item and no PO line', () => {
    expect(deriveLineMatchStatus({ inventoryItemId: 'i1', qty: 2, unitPrice: 3 })).toBe('MATCHED')
  })

  it('is MATCHED when the linked PO line agrees on qty and price', () => {
    expect(
      deriveLineMatchStatus(
        { inventoryItemId: 'i1', qty: 10, unitPrice: 5 },
        { qty: 10, unitPrice: 5 },
      ),
    ).toBe('MATCHED')
  })

  it('flags VARIANCE when qty or price differ from the linked PO line', () => {
    expect(
      deriveLineMatchStatus(
        { inventoryItemId: 'i1', qty: 9, unitPrice: 5 },
        { qty: 10, unitPrice: 5 },
      ),
    ).toBe('VARIANCE')
    expect(
      deriveLineMatchStatus(
        { inventoryItemId: 'i1', qty: 10, unitPrice: 5.5 },
        { qty: 10, unitPrice: 5 },
      ),
    ).toBe('VARIANCE')
  })

  it('keeps the commit-path rule that a differing PO line wins even without an item', () => {
    expect(
      deriveLineMatchStatus({ inventoryItemId: null, qty: 1, unitPrice: 5 }, { qty: 2, unitPrice: 5 }),
    ).toBe('VARIANCE')
    expect(
      deriveLineMatchStatus({ inventoryItemId: null, qty: 2, unitPrice: 5 }, { qty: 2, unitPrice: 5 }),
    ).toBe('UNMATCHED')
  })
})

describe('deriveInvoiceStatus', () => {
  it('returns DRAFT for no lines', () => {
    expect(deriveInvoiceStatus([])).toBe('DRAFT')
  })

  it('lets VARIANCE win over everything', () => {
    expect(
      deriveInvoiceStatus([{ matchStatus: 'MATCHED' }, { matchStatus: 'VARIANCE' }]),
    ).toBe('VARIANCE')
    expect(
      deriveInvoiceStatus([{ matchStatus: 'UNMATCHED' }, { matchStatus: 'VARIANCE' }]),
    ).toBe('VARIANCE')
  })

  it('returns MATCHED when every line is matched', () => {
    expect(
      deriveInvoiceStatus([{ matchStatus: 'MATCHED' }, { matchStatus: 'MATCHED' }]),
    ).toBe('MATCHED')
  })

  it('returns PENDING_MATCH for unmatched or mixed lines', () => {
    expect(deriveInvoiceStatus([{ matchStatus: 'UNMATCHED' }])).toBe('PENDING_MATCH')
    expect(
      deriveInvoiceStatus([{ matchStatus: 'MATCHED' }, { matchStatus: 'UNMATCHED' }]),
    ).toBe('PENDING_MATCH')
  })
})

describe('status rules', () => {
  it('locks PAID and CANCELLED only', () => {
    expect(isInvoiceLocked('PAID')).toBe(true)
    expect(isInvoiceLocked('CANCELLED')).toBe(true)
    expect(isInvoiceLocked('DRAFT')).toBe(false)
    expect(isInvoiceLocked('MATCHED')).toBe(false)
    expect(isInvoiceLocked('VARIANCE')).toBe(false)
    expect(isInvoiceLocked('APPROVED')).toBe(false)
  })

  it('allows manual transitions to APPROVED / PAID / CANCELLED only', () => {
    for (const status of ['DRAFT', 'PENDING_MATCH', 'MATCHED', 'VARIANCE']) {
      expect(allowedStatusTransitions(status)).toEqual(['APPROVED', 'CANCELLED'])
    }
    expect(allowedStatusTransitions('APPROVED')).toEqual(['PAID', 'CANCELLED'])
    expect(allowedStatusTransitions('PAID')).toEqual([])
    expect(allowedStatusTransitions('CANCELLED')).toEqual([])
    expect(isManualInvoiceStatus('APPROVED')).toBe(true)
    expect(isManualInvoiceStatus('PAID')).toBe(true)
    expect(isManualInvoiceStatus('CANCELLED')).toBe(true)
    expect(isManualInvoiceStatus('MATCHED')).toBe(false)
  })
})

describe('parseInvoiceDate', () => {
  it('accepts null, empty and valid dates', () => {
    expect(parseInvoiceDate(null)).toEqual({ ok: true, value: null })
    expect(parseInvoiceDate(undefined)).toEqual({ ok: true, value: null })
    expect(parseInvoiceDate('')).toEqual({ ok: true, value: null })
    const parsed = parseInvoiceDate('2026-11-01')
    expect(parsed.ok).toBe(true)
    if (parsed.ok && parsed.value) {
      expect(parsed.value.toISOString().slice(0, 10)).toBe('2026-11-01')
    }
  })

  it('rejects garbage, impossible calendar dates and non-strings', () => {
    expect(parseInvoiceDate('not-a-date').ok).toBe(false)
    expect(parseInvoiceDate('2026-02-31').ok).toBe(false)
    expect(parseInvoiceDate('2026-13-01').ok).toBe(false)
    expect(parseInvoiceDate(12345).ok).toBe(false)
  })
})

describe('validateInvoiceLines', () => {
  const base = {
    description: 'APPLES',
    qty: 2,
    unitPrice: 3,
  }

  it('rejects a non-array and an empty array', () => {
    expect(validateInvoiceLines(null, [])).toEqual({ ok: false, error: 'lines must be an array' })
    expect(validateInvoiceLines([], [])).toEqual({
      ok: false,
      error: 'An invoice needs at least one line',
    })
  })

  it('normalises fields, trims strings and ignores client matchStatus', () => {
    const result = validateInvoiceLines(
      [
        {
          id: 'l1',
          description: '  APPLES  ',
          supplierSku: ' SKU1 ',
          qty: '2',
          unitPrice: '3.50',
          inventoryItemId: 'i1',
          purchaseOrderLineId: 'pl1',
          deliveryItemId: 'di1',
          uomId: 'u1',
          matchStatus: 'MATCHED',
        },
        { description: 'NEW LINE', qty: 1, unitPrice: 0 },
      ],
      ['l1'],
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.lines).toEqual([
      {
        id: 'l1',
        inventoryItemId: 'i1',
        supplierSku: 'SKU1',
        description: 'APPLES',
        qty: 2,
        uomId: 'u1',
        unitPrice: 3.5,
        purchaseOrderLineId: 'pl1',
        deliveryItemId: 'di1',
      },
      {
        id: undefined,
        inventoryItemId: null,
        supplierSku: null,
        description: 'NEW LINE',
        qty: 1,
        uomId: null,
        unitPrice: 0,
        purchaseOrderLineId: null,
        deliveryItemId: null,
      },
    ])
  })

  it('rejects unknown and duplicate line ids', () => {
    expect(validateInvoiceLines([{ ...base, id: 'nope' }], ['l1'])).toEqual({
      ok: false,
      error: 'A line does not belong to this invoice',
    })
    expect(
      validateInvoiceLines(
        [
          { ...base, id: 'l1' },
          { ...base, id: 'l1' },
        ],
        ['l1'],
      ),
    ).toEqual({ ok: false, error: 'A line is listed more than once' })
  })

  it('rejects missing description, over-long description, bad qty and negative price', () => {
    expect(validateInvoiceLines([{ ...base, description: '  ' }], [])).toEqual({
      ok: false,
      error: 'Every line needs a description',
    })
    expect(validateInvoiceLines([{ ...base, description: 'x'.repeat(201) }], [])).toEqual({
      ok: false,
      error: 'A line description cannot be longer than 200 characters',
    })
    expect(validateInvoiceLines([{ ...base, qty: 0 }], [])).toEqual({
      ok: false,
      error: 'Every line needs a quantity greater than 0',
    })
    expect(validateInvoiceLines([{ ...base, qty: -1 }], [])).toEqual({
      ok: false,
      error: 'Every line needs a quantity greater than 0',
    })
    expect(validateInvoiceLines([{ ...base, qty: 'abc' }], [])).toEqual({
      ok: false,
      error: 'Every line needs a quantity greater than 0',
    })
    expect(validateInvoiceLines([{ ...base, unitPrice: -0.01 }], [])).toEqual({
      ok: false,
      error: 'Every line needs a unit price of 0 or more',
    })
    expect(validateInvoiceLines([{ ...base, unitPrice: '' }], [])).toEqual({
      ok: false,
      error: 'Every line needs a unit price of 0 or more',
    })
  })
})
