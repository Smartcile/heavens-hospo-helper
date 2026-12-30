import { describe, expect, it } from 'vitest'
import {
  describeDeliveryMethod,
  describeDeliveryWindow,
  describeFreightTerms,
  describeLeadTime,
  describeOrderCutoff,
  describeOrderingMethods,
  describeSupplierTerms,
  describeWeekdays,
  orderedWeekdaysMonFirst,
  parseDeliveryMethod,
  parseOptionalCutoffDay,
  parseOptionalHttpUrl,
  parseOptionalLeadTimeDays,
  parseOptionalMoney,
  parseOptionalQty,
  parseOptionalTimeHHmm,
  parseOrderingMethods,
  parseWeekdays,
  purchaseOrderTermWarnings,
  validateDeliveryWindow,
  validateOrderCutoff,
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

  it('describes lead time, delivery window/method, cut-off and ordering methods', () => {
    expect(describeLeadTime(0)).toBe('SAME DAY')
    expect(describeLeadTime(1)).toBe('1 DAY')
    expect(describeLeadTime(2)).toBe('2 DAYS')
    expect(describeLeadTime(null)).toBeNull()
    expect(describeLeadTime(-1)).toBeNull()
    expect(describeDeliveryWindow('06:00', '12:00')).toBe('06:00–12:00')
    expect(describeDeliveryWindow('06:00', null)).toBeNull()
    expect(describeDeliveryWindow('bad', '12:00')).toBeNull()
    expect(describeDeliveryMethod('SELF_DELIVERY')).toBe('SELF DELIVERY')
    expect(describeDeliveryMethod('COURIER')).toBe('COURIER')
    expect(describeDeliveryMethod('OTHER')).toBe('OTHER')
    expect(describeDeliveryMethod(null)).toBeNull()
    expect(describeOrderCutoff(2, '15:00')).toBe('TUE 15:00')
    expect(describeOrderCutoff(0, '09:30')).toBe('SUN 09:30')
    expect(describeOrderCutoff(2, null)).toBeNull()
    expect(describeOrderCutoff(7, '15:00')).toBeNull()
    expect(describeOrderingMethods(['PORTAL', 'EMAIL', 'EMAIL'])).toBe('EMAIL, PORTAL')
    expect(describeOrderingMethods([])).toBeNull()
    expect(describeOrderingMethods(null)).toBeNull()
  })

  it('lists every timing and ordering term at a glance', () => {
    expect(
      describeSupplierTerms({
        deliveryDays: [1, 4],
        leadTimeDays: 2,
        deliveryWindowFrom: '06:00',
        deliveryWindowTo: '12:00',
        deliveryMethod: 'COURIER',
        orderingDays: [2],
        orderCutoffDay: 2,
        orderCutoffTime: '15:00',
        orderingMethods: ['EMAIL', 'PORTAL'],
        orderingUrl: 'https://portal.example.com/order',
        orderingNotes: 'Use the order guide',
        minimumDeliverySpend: 150,
      }),
    ).toEqual([
      'DELIVERS: MON, THU',
      'DELIVERY WINDOW: 06:00–12:00',
      'DELIVERY METHOD: COURIER',
      'LEAD TIME: 2 DAYS',
      'ORDERS: TUE',
      'ORDER CUT-OFF: TUE 15:00',
      'ORDER VIA: EMAIL, PORTAL',
      'ORDERING LINK: https://portal.example.com/order',
      'ORDERING NOTES: Use the order guide',
      'MIN SPEND: $150.00',
    ])
  })
})

