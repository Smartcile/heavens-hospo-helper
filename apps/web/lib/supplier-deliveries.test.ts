import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseIcs } from '@/lib/ical'
import {
  addDaysToKey,
  dayKeysBetween,
  describeDelivery,
  icsEventsToDeliveryCandidates,
  isDateKey,
  parseDeliveryDateRange,
  parseExceptionInput,
  parseExceptionPatch,
  publicHolidaySuggestions,
  resolveSupplierDeliveries,
  validateExceptionPair,
  weekdayOfDayKey,
  type DeliveryExceptionLike,
  type DeliverySupplierLike,
} from '@/lib/supplier-deliveries'

const SUN = '2026-11-15'
const MON = '2026-11-16'
const TUE = '2026-11-17'
const WED = '2026-11-18'
const THU = '2026-11-19'
const FRI = '2026-11-20'
const SAT = '2026-11-21'

function supplier(over: Partial<DeliverySupplierLike> = {}): DeliverySupplierLike {
  return {
    id: 's1',
    name: 'BIDFOOD',
    isActive: true,
    deliveryDays: [1, 4],
    deliveryWindowFrom: '06:00',
    deliveryWindowTo: '12:00',
    ...over,
  }
}

function exception(over: Partial<DeliveryExceptionLike> = {}): DeliveryExceptionLike {
  return {
    id: 'e1',
    supplierId: 's1',
    date: MON,
    kind: 'NO_DELIVERY',
    ...over,
  }
}

describe('supplier-deliveries - date helpers', () => {
  it('validates real calendar day keys only', () => {
    expect(isDateKey('2026-11-16')).toBe(true)
    expect(isDateKey('2026-02-30')).toBe(false)
    expect(isDateKey('2026-13-01')).toBe(false)
    expect(isDateKey('16-11-2026')).toBe(false)
    expect(isDateKey(20261116)).toBe(false)
  })

  it('uses UTC weekdays (0 = Sunday)', () => {
    expect(weekdayOfDayKey(SUN)).toBe(0)
    expect(weekdayOfDayKey(MON)).toBe(1)
    expect(weekdayOfDayKey(SAT)).toBe(6)
  })

  it('adds days and lists inclusive ranges', () => {
    expect(addDaysToKey(MON, 5)).toBe(SAT)
    expect(dayKeysBetween(MON, WED)).toEqual([MON, TUE, WED])
    expect(dayKeysBetween(SUN, SAT)).toHaveLength(7)
    expect(dayKeysBetween(WED, MON)).toEqual([])
  })

  it('parses ranges with defaults, ordering and a 370-day cap', () => {
    expect(parseDeliveryDateRange(null, '', MON, SAT)).toEqual({
      ok: true,
      value: { from: MON, to: SAT },
    })
    expect(parseDeliveryDateRange(WED, '', MON, SAT)).toEqual({
      ok: true,
      value: { from: WED, to: SAT },
    })
    expect(parseDeliveryDateRange('2026-02-30', SAT, MON, SAT)).toEqual({
      ok: false,
      error: 'FROM AND TO MUST BE VALID DAYS (YYYY-MM-DD)',
    })
    expect(parseDeliveryDateRange(SAT, MON, MON, SAT)).toEqual({
      ok: false,
      error: 'FROM MUST BE ON OR BEFORE TO',
    })
    expect(parseDeliveryDateRange('2026-01-01', '2027-01-06', MON, SAT).ok).toBe(false)
    expect(parseDeliveryDateRange('2026-01-01', '2027-01-05', MON, SAT).ok).toBe(true)
  })
})

