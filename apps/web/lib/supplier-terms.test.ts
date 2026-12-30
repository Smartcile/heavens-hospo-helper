import { describe, expect, it } from 'vitest'
import {
  describeFreightTerms,
  describeSupplierTerms,
  describeWeekdays,
  orderedWeekdaysMonFirst,
  parseOptionalMoney,
  parseOptionalQty,
  parseWeekdays,
  purchaseOrderTermWarnings,
  weekdayLabel,
} from './supplier-terms'

describe('supplier-terms weekdays', () => {
  it('stores 0=Sun..6=Sat but displays Mon-first', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(weekdayLabel)).toEqual([
      'SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT',
    ])
    expect(orderedWeekdaysMonFirst()).toEqual([1, 2, 3, 4, 5, 6, 0])
    expect(describeWeekdays([4, 1])).toBe('MON, THU')
    expect(describeWeekdays([0, 6])).toBe('SAT, SUN')
    expect(describeWeekdays([])).toBe('NOT SET')
    expect(describeWeekdays(null)).toBe('NOT SET')
  })

  it('validates weekday lists: dedupe, sort, reject bad input', () => {
    expect(parseWeekdays([3, 1, 3, 0])).toEqual({ ok: true, value: [0, 1, 3] })
    expect(parseWeekdays([1, 2, 3, 4, 5])).toEqual({ ok: true, value: [1, 2, 3, 4, 5] })
    expect(parseWeekdays([])).toEqual({ ok: true, value: [] })
    for (const bad of [[7], [-1], [1.5], ['MON'], ['1'], [null], null, 'MON', 3, { 0: 1 }]) {
      const result = parseWeekdays(bad)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toMatch(/WEEKDAYS|0-6/)
    }
  })
})

describe('supplier-terms number parsing', () => {
  it('treats blank money as null and rounds valid money to 2dp', () => {
    expect(parseOptionalMoney(null)).toEqual({ ok: true, value: null })
    expect(parseOptionalMoney(undefined)).toEqual({ ok: true, value: null })
    expect(parseOptionalMoney('')).toEqual({ ok: true, value: null })
    expect(parseOptionalMoney('   ')).toEqual({ ok: true, value: null })
    expect(parseOptionalMoney('0')).toEqual({ ok: true, value: 0 })
    expect(parseOptionalMoney(0)).toEqual({ ok: true, value: 0 })
    expect(parseOptionalMoney('12.345')).toEqual({ ok: true, value: 12.35 })
    expect(parseOptionalMoney(' 150 ')).toEqual({ ok: true, value: 150 })
    expect(parseOptionalMoney('.5')).toEqual({ ok: true, value: 0.5 })
  })

  it('rejects negative, non-numeric, junk and non-finite money', () => {
    for (const bad of [-1, '-1', '-0.01', 'abc', '12abc', '1e5', 'Infinity', Infinity, -Infinity, NaN, true]) {
      const result = parseOptionalMoney(bad)
      expect(result.ok).toBe(false)
    }
  })

  it('parses optional quantity without money rounding', () => {
    expect(parseOptionalQty(null)).toEqual({ ok: true, value: null })
    expect(parseOptionalQty('')).toEqual({ ok: true, value: null })
    expect(parseOptionalQty('2.5')).toEqual({ ok: true, value: 2.5 })
    expect(parseOptionalQty('0')).toEqual({ ok: true, value: 0 })
    expect(parseOptionalQty('2.125')).toEqual({ ok: true, value: 2.125 })
    expect(parseOptionalQty('-1').ok).toBe(false)
    expect(parseOptionalQty('abc').ok).toBe(false)
    expect(parseOptionalQty(Infinity).ok).toBe(false)
  })
})

describe('describeSupplierTerms', () => {
  it('lists every term at a glance in Mon-first order', () => {
    expect(
      describeSupplierTerms({
        deliveryDays: [4, 1, 2, 3, 5, 6, 0],
        orderingDays: [3],
        minimumDeliverySpend: 150,
        minimumOrderQty: 2,
        freightCharge: 20,
        freightFreeThreshold: 250,
      }),
    ).toEqual([
      'DELIVERS: MON, TUE, WED, THU, FRI, SAT, SUN',
      'ORDERS: WED',
      'MIN SPEND: $150.00',
      'MIN QTY: 2',
      'FREIGHT $20.00 · FREE OVER $250.00',
    ])
  })

  it('handles freight partial states and unset suppliers', () => {
    expect(describeFreightTerms({ freightCharge: 20, freightFreeThreshold: 250 })).toBe(
      'FREIGHT $20.00 · FREE OVER $250.00',
    )
    expect(describeFreightTerms({ freightCharge: 20 })).toBe('FREIGHT $20.00')
    expect(describeFreightTerms({ freightCharge: 0 })).toBe('FREIGHT $0.00')
    expect(describeFreightTerms({ freightFreeThreshold: 250 })).toBe('FREE OVER $250.00')
    expect(describeFreightTerms({})).toBeNull()
    expect(describeSupplierTerms({})).toEqual([])
  })
})

describe('purchaseOrderTermWarnings', () => {
  const supplier = {
    deliveryDays: [1],
    orderingDays: [2],
    minimumDeliverySpend: 150,
    minimumOrderQty: 5,
    freightCharge: 20,
    freightFreeThreshold: 250,
  }

  it('warns below minimum spend, minimum qty and freight-free threshold plus day info', () => {
    expect(purchaseOrderTermWarnings(supplier, { subtotal: 100, qty: 3 })).toEqual([
      'BELOW MIN DELIVERY SPEND — $50.00 MORE (MIN $150.00)',
      'BELOW MIN ORDER QTY — 2 MORE (MIN 5)',
      'FREIGHT $20.00 — $150.00 MORE FOR FREE FREIGHT (OVER $250.00)',
      'DELIVERS MON · ORDER BY TUE',
    ])
  })

  it('shows free freight once the subtotal reaches the threshold and drops cleared warnings', () => {
    expect(purchaseOrderTermWarnings(supplier, { subtotal: 250, qty: 5 })).toEqual([
      'FREE FREIGHT (OVER $250.00)',
      'DELIVERS MON · ORDER BY TUE',
    ])
  })

  it('handles freight-only, threshold-only and unset terms', () => {
    expect(purchaseOrderTermWarnings({ freightCharge: 15 }, { subtotal: 0, qty: 0 })).toEqual([
      'FREIGHT $15.00',
    ])
    expect(
      purchaseOrderTermWarnings({ freightFreeThreshold: 100 }, { subtotal: 60, qty: 0 }),
    ).toEqual(['$40.00 MORE FOR FREE FREIGHT (OVER $100.00)'])
    expect(
      purchaseOrderTermWarnings({ freightFreeThreshold: 100 }, { subtotal: 100, qty: 0 }),
    ).toEqual(['FREE FREIGHT (OVER $100.00)'])
    expect(purchaseOrderTermWarnings({}, { subtotal: 0, qty: 0 })).toEqual([])
  })

  it('treats explicit zeros as set values and never blocks at zero', () => {
    expect(
      purchaseOrderTermWarnings(
        { minimumDeliverySpend: 0, minimumOrderQty: 0, freightCharge: 0 },
        { subtotal: 0, qty: 0 },
      ),
    ).toEqual(['FREIGHT $0.00'])
    expect(
      purchaseOrderTermWarnings(
        { minimumDeliverySpend: 0, minimumOrderQty: 0 },
        { subtotal: 10, qty: 2 },
      ),
    ).toEqual([])
  })
})