describe('supplier-terms timing & ordering validation', () => {
  it('parses optional lead time days: blank unset, 0 allowed, rejects fractions/negatives/junk', () => {
    expect(parseOptionalLeadTimeDays(null)).toEqual({ ok: true, value: null })
    expect(parseOptionalLeadTimeDays(undefined)).toEqual({ ok: true, value: null })
    expect(parseOptionalLeadTimeDays('')).toEqual({ ok: true, value: null })
    expect(parseOptionalLeadTimeDays('  ')).toEqual({ ok: true, value: null })
    expect(parseOptionalLeadTimeDays(0)).toEqual({ ok: true, value: 0 })
    expect(parseOptionalLeadTimeDays('0')).toEqual({ ok: true, value: 0 })
    expect(parseOptionalLeadTimeDays('2')).toEqual({ ok: true, value: 2 })
    expect(parseOptionalLeadTimeDays(5)).toEqual({ ok: true, value: 5 })
    for (const bad of [-1, '-1', 1.5, '1.5', 'abc', true, Infinity, NaN]) {
      expect(parseOptionalLeadTimeDays(bad).ok).toBe(false)
    }
  })

  it('parses optional cutoff weekday 0-6 and blank -> null', () => {
    expect(parseOptionalCutoffDay(null)).toEqual({ ok: true, value: null })
    expect(parseOptionalCutoffDay('')).toEqual({ ok: true, value: null })
    for (let day = 0; day <= 6; day += 1) {
      expect(parseOptionalCutoffDay(day)).toEqual({ ok: true, value: day })
      expect(parseOptionalCutoffDay(String(day))).toEqual({ ok: true, value: day })
    }
    for (const bad of [7, -1, 1.5, '7', '-1', '1.5', 'TUE', true]) {
      expect(parseOptionalCutoffDay(bad).ok).toBe(false)
    }
  })

  it('parses optional "HH:mm" times', () => {
    expect(parseOptionalTimeHHmm(null)).toEqual({ ok: true, value: null })
    expect(parseOptionalTimeHHmm('')).toEqual({ ok: true, value: null })
    expect(parseOptionalTimeHHmm('06:00')).toEqual({ ok: true, value: '06:00' })
    expect(parseOptionalTimeHHmm(' 23:59 ')).toEqual({ ok: true, value: '23:59' })
    expect(parseOptionalTimeHHmm('00:00')).toEqual({ ok: true, value: '00:00' })
    for (const bad of ['6:00', '24:00', '12:60', '12:00:00', 'noon', 600, true]) {
      expect(parseOptionalTimeHHmm(bad).ok).toBe(false)
    }
  })

  it('parses delivery method and ordering methods', () => {
    expect(parseDeliveryMethod(null)).toEqual({ ok: true, value: null })
    expect(parseDeliveryMethod('')).toEqual({ ok: true, value: null })
    expect(parseDeliveryMethod('SELF_DELIVERY')).toEqual({ ok: true, value: 'SELF_DELIVERY' })
    expect(parseDeliveryMethod('COURIER')).toEqual({ ok: true, value: 'COURIER' })
    expect(parseDeliveryMethod('OTHER')).toEqual({ ok: true, value: 'OTHER' })
    for (const bad of ['DRONE', 'courier', 1, true]) {
      expect(parseDeliveryMethod(bad).ok).toBe(false)
    }

    expect(parseOrderingMethods([])).toEqual({ ok: true, value: [] })
    expect(parseOrderingMethods(['PORTAL', 'EMAIL', 'EMAIL'])).toEqual({
      ok: true,
      value: ['EMAIL', 'PORTAL'],
    })
    expect(
      parseOrderingMethods(['PHONE', 'TEXT', 'OTHER_APP', 'HOSPO_APP', 'PORTAL', 'EMAIL']),
    ).toEqual({
      ok: true,
      value: ['HOSPO_APP', 'OTHER_APP', 'EMAIL', 'TEXT', 'PORTAL', 'PHONE'],
    })
    for (const bad of [null, 'EMAIL', ['DRONE'], [1], ['email']]) {
      expect(parseOrderingMethods(bad).ok).toBe(false)
    }
  })

  it('validates optional http(s) ordering links', () => {
    expect(parseOptionalHttpUrl(null)).toEqual({ ok: true, value: null })
    expect(parseOptionalHttpUrl('')).toEqual({ ok: true, value: null })
    expect(parseOptionalHttpUrl(' https://portal.example.com/order ')).toEqual({
      ok: true,
      value: 'https://portal.example.com/order',
    })
    expect(parseOptionalHttpUrl('http://intranet/order')).toEqual({
      ok: true,
      value: 'http://intranet/order',
    })
    for (const bad of ['portal.example.com', 'javascript:alert(1)', 'ftp://x', 'https://', 123]) {
      expect(parseOptionalHttpUrl(bad).ok).toBe(false)
    }
  })

  it('enforces both-or-neither and ordering on window and cut-off pairs', () => {
    expect(validateDeliveryWindow(null, null)).toEqual({
      ok: true,
      value: { from: null, to: null },
    })
    expect(validateDeliveryWindow('06:00', '12:00')).toEqual({
      ok: true,
      value: { from: '06:00', to: '12:00' },
    })
    expect(validateDeliveryWindow('06:00', null).ok).toBe(false)
    expect(validateDeliveryWindow(null, '12:00').ok).toBe(false)
    expect(validateDeliveryWindow('12:00', '06:00').ok).toBe(false)
    expect(validateDeliveryWindow('06:00', '06:00').ok).toBe(false)
    expect(validateDeliveryWindow('6:00', '12:00').ok).toBe(false)

    expect(validateOrderCutoff(null, null)).toEqual({
      ok: true,
      value: { day: null, time: null },
    })
    expect(validateOrderCutoff(2, '15:00')).toEqual({
      ok: true,
      value: { day: 2, time: '15:00' },
    })
    expect(validateOrderCutoff(2, null).ok).toBe(false)
    expect(validateOrderCutoff(null, '15:00').ok).toBe(false)
    expect(validateOrderCutoff(7, '15:00').ok).toBe(false)
    expect(validateOrderCutoff(2, '3pm').ok).toBe(false)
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

  it('adds one non-blocking timing/ordering line when set', () => {
    expect(
      purchaseOrderTermWarnings(
        {
          leadTimeDays: 2,
          deliveryWindowFrom: '06:00',
          deliveryWindowTo: '12:00',
          deliveryMethod: 'COURIER',
          orderCutoffDay: 2,
          orderCutoffTime: '15:00',
          orderingMethods: ['EMAIL', 'PORTAL'],
        },
        { subtotal: 0, qty: 0 },
      ),
    ).toEqual([
      'LEAD TIME 2 DAYS · DELIVERY 06:00–12:00 · COURIER · CUT-OFF TUE 15:00 · ORDER VIA EMAIL, PORTAL',
    ])
    expect(
      purchaseOrderTermWarnings({ leadTimeDays: 0, deliveryMethod: 'SELF_DELIVERY' }, { subtotal: 0, qty: 0 }),
    ).toEqual(['LEAD TIME SAME DAY · SELF DELIVERY'])
  })
})