describe('supplier-deliveries - exception validation', () => {
  it('accepts NO_DELIVERY without a window, with an optional different replacement day', () => {
    const plain = validateExceptionPair({ date: MON, kind: 'NO_DELIVERY' })
    expect(plain).toEqual({
      ok: true,
      value: { date: MON, kind: 'NO_DELIVERY', timeFrom: null, timeTo: null, replacementDate: null },
    })
    const moved = validateExceptionPair({
      date: MON,
      kind: 'NO_DELIVERY',
      replacementDate: WED,
    })
    expect(moved.ok).toBe(true)
    if (moved.ok) expect(moved.value.replacementDate).toBe(WED)
    expect(validateExceptionPair({ date: MON, kind: 'NO_DELIVERY', replacementDate: MON }).ok).toBe(false)
    expect(
      validateExceptionPair({ date: MON, kind: 'NO_DELIVERY', timeFrom: '08:00', timeTo: '10:00' }).ok,
    ).toBe(false)
  })

  it('requires a valid window for CHANGED_TIME and allows an optional window for SPECIAL_DELIVERY', () => {
    expect(validateExceptionPair({ date: MON, kind: 'CHANGED_TIME' }).ok).toBe(false)
    expect(validateExceptionPair({ date: MON, kind: 'CHANGED_TIME', timeFrom: '08:00' }).ok).toBe(false)
    expect(
      validateExceptionPair({ date: MON, kind: 'CHANGED_TIME', timeFrom: '10:00', timeTo: '10:00' }).ok,
    ).toBe(false)
    expect(
      validateExceptionPair({ date: MON, kind: 'CHANGED_TIME', timeFrom: '12:00', timeTo: '10:00' }).ok,
    ).toBe(false)
    expect(
      validateExceptionPair({ date: MON, kind: 'CHANGED_TIME', timeFrom: '9:00', timeTo: '10:00' }).ok,
    ).toBe(false)
    const changed = validateExceptionPair({
      date: MON,
      kind: 'CHANGED_TIME',
      timeFrom: '07:30',
      timeTo: '09:00',
    })
    expect(changed.ok).toBe(true)
    if (changed.ok) {
      expect(changed.value.timeFrom).toBe('07:30')
      expect(changed.value.timeTo).toBe('09:00')
    }
    const special = validateExceptionPair({ date: TUE, kind: 'SPECIAL_DELIVERY' })
    expect(special.ok).toBe(true)
    const specialWindow = validateExceptionPair({
      date: TUE,
      kind: 'SPECIAL_DELIVERY',
      timeFrom: '05:00',
      timeTo: '06:00',
    })
    expect(specialWindow.ok).toBe(true)
  })

  it('rejects replacement dates on other kinds and bad dates', () => {
    expect(
      validateExceptionPair({
        date: MON,
        kind: 'SPECIAL_DELIVERY',
        replacementDate: WED,
      }).ok,
    ).toBe(false)
    expect(
      validateExceptionPair({
        date: MON,
        kind: 'NO_DELIVERY',
        replacementDate: '2026-02-31',
      }).ok,
    ).toBe(false)
    expect(validateExceptionPair({ date: 'bad', kind: 'NO_DELIVERY' }).ok).toBe(false)
  })

  it('parses a single or bulk POST body with dates, source and note rules', () => {
    const parsed = parseExceptionInput({
      dates: [MON, MON, THU],
      kind: 'SPECIAL_DELIVERY',
      timeFrom: '08:00',
      timeTo: '09:30',
      note: '  EXTRA ORDER  ',
      source: 'ICS',
    })
    expect(parsed).toEqual({
      ok: true,
      value: {
        dates: [MON, THU],
        kind: 'SPECIAL_DELIVERY',
        timeFrom: '08:00',
        timeTo: '09:30',
        replacementDate: null,
        note: 'EXTRA ORDER',
        source: 'ICS',
      },
    })

    expect(parseExceptionInput({ dates: [], kind: 'NO_DELIVERY' }).ok).toBe(false)
    expect(parseExceptionInput({ dates: [MON], kind: 'NOPE' }).ok).toBe(false)
    expect(parseExceptionInput({ dates: [MON], kind: 'NO_DELIVERY', source: 'EMAIL' }).ok).toBe(false)
    expect(parseExceptionInput({ dates: ['2026-99-99'], kind: 'NO_DELIVERY' }).ok).toBe(false)
    expect(
      parseExceptionInput({ dates: Array.from({ length: 61 }, (_, i) => addDaysToKey(MON, i)), kind: 'NO_DELIVERY' })
        .ok,
    ).toBe(false)
    expect(
      parseExceptionInput({ dates: [MON, THU], kind: 'NO_DELIVERY', replacementDate: FRI }).ok,
    ).toBe(false)
    expect(
      parseExceptionInput({ dates: [MON], kind: 'NO_DELIVERY', note: 'x'.repeat(501) }).ok,
    ).toBe(false)
    const defaultSource = parseExceptionInput({ dates: [MON], kind: 'NO_DELIVERY' })
    expect(defaultSource.ok && defaultSource.value.source).toBe('MANUAL')
  })

  it('merges PUT patches over the existing row and validates the result', () => {
    const existing = {
      date: MON,
      kind: 'CHANGED_TIME' as const,
      timeFrom: '07:00',
      timeTo: '08:00',
      replacementDate: null,
      note: 'OLD',
    }
    expect(parseExceptionPatch(existing, { note: '  NEW NOTE ' })).toEqual({
      ok: true,
      value: {
        kind: 'CHANGED_TIME',
        timeFrom: '07:00',
        timeTo: '08:00',
        replacementDate: null,
        note: 'NEW NOTE',
      },
    })
    expect(parseExceptionPatch(existing, { kind: 'NO_DELIVERY' }).ok).toBe(false)
    const cleared = parseExceptionPatch(existing, {
      kind: 'NO_DELIVERY',
      timeFrom: null,
      timeTo: null,
      replacementDate: WED,
      note: '',
    })
    expect(cleared).toEqual({
      ok: true,
      value: { kind: 'NO_DELIVERY', timeFrom: null, timeTo: null, replacementDate: WED, note: null },
    })
    // Date/supplier are immutable — they are ignored when present.
    expect(parseExceptionPatch(existing, { date: THU, supplierId: 'other' }).ok).toBe(true)
  })
})

describe('supplier-deliveries - overlay resolution', () => {
  it('emits regular deliveries on the supplier delivery weekday (0 = Sunday)', () => {
    const sun = supplier({ id: 's2', name: 'SUN SUPPLIER', deliveryDays: [0] })
    const map = resolveSupplierDeliveries([supplier(), sun], [], SUN, SAT)
    expect(Object.keys(map).sort()).toEqual([SUN, MON, THU])
    expect(map[SUN]).toEqual([
      expect.objectContaining({ supplierId: 's2', status: 'REGULAR', timeFrom: '06:00', timeTo: '12:00' }),
    ])
    expect(map[MON]).toEqual([
      expect.objectContaining({ supplierId: 's1', status: 'REGULAR', exceptionId: null }),
    ])
    expect(map[THU]).toEqual([expect.objectContaining({ supplierId: 's1', status: 'REGULAR' })])
    // The supplier's fallback window comes from the exception-free window only.
    expect(map[MON][0].timeTo).toBe('12:00')
  })

  it('NO_DELIVERY suppresses the regular delivery and emits a struck entry', () => {
    const map = resolveSupplierDeliveries([supplier()], [exception()], SUN, SAT)
    expect(map[MON]).toHaveLength(1)
    expect(map[MON][0]).toMatchObject({
      supplierId: 's1',
      status: 'NO_DELIVERY',
      kind: 'NO_DELIVERY',
      exceptionId: 'e1',
      timeFrom: null,
      timeTo: null,
      replacementDate: null,
    })
    // Thursday stays regular.
    expect(map[THU][0].status).toBe('REGULAR')
  })

  it('moves the delivery to the replacement date and then reverts to the regular pattern', () => {
    const moved = exception({ id: 'e-move', date: MON, kind: 'NO_DELIVERY', replacementDate: WED })
    const map = resolveSupplierDeliveries([supplier()], [moved], SUN, SAT)
    expect(map[MON][0].status).toBe('NO_DELIVERY')
    expect(map[MON][0].replacementDate).toBe(WED)
    expect(map[WED]).toEqual([
      expect.objectContaining({
        status: 'MOVED_IN',
        exceptionId: 'e-move',
        movedFrom: MON,
        timeFrom: '06:00',
        timeTo: '12:00',
      }),
    ])

    // Soft-deleting the exception restores the regular weekly pattern.
    const reverted = resolveSupplierDeliveries(
      [supplier()],
      [{ ...moved, deletedAt: new Date() }],
      SUN,
      SAT,
    )
    expect(reverted[MON][0].status).toBe('REGULAR')
    expect(reverted[WED]).toBeUndefined()
  })

  it('moved-in entries are additive on a destination that already has a regular delivery', () => {
    const moved = exception({ id: 'e-move', date: MON, kind: 'NO_DELIVERY', replacementDate: THU })
    const map = resolveSupplierDeliveries([supplier()], [moved], SUN, SAT)
    expect(map[THU].map((d) => d.status)).toEqual(['REGULAR', 'MOVED_IN'])
    expect(map[THU][1]).toMatchObject({ movedFrom: MON, exceptionId: 'e-move' })
  })

  it('SPECIAL_DELIVERY and CHANGED_TIME emit a single delivery with window fallback', () => {
    const exs = [
      exception({ id: 'e-special', date: TUE, kind: 'SPECIAL_DELIVERY', timeFrom: '05:00', timeTo: '06:00' }),
      exception({ id: 'e-changed', date: THU, kind: 'CHANGED_TIME', timeFrom: '14:00', timeTo: '15:00' }),
      exception({ id: 'e-special-fallback', date: FRI, kind: 'SPECIAL_DELIVERY' }),
    ]
    const map = resolveSupplierDeliveries([supplier()], exs, SUN, SAT)
    expect(map[TUE]).toEqual([
      expect.objectContaining({ status: 'SPECIAL', kind: 'SPECIAL_DELIVERY', timeFrom: '05:00', timeTo: '06:00' }),
    ])
    // Exception window wins over the supplier window on a regular day.
    expect(map[THU]).toEqual([
      expect.objectContaining({ status: 'CHANGED', kind: 'CHANGED_TIME', timeFrom: '14:00', timeTo: '15:00' }),
    ])
    // No exception window -> supplier delivery window.
    expect(map[FRI]).toEqual([
      expect.objectContaining({ status: 'SPECIAL', timeFrom: '06:00', timeTo: '12:00' }),
    ])

    // Supplier with no window and an exception without a window -> no times.
    const noWindow = supplier({ deliveryDays: [2], deliveryWindowFrom: null, deliveryWindowTo: null })
    const plain = resolveSupplierDeliveries(
      [noWindow],
      [exception({ date: TUE, kind: 'SPECIAL_DELIVERY' })],
      SUN,
      SAT,
    )
    expect(plain[TUE][0]).toMatchObject({ status: 'SPECIAL', timeFrom: null, timeTo: null })
    // An invalid supplier window falls back to none.
    const badWindow = supplier({
      deliveryDays: [3],
      deliveryWindowFrom: '12:00',
      deliveryWindowTo: '06:00',
    })
    const mapBad = resolveSupplierDeliveries([badWindow], [], SUN, SAT)
    expect(mapBad[WED][0]).toMatchObject({ status: 'REGULAR', timeFrom: null, timeTo: null })
  })

  it('ignores soft-deleted exceptions and skips the weekly pattern for inactive suppliers', () => {
    const inactive = supplier({ id: 's2', name: 'OLD SUPPLIER', isActive: false, deliveryDays: [1] })
    const map = resolveSupplierDeliveries(
      [inactive],
      [
        exception({ id: 'e-deleted', supplierId: 's2', date: MON, deletedAt: new Date() }),
        exception({ id: 'e-live', supplierId: 's2', date: THU, kind: 'SPECIAL_DELIVERY', note: 'ONE OFF' }),
      ],
      SUN,
      SAT,
    )
    expect(map[MON]).toBeUndefined()
    expect(map[THU]).toEqual([
      expect.objectContaining({
        supplierId: 's2',
        supplierActive: false,
        status: 'SPECIAL',
        note: 'ONE OFF',
      }),
    ])
  })

  it('suppresses a moved-in delivery when the destination date has its own NO_DELIVERY exception', () => {
    const moved = exception({ id: 'e-move', date: MON, kind: 'NO_DELIVERY', replacementDate: THU })
    const closed = exception({ id: 'e-closed', date: THU, kind: 'NO_DELIVERY' })
    const map = resolveSupplierDeliveries([supplier()], [moved, closed], SUN, SAT)
    expect(map[THU]).toHaveLength(1)
    expect(map[THU][0]).toMatchObject({
      status: 'NO_DELIVERY',
      exceptionId: 'e-closed',
      movedFrom: null,
    })
  })

  it('treats a public holiday only when it is stored as a NO_DELIVERY exception', () => {
    // No exception row: the regular Monday delivery still resolves.
    const regular = resolveSupplierDeliveries([supplier()], [], SUN, SAT)
    expect(regular[MON][0].status).toBe('REGULAR')
    // A stored PUBLIC_HOLIDAY NO_DELIVERY row suppresses that day's delivery.
    const holiday = exception({ id: 'e-holiday', kind: 'NO_DELIVERY', source: 'PUBLIC_HOLIDAY' })
    const suppressed = resolveSupplierDeliveries([supplier()], [holiday], SUN, SAT)
    expect(suppressed[MON]).toHaveLength(1)
    expect(suppressed[MON][0]).toMatchObject({
      status: 'NO_DELIVERY',
      source: 'PUBLIC_HOLIDAY',
      exceptionId: 'e-holiday',
    })
  })

  it('formats chip labels with status and window', () => {
    expect(
      describeDelivery({ supplierName: 'BIDFOOD', status: 'REGULAR', timeFrom: '06:00', timeTo: '12:00' }),
    ).toBe('BIDFOOD \u00b7 REGULAR \u00b7 06:00\u201312:00')
    expect(
      describeDelivery({ supplierName: 'BIDFOOD', status: 'NO_DELIVERY', timeFrom: null, timeTo: null }),
    ).toBe('BIDFOOD \u00b7 NO DELIVERY')
    expect(
      describeDelivery({ supplierName: 'BIDFOOD', status: 'MOVED_IN', timeFrom: null, timeTo: null }),
    ).toBe('BIDFOOD \u00b7 MOVED')
  })
})

describe('supplier-deliveries - public holiday suggestions', () => {
  const holidays = [
    { date: MON, name: 'MONDAY HOLIDAY', isRegional: false },
    { date: TUE, name: 'TUESDAY HOLIDAY', isRegional: true },
    { date: THU, name: 'THURSDAY HOLIDAY', isRegional: false },
  ]

  it('keeps only holidays on the supplier delivery weekdays and skips existing exceptions', () => {
    // deliveryDays [1, 4] = Mon + Thu. Tue excluded (not a delivery day).
    expect(publicHolidaySuggestions(holidays, { deliveryDays: [1, 4] }, [])).toEqual([
      { date: MON, name: 'MONDAY HOLIDAY', isRegional: false },
      { date: THU, name: 'THURSDAY HOLIDAY', isRegional: false },
    ])
    // Existing exception date excluded (string or row shape).
    expect(publicHolidaySuggestions(holidays, { deliveryDays: [1, 4] }, [MON])).toEqual([
      { date: THU, name: 'THURSDAY HOLIDAY', isRegional: false },
    ])
    expect(
      publicHolidaySuggestions(holidays, { deliveryDays: [1, 4] }, [{ date: THU }]).map((s) => s.date),
    ).toEqual([MON])
    // No delivery days -> nothing to suggest; invalid dates are ignored.
    expect(publicHolidaySuggestions(holidays, { deliveryDays: [] }, [])).toEqual([])
    expect(
      publicHolidaySuggestions([{ date: '2026-02-31', name: 'BAD' }], { deliveryDays: [0, 1, 2, 3, 4, 5, 6] }, []),
    ).toEqual([])
  })
})

describe('supplier-deliveries - .ics mapping', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const existing: string[] = []

  it('maps all-day events to NO_DELIVERY and timed events to CHANGED_TIME / SPECIAL_DELIVERY', () => {
    const events = [
      {
        title: 'NO DELIVERY - STOCKTAKE',
        startsAt: new Date('2026-11-16T00:00:00.000Z'),
        endsAt: new Date('2026-11-17T00:00:00.000Z'),
        allDay: true,
      },
      {
        // Monday is a delivery day -> changed time window (UTC wall-clock parts).
        title: 'LATE DELIVERY',
        startsAt: new Date('2026-11-23T09:30:00.000Z'),
        endsAt: new Date('2026-11-23T11:15:00.000Z'),
        allDay: false,
      },
      {
        // Tuesday is not a delivery day -> extra special delivery.
        title: 'EXTRA DROP',
        startsAt: new Date('2026-11-17T06:00:00.000Z'),
        endsAt: new Date('2026-11-17T07:00:00.000Z'),
        allDay: false,
      },
      {
        title: 'NO END TIME',
        startsAt: new Date('2026-11-18T08:00:00.000Z'),
        endsAt: null,
        allDay: false,
      },
      {
        title: 'OUT OF HORIZON',
        startsAt: new Date('2027-03-01T09:00:00.000Z'),
        endsAt: null,
        allDay: false,
      },
      {
        title: 'DUPLICATE DATE',
        startsAt: new Date('2026-11-16T10:00:00.000Z'),
        endsAt: new Date('2026-11-16T11:00:00.000Z'),
        allDay: false,
      },
    ]
    const candidates = icsEventsToDeliveryCandidates(
      events,
      { deliveryDays: [1, 4] },
      existing,
      '2026-11-15',
      '2026-12-15',
    )
    expect(candidates.map((c) => c.date)).toEqual([
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
      '2026-11-23',
    ])
    expect(candidates[0]).toEqual({
      date: '2026-11-16',
      kind: 'NO_DELIVERY',
      timeFrom: null,
      timeTo: null,
      note: 'NO DELIVERY - STOCKTAKE',
      title: 'NO DELIVERY - STOCKTAKE',
      allDay: true,
      existing: false,
    })
    expect(candidates[1]).toMatchObject({
      date: '2026-11-17',
      kind: 'SPECIAL_DELIVERY',
      timeFrom: '06:00',
      timeTo: '07:00',
    })
    expect(candidates[2]).toMatchObject({
      date: '2026-11-18',
      kind: 'SPECIAL_DELIVERY',
      timeFrom: null,
      timeTo: null,
    })
    expect(candidates[3]).toMatchObject({
      date: '2026-11-23',
      kind: 'CHANGED_TIME',
      timeFrom: '09:30',
      timeTo: '11:15',
    })
  })

  it('flags dates that already have an exception and ignores invalid inputs', () => {
    const candidates = icsEventsToDeliveryCandidates(
      [
        { title: 'DROP', startsAt: new Date('2026-11-16T00:00:00.000Z'), allDay: true },
        { title: 'BAD', startsAt: new Date('invalid'), allDay: false },
      ],
      { deliveryDays: [1] },
      [{ date: '2026-11-16' }],
      '2026-11-15',
      '2026-11-30',
    )
    expect(candidates).toHaveLength(1)
    expect(candidates[0].existing).toBe(true)
    expect(icsEventsToDeliveryCandidates([], { deliveryDays: [1] }, [], '2026-11-20', '2026-11-15')).toEqual([])
  })

  it('caps the preview at 200 candidates', () => {
    const events = Array.from({ length: 240 }, (_, i) => ({
      title: `DROP ${i}`,
      startsAt: new Date(Date.UTC(2027, 0, 1 + i)),
      allDay: true,
    }))
    const candidates = icsEventsToDeliveryCandidates(
      events,
      { deliveryDays: [0, 1, 2, 3, 4, 5, 6] },
      [],
      '2027-01-01',
      '2027-12-31',
    )
    expect(candidates).toHaveLength(200)
  })

  it('maps RRULE-expanded .ics events through parseIcs', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-01T12:00:00.000Z'))
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:weekly-drop',
      'DTSTART:20261102T080000Z',
      'DTEND:20261102T090000Z',
      'RRULE:FREQ=WEEKLY;COUNT=3',
      'SUMMARY:WEEKLY DELIVERY',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n')
    const events = parseIcs(ics)
    expect(events).toHaveLength(3)
    const candidates = icsEventsToDeliveryCandidates(
      events,
      { deliveryDays: [1] },
      [],
      '2026-11-01',
      '2026-11-30',
    )
    expect(candidates.map((c) => c.date)).toEqual(['2026-11-02', '2026-11-09', '2026-11-16'])
    expect(candidates.every((c) => c.kind === 'CHANGED_TIME')).toBe(true)
    expect(candidates[0]).toMatchObject({ timeFrom: '08:00', timeTo: '09:00', title: 'WEEKLY DELIVERY' })
  })
})
