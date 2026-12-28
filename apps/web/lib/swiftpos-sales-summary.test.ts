import { describe, expect, it } from 'vitest'
import {
  averagePerReceipt,
  combineAllVenuesPendingSales,
  parseSalesSummaryResponse,
  salesAllVenuesMetrics,
  selectLocationSales,
  summariseAllVenuesSalesPace,
  toggleLocationFilter,
  type SwiftPosSalesSummaryAllVenuesView,
  type SwiftPosSalesSummaryView,
} from '@/lib/swiftpos-sales-summary'
import type { PendingSalesSummary } from '@/lib/swiftpos-pending-sales'
import { aggregateStatus, allVenuesTotalNote } from '@/lib/dashboard-all-venues'

const VIEW = {
  venueId: 'v1',
  venueName: 'TEST VENUE',
  sharedFrom: null,
  date: '2026-12-15',
  timezone: 'Pacific/Auckland',
  tradingDay: {
    date: '2026-12-15',
    start: '06:00',
    label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
  },
  fetchedAt: '2026-12-15T01:00:00.000Z',
  cached: false,
  refreshMinutes: 5,
  rows: [
    {
      key: '1',
      label: 'MAIN BAR',
      gross: 100,
      net: 86.96,
      gst: 13.04,
      receipts: 4,
      qty: 8,
      avg: 25,
    },
    {
      key: '2',
      label: 'UPSTAIRS',
      gross: 50,
      net: 43.48,
      gst: 6.52,
      receipts: 2,
      qty: 4,
      avg: 25,
    },
  ],
  totals: {
    gross: 1000,
    net: 869.57,
    gst: 130.43,
    receipts: 38,
    qty: 100,
    avg: 26.32,
  },
  locationOptions: [
    { id: '1', name: 'MAIN BAR' },
    { id: '2', name: 'UPSTAIRS' },
  ],
  truncated: false,
  partial: false,
  complete: true,
}

describe('parseSalesSummaryResponse', () => {
  it('classifies 401/403 as NO_ACCESS', () => {
    expect(parseSalesSummaryResponse(401, null)).toEqual({ status: 'NO_ACCESS' })
    expect(parseSalesSummaryResponse(403, { error: 'Forbidden' })).toEqual({ status: 'NO_ACCESS' })
  })

  it('parses a 200 OK payload into a normalised view', () => {
    const result = parseSalesSummaryResponse(200, { state: 'OK', ...VIEW })
    expect(result.status).toBe('OK')
    if (result.status === 'OK') {
      expect(result.view.venueId).toBe('v1')
      expect(result.view.tradingDay.label).toBe('TRADING DAY 2026-12-15 · 06:00–06:00')
      expect(result.view.rows).toHaveLength(2)
      expect(result.view.totals.gross).toBe(1000)
      expect(result.view.locationOptions).toEqual([
        { id: '1', name: 'MAIN BAR' },
        { id: '2', name: 'UPSTAIRS' },
      ])
      expect(result.view.refreshMinutes).toBe(5)
    }
  })

  it('normalises missing/invalid nested values instead of throwing', () => {
    const result = parseSalesSummaryResponse(200, {
      state: 'OK',
      date: '2026-12-15',
      fetchedAt: '2026-12-15T01:00:00.000Z',
      rows: [null, { key: '1', gross: '12.5' }, { label: 'no key' }],
      totals: null,
      locationOptions: [{ id: '1', name: 'MAIN' }, { id: '1', name: 'DUP' }, null],
    })
    expect(result.status).toBe('OK')
    if (result.status === 'OK') {
      expect(result.view.rows).toEqual([
        {
          key: '1',
          label: '',
          gross: 12.5,
          net: 0,
          gst: 0,
          receipts: 0,
          qty: 0,
          avg: null,
        },
      ])
      expect(result.view.totals.gross).toBe(0)
      expect(result.view.locationOptions).toEqual([{ id: '1', name: 'MAIN' }])
      expect(result.view.truncated).toBe(false)
      expect(result.view.complete).toBe(false)
    }
  })

  it('maps expected 200 state payloads', () => {
    expect(parseSalesSummaryResponse(200, { state: 'SELECT_VENUE', error: 'PICK A VENUE' })).toEqual({
      status: 'SELECT_VENUE',
      message: 'PICK A VENUE',
    })
    expect(parseSalesSummaryResponse(200, { state: 'SELECT_VENUE' })).toEqual({
      status: 'SELECT_VENUE',
      message: 'SELECT A VENUE IN THE LEFT PANEL',
    })
    expect(parseSalesSummaryResponse(200, { state: 'NOT_CONFIGURED' }).status).toBe(
      'NOT_CONFIGURED',
    )
    expect(
      parseSalesSummaryResponse(200, {
        state: 'AUTH_FAILED',
        error: 'NOT A SWIFTDOSNET ENDPOINT',
        authFailed: false,
      }),
    ).toEqual({
      status: 'AUTH_FAILED',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      authFailed: false,
    })
    expect(parseSalesSummaryResponse(200, { state: 'ERROR', error: 'CONTRACT DRIFT' })).toEqual({
      status: 'ERROR',
      message: 'CONTRACT DRIFT',
    })
  })

  it('parses the optional pace block only when present', () => {
    const withoutPace = parseSalesSummaryResponse(200, { state: 'OK', ...VIEW })
    expect(withoutPace.status).toBe('OK')
    if (withoutPace.status === 'OK') expect(withoutPace.view.pace).toBeUndefined()

    const withPace = parseSalesSummaryResponse(200, {
      state: 'OK',
      ...VIEW,
      pace: {
        hourly: [{ key: '12', label: '12', gross: 250, net: 217.39, gst: 32.61, receipts: 5, qty: 5, avg: 50 }],
        hourTruncated: false,
        hourPartial: false,
        hourOk: true,
        locationPartial: false,
        currentHour: 12,
        nowClock: '12:30',
        elapsedFraction: 0.25,
        tradingDayStart: '06:00',
        budgetAccess: true,
        budget: { date: '2026-12-15', amount: 4000 },
      },
    })
    expect(withPace.status).toBe('OK')
    if (withPace.status === 'OK') {
      expect(withPace.view.pace?.hourly).toHaveLength(1)
      expect(withPace.view.pace?.hourly[0].gross).toBe(250)
      expect(withPace.view.pace?.budget).toEqual({ date: '2026-12-15', amount: 4000 })
      expect(withPace.view.pace?.elapsedFraction).toBe(0.25)
      expect(withPace.view.pace?.currentHour).toBe(12)
      // Legacy payloads without monthToDate parse to null (#442).
      expect(withPace.view.pace?.monthToDate).toBeNull()
      // Legacy payloads without openHours parse to null (#495).
      expect(withPace.view.pace?.openHours).toBeNull()
    }
  })

  it('passes through the additive openHours block (#495)', () => {
    const result = parseSalesSummaryResponse(200, {
      state: 'OK',
      ...VIEW,
      pace: {
        hourly: [],
        elapsedFraction: 0.5,
        tradingDayStart: '11:30',
        budgetAccess: true,
        openHours: {
          mode: 'SERVICES',
          configured: true,
          closed: false,
          windows: [{ startMins: 690, endMins: 870, names: ['LUNCH'] }],
          totalMinutes: 180,
          elapsedOpenMinutes: 90,
          firstOpen: '11:30',
          lastClose: '14:30',
          caption: '11:30–14:30',
        },
      },
    })
    expect(result.status).toBe('OK')
    if (result.status === 'OK') {
      expect(result.view.pace?.openHours).toMatchObject({
        mode: 'SERVICES',
        caption: '11:30–14:30',
        firstOpen: '11:30',
        lastClose: '14:30',
      })
    }
  })

  it('parses the additive monthToDate block and tolerates malformed values (#442)', () => {
    const withMonth = parseSalesSummaryResponse(200, {
      state: 'OK',
      ...VIEW,
      pace: {
        hourly: [],
        hourTruncated: false,
        hourPartial: false,
        hourOk: true,
        locationPartial: false,
        currentHour: 12,
        nowClock: '12:30',
        elapsedFraction: 0.25,
        tradingDayStart: '06:00',
        budgetAccess: true,
        budget: { date: '2026-12-15', amount: 4000 },
        monthToDate: {
          from: '2026-12-01',
          to: '2026-12-15',
          monthEnd: '2026-12-31',
          budgetAmount: 20000.555,
          monthTarget: 28000.555,
          monthAllocated: 27999.999,
          actualGross: 9500,
          salesOk: true,
        },
      },
    })
    expect(withMonth.status).toBe('OK')
    if (withMonth.status === 'OK') {
      expect(withMonth.view.pace?.monthToDate).toEqual({
        from: '2026-12-01',
        to: '2026-12-15',
        monthEnd: '2026-12-31',
        budgetAmount: 20000.56,
        monthTarget: 28000.56,
        monthAllocated: 28000,
        actualGross: 9500,
        salesOk: true,
      })
    }

    const legacyMonth = parseSalesSummaryResponse(200, {
      state: 'OK',
      ...VIEW,
      pace: {
        hourly: [],
        budgetAccess: true,
        monthToDate: {
          from: '2026-12-01',
          to: '2026-12-15',
          budgetAmount: 20000,
          actualGross: 9500,
          salesOk: true,
        },
      },
    })
    expect(legacyMonth.status).toBe('OK')
    if (legacyMonth.status === 'OK') {
      expect(legacyMonth.view.pace?.monthToDate).toEqual({
        from: '2026-12-01',
        to: '2026-12-15',
        monthEnd: null,
        budgetAmount: 20000,
        monthTarget: null,
        monthAllocated: null,
        actualGross: 9500,
        salesOk: true,
      })
    }

    const malformed = parseSalesSummaryResponse(200, {
      state: 'OK',
      ...VIEW,
      pace: {
        hourly: [],
        budgetAccess: true,
        monthToDate: { from: 'oops', to: '2026-12-15' },
      },
    })
    expect(malformed.status).toBe('OK')
    if (malformed.status === 'OK') {
      expect(malformed.view.pace?.monthToDate).toBeNull()
    }
  })

  it('round-trips sharedFrom on a single-venue OK payload (#626)', () => {
    const shared = parseSalesSummaryResponse(200, {
      state: 'OK',
      ...VIEW,
      sharedFrom: ' AKARANA EATERY ',
    })
    expect(shared.status).toBe('OK')
    if (shared.status === 'OK') expect(shared.view.sharedFrom).toBe('AKARANA EATERY')

    const owned = parseSalesSummaryResponse(200, { state: 'OK', ...VIEW })
    expect(owned.status).toBe('OK')
    if (owned.status === 'OK') expect(owned.view.sharedFrom).toBeNull()
  })

  it('normalises blank, absent and non-string single-venue sharedFrom to null (#626)', () => {
    for (const value of [undefined, null, '', '   ', 42]) {
      const body =
        value === undefined
          ? { state: 'OK', ...VIEW }
          : { state: 'OK', ...VIEW, sharedFrom: value }
      const parsed = parseSalesSummaryResponse(200, body)
      expect(parsed.status).toBe('OK')
      if (parsed.status === 'OK') expect(parsed.view.sharedFrom).toBeNull()
    }
  })

  it('carries sharedFrom on the ?pace=1 single-venue payload shape (#626)', () => {
    const parsed = parseSalesSummaryResponse(200, {
      state: 'OK',
      ...VIEW,
      sharedFrom: 'AKARANA EATERY',
      pace: {
        hourly: [],
        hourTruncated: false,
        hourPartial: false,
        hourOk: true,
        locationPartial: false,
        currentHour: 12,
        nowClock: '12:30',
        elapsedFraction: 0.25,
        tradingDayStart: '06:00',
        budgetAccess: true,
        budget: { date: '2026-12-15', amount: 4000 },
      },
    })
    expect(parsed.status).toBe('OK')
    if (parsed.status === 'OK') {
      expect(parsed.view.sharedFrom).toBe('AKARANA EATERY')
      expect(parsed.view.pace?.budgetAccess).toBe(true)
    }
  })

  it('classifies a non-2xx or malformed 200 as ERROR', () => {
    expect(parseSalesSummaryResponse(502, { state: 'ERROR', error: 'COULD NOT REACH' })).toEqual({
      status: 'ERROR',
      message: 'COULD NOT REACH',
    })
    expect(parseSalesSummaryResponse(200, null).status).toBe('ERROR')
    expect(parseSalesSummaryResponse(200, { state: 'OK' }).status).toBe('ERROR')
    expect(parseSalesSummaryResponse(200, { state: 'WAT' }).status).toBe('ERROR')
  })
})

describe('selectLocationSales', () => {
  const view = VIEW as SwiftPosSalesSummaryView

  it('uses the vendor totals untouched when no location is selected', () => {
    const selection = selectLocationSales(view, [])
    expect(selection.filtered).toBe(false)
    expect(selection.totals).toBe(view.totals)
    expect(selection.rows).toBe(view.rows)
    expect(selection.partial).toBe(false)
  })

  it('recomputes totals from the selected rows, never from all-location vendor totals', () => {
    const selection = selectLocationSales(view, ['2'])
    expect(selection.filtered).toBe(true)
    expect(selection.rows.map((row) => row.key)).toEqual(['2'])
    expect(selection.totals).toEqual({
      gross: 50,
      net: 43.48,
      gst: 6.52,
      receipts: 2,
      qty: 4,
      avg: 25,
    })
    expect(selection.partial).toBe(false)
  })

  it('marks a filtered subset partial when the row page was truncated', () => {
    const selection = selectLocationSales({ ...view, truncated: true }, ['1', '2'])
    expect(selection.totals.gross).toBe(150)
    expect(selection.partial).toBe(true)
  })

  it('toggles location chips and treats an empty selection as all', () => {
    expect(toggleLocationFilter([], '1')).toEqual(['1'])
    expect(toggleLocationFilter(['1'], '2')).toEqual(['1', '2'])
    expect(toggleLocationFilter(['1', '2'], '1')).toEqual(['2'])
    expect(toggleLocationFilter(['2'], '2')).toEqual([])
  })

  it('derives average per receipt from totals.avg or gross / receipts', () => {
    expect(averagePerReceipt({ gross: 100, receipts: 4, avg: 26.32 })).toBe(26.32)
    expect(averagePerReceipt({ gross: 100, receipts: 4, avg: null })).toBe(25)
    expect(averagePerReceipt({ gross: 100, receipts: 0, avg: null })).toBeNull()
  })
})

describe('parseSalesSummaryResponse locationScope + masterGroupAttribution (#552)', () => {
  it('parses additive scope and attribution metadata and omits malformed values', () => {
    const parsed = parseSalesSummaryResponse(200, {
      state: 'OK',
      ...VIEW,
      locationScope: { source: 'configured', locations: ['2', 1] },
      masterGroupAttribution: {
        configured: true,
        applied: true,
        reason: null,
        ignoredMasterGroupKeys: ['FOOD', 'FOOD'],
      },
    })
    expect(parsed.status).toBe('OK')
    if (parsed.status !== 'OK') return
    expect(parsed.view.locationScope).toEqual({ source: 'CONFIGURED', locations: [1, 2] })
    expect(parsed.view.masterGroupAttribution).toEqual({
      configured: true,
      applied: true,
      reason: null,
      ignoredMasterGroupKeys: ['FOOD'],
    })

    const legacy = parseSalesSummaryResponse(200, {
      state: 'OK',
      ...VIEW,
      locationScope: { source: 'NOPE', locations: [1] },
      masterGroupAttribution: 'bad',
    })
    expect(legacy.status).toBe('OK')
    if (legacy.status !== 'OK') return
    expect(legacy.view.locationScope).toBeUndefined()
    expect(legacy.view.masterGroupAttribution).toBeUndefined()
  })
})

describe('parseSalesSummaryResponse location filter (#443)', () => {
  it('parses additive appliedLocations and omits it when empty', () => {
    const scoped = parseSalesSummaryResponse(200, {
      state: 'OK',
      ...VIEW,
      appliedLocations: ['2', 1, '1'],
    })
    expect(scoped.status).toBe('OK')
    if (scoped.status === 'OK') expect(scoped.view.appliedLocations).toEqual([1, 2])

    const unscoped = parseSalesSummaryResponse(200, {
      state: 'OK',
      ...VIEW,
      appliedLocations: [],
    })
    expect(unscoped.status).toBe('OK')
    if (unscoped.status === 'OK') expect(unscoped.view.appliedLocations).toBeUndefined()
  })
})

describe('parseSalesSummaryResponse ALL VENUES (#494)', () => {
  const okRow = (venueId: string, overrides: Record<string, unknown> = {}) => ({
    state: 'OK',
    ...VIEW,
    venueId,
    venueName: `VENUE ${venueId}`,
    fetchedAt: `2026-12-15T01:0${venueId === 'A' ? '1' : '2'}:00.000Z`,
    sharedFrom: null,
    ...overrides,
  })

  const ALL_BODY = {
    state: 'ALL_VENUES',
    generatedAt: '2026-12-15T01:10:00.000Z',
    refreshMinutes: 7,
    appliedLocations: ['2', 1],
    venues: [
      okRow('A'),
      okRow('B', { sharedFrom: 'SOURCE VENUE' }),
      {
        state: 'ERROR',
        venueId: 'C',
        venueName: 'VENUE C',
        sharedFrom: null,
        error: 'COULD NOT REACH SWIFTDOSNET',
      },
      { state: 'NO_ACCESS', venueId: 'D', venueName: 'VENUE D', sharedFrom: null, error: 'NO ACCESS' },
    ],
    totals: {
      gross: 3000,
      net: 2608.71,
      gst: 391.29,
      receipts: 114,
      qty: 300,
      avg: 26.32,
    },
    partial: true,
    complete: false,
    truncated: false,
  }

  it('parses the per-venue rows, totals, flags, shared source name and applied locations', () => {
    const result = parseSalesSummaryResponse(200, ALL_BODY)
    expect(result.status).toBe('ALL_VENUES')
    if (result.status !== 'ALL_VENUES') return
    expect(result.view.generatedAt).toBe('2026-12-15T01:10:00.000Z')
    expect(result.view.refreshMinutes).toBe(7)
    expect(result.view.appliedLocations).toEqual([1, 2])
    expect(result.view.totals).toEqual(ALL_BODY.totals)
    expect(result.view.partial).toBe(true)
    expect(result.view.complete).toBe(false)
    expect(result.view.truncated).toBe(false)
    expect(result.view.venues).toHaveLength(4)
    const [a, b, c, d] = result.view.venues
    expect(a).toMatchObject({ state: 'OK', sharedFrom: null })
    if (a.state === 'OK') {
      expect(a.view.venueId).toBe('A')
      expect(a.view.venueName).toBe('VENUE A')
      expect(a.view.fetchedAt).toBe('2026-12-15T01:01:00.000Z')
    }
    expect(b).toMatchObject({ state: 'OK', sharedFrom: 'SOURCE VENUE' })
    if (b.state === 'OK') {
      expect(b.view.venueName).toBe('VENUE B')
      expect(b.view.sharedFrom).toBe('SOURCE VENUE')
    }
    expect(c).toEqual({
      state: 'ERROR',
      venueId: 'C',
      venueName: 'VENUE C',
      sharedFrom: null,
      error: 'COULD NOT REACH SWIFTDOSNET',
    })
    expect(d).toMatchObject({ state: 'NO_ACCESS', error: 'NO ACCESS' })

    const metrics = salesAllVenuesMetrics(result.view.venues)
    expect(aggregateStatus(metrics)).toBe('PARTIAL')
    expect(allVenuesTotalNote(metrics)).toBe('PARTIAL TOTAL — 2 VENUES UNAVAILABLE')
  })

  it('derives totals/flags/refresh from the rows when additive fields are missing', () => {
    const result = parseSalesSummaryResponse(200, {
      state: 'ALL_VENUES',
      venues: [
        okRow('A', { sharedFrom: null, complete: true }),
        okRow('B', { sharedFrom: 'SOURCE VENUE', complete: true }),
      ],
    })
    expect(result.status).toBe('ALL_VENUES')
    if (result.status !== 'ALL_VENUES') return
    // The shared receiver row is excluded from the fallback totals.
    expect(result.view.totals.gross).toBe(VIEW.totals.gross)
    expect(result.view.refreshMinutes).toBe(5)
    expect(result.view.complete).toBe(true)
    expect(result.view.partial).toBe(false)
    expect(result.view.appliedLocations).toBeUndefined()
  })

  it('marks a malformed OK row as an error row and rejects a missing venues list', () => {
    const result = parseSalesSummaryResponse(200, {
      state: 'ALL_VENUES',
      venues: [{ ...okRow('A'), date: '', fetchedAt: '' }],
    })
    expect(result.status).toBe('ALL_VENUES')
    if (result.status === 'ALL_VENUES') {
      expect(result.view.venues[0]).toMatchObject({
        state: 'ERROR',
        venueId: 'A',
        venueName: 'VENUE A',
        error: 'SWIFT POS SALES RESPONSE WAS INCOMPLETE',
      })
    }
    expect(parseSalesSummaryResponse(200, { state: 'ALL_VENUES' })).toEqual({
      status: 'ERROR',
      message: 'SWIFT POS SALES RESPONSE WAS INCOMPLETE',
    })
  })

  it('keeps legacy SELECT_VENUE parsing for older servers', () => {
    expect(parseSalesSummaryResponse(200, { state: 'SELECT_VENUE' })).toEqual({
      status: 'SELECT_VENUE',
      message: 'SELECT A VENUE IN THE LEFT PANEL',
    })
  })
})

describe('summariseAllVenuesSalesPace (#494)', () => {
  const pace = (
    venueId: string,
    options: {
      gross: number
      budget?: number | null
      budgetAccess?: boolean
      mtd?: {
        from: string
        to: string
        monthEnd?: string | null
        budgetAmount: number | null
        monthTarget?: number | null
        monthAllocated?: number | null
        actualGross: number | null
        salesOk: boolean
        salesPartial?: boolean
      }
      sharedFrom?: string | null
    },
  ) => {
    const mtd = options.mtd
    return {
      state: 'OK' as const,
      sharedFrom: options.sharedFrom ?? null,
      view: {
        ...(VIEW as SwiftPosSalesSummaryView),
        venueId,
        venueName: `VENUE ${venueId}`,
        totals: { ...VIEW.totals, gross: options.gross },
        pace: {
          hourly: [],
          hourTruncated: false,
          hourPartial: false,
          hourOk: true,
          locationPartial: false,
          currentHour: 12,
          nowClock: '12:00',
          elapsedFraction: 0.5,
          tradingDayStart: '06:00',
          openHours: null,
          budgetAccess: options.budgetAccess ?? true,
          budget:
            options.budget == null
              ? null
              : { date: '2026-12-15', amount: options.budget },
          monthToDate: mtd
            ? {
                from: mtd.from,
                to: mtd.to,
                monthEnd: mtd.monthEnd ?? null,
                budgetAmount: mtd.budgetAmount,
                monthTarget: mtd.monthTarget ?? null,
                monthAllocated: mtd.monthAllocated ?? null,
                actualGross: mtd.actualGross,
                salesOk: mtd.salesOk,
                ...(mtd.salesPartial ? { salesPartial: true } : {}),
              }
            : null,
        },
      },
    }
  }

  it('sums sales across contributing venues, budget only on budgeted venues, and MTD on budgeted month venues', () => {
    const rows = [
      pace('A', {
        gross: 1200,
        budget: 2000,
        mtd: {
          from: '2026-12-01',
          to: '2026-12-15',
          monthEnd: '2026-12-31',
          budgetAmount: 20000,
          monthTarget: 30000,
          monthAllocated: 29500,
          actualGross: 9500,
          salesOk: true,
        },
      }),
      pace('B', {
        gross: 800,
        budget: 1000,
        mtd: {
          from: '2026-12-01',
          to: '2026-12-15',
          monthEnd: '2026-12-31',
          budgetAmount: 8000,
          monthTarget: 12000,
          monthAllocated: 12000,
          actualGross: 4200,
          salesOk: true,
        },
      }),
      // No budget for today or month.
      pace('C', { gross: 500, budget: null }),
      // Shared receiver excluded entirely.
      pace('D', {
        gross: 9999,
        budget: 9999,
        sharedFrom: 'VENUE A',
        mtd: {
          from: '2026-12-01',
          to: '2026-12-15',
          monthEnd: '2026-12-31',
          budgetAmount: 9999,
          monthTarget: 9999,
          monthAllocated: 9999,
          actualGross: 9999,
          salesOk: true,
        },
      }),
      {
        state: 'ERROR' as const,
        venueId: 'E',
        venueName: 'VENUE E',
        sharedFrom: null,
        error: 'BOOM',
      },
    ]
    const summary = summariseAllVenuesSalesPace(rows)
    expect(summary.contributingVenues).toBe(3)
    expect(summary.totalSales).toBe(2500)
    expect(summary.totalBudget).toBe(3000)
    // 2500 / 3000 = 83.333... → 83.33
    expect(summary.todayAchievementPercent).toBe(83.33)
    expect(summary.monthToDate).toEqual({
      from: '2026-12-01',
      to: '2026-12-15',
      monthEnd: '2026-12-31',
      budgetAmount: 28000,
      monthTarget: 42000,
      monthAllocated: 41500,
      actualGross: 13700,
      salesOk: true,
      salesPartial: false,
      achievedPercent: 48.93,
    })
  })

  it('excludes venues without a month budget from the whole-month sums', () => {
    const summary = summariseAllVenuesSalesPace([
      pace('A', {
        gross: 1200,
        budget: 2000,
        mtd: {
          from: '2026-12-01',
          to: '2026-12-15',
          monthEnd: '2026-12-31',
          budgetAmount: 20000,
          monthTarget: 30000,
          monthAllocated: 29500,
          actualGross: 9500,
          salesOk: true,
        },
      }),
      // Budget access but no month budget days → excluded from the month sums.
      pace('B', {
        gross: 800,
        budget: 1000,
        mtd: {
          from: '2026-12-01',
          to: '2026-12-15',
          monthEnd: '2026-12-31',
          budgetAmount: null,
          monthTarget: 9999,
          monthAllocated: 9999,
          actualGross: null,
          salesOk: false,
        },
      }),
      // No budget access → excluded.
      pace('C', { gross: 500, budget: null, budgetAccess: false }),
    ])
    expect(summary.monthToDate).toMatchObject({
      monthEnd: '2026-12-31',
      budgetAmount: 20000,
      monthTarget: 30000,
      monthAllocated: 29500,
      actualGross: 9500,
    })
  })

  it('keeps whole-month sums null for legacy payloads without the new fields', () => {
    const summary = summariseAllVenuesSalesPace([
      pace('A', {
        gross: 100,
        budget: 100,
        mtd: {
          from: '2026-12-01',
          to: '2026-12-15',
          budgetAmount: 1000,
          actualGross: 500,
          salesOk: true,
        },
      }),
    ])
    expect(summary.monthToDate).toMatchObject({
      budgetAmount: 1000,
      monthEnd: null,
      monthTarget: null,
      monthAllocated: null,
    })
  })

  it('reports no combined budget/MTD when none of the contributing venues has one', () => {
    const summary = summariseAllVenuesSalesPace([
      pace('A', { gross: 100, budget: null }),
      pace('B', { gross: 200, budget: null, budgetAccess: false }),
    ])
    expect(summary.totalSales).toBe(300)
    expect(summary.totalBudget).toBeNull()
    expect(summary.todayAchievementPercent).toBeNull()
    expect(summary.monthToDate).toBeNull()
  })

  it('nulls the summed month-to-date actual when any budgeted venue month read failed', () => {
    const summary = summariseAllVenuesSalesPace([
      pace('A', {
        gross: 100,
        budget: 100,
        mtd: {
          from: '2026-12-01',
          to: '2026-12-15',
          monthEnd: '2026-12-31',
          budgetAmount: 1000,
          monthTarget: 2000,
          monthAllocated: 1900,
          actualGross: 500,
          salesOk: true,
          salesPartial: true,
        },
      }),
      pace('B', {
        gross: 200,
        budget: 200,
        mtd: {
          from: '2026-12-01',
          to: '2026-12-15',
          monthEnd: '2026-12-31',
          budgetAmount: 2000,
          monthTarget: 3000,
          monthAllocated: 3000,
          actualGross: null,
          salesOk: false,
        },
      }),
    ])
    expect(summary.monthToDate).toMatchObject({
      monthEnd: '2026-12-31',
      budgetAmount: 3000,
      monthTarget: 5000,
      monthAllocated: 4900,
      actualGross: null,
      salesOk: false,
      salesPartial: true,
      achievedPercent: null,
    })
  })
})

function pending(
  overrides: Partial<PendingSalesSummary> = {},
): PendingSalesSummary {
  return {
    available: true,
    tradingDay: { date: '2026-12-15', start: '06:00' },
    total: 100,
    tableCount: 1,
    excludedTotal: 0,
    excludedTableCount: 0,
    excludedTableNumbers: [],
    noLocationCount: 0,
    tables: [
      {
        transactionId: 1,
        tableKey: '1:T:5',
        tableNumber: 5,
        tableName: 'SMITH',
        label: 'TABLE 5 · SMITH',
        locationNumber: 1,
        locationName: 'MAIN BAR',
        opened: '2026-12-15 18:00:00',
        covers: 2,
        clerk: 'Jane',
        todayValue: 100,
        excluded: false,
        ticketCount: 1,
      },
    ],
    fetchedAt: '2026-12-15T01:00:00.000Z',
    freshness: {
      level: 'LIVE',
      vendorState: 'fresh',
      checkedAt: '2026-12-15T01:00:00Z',
      lastSuccessAt: '2026-12-15T00:59:00Z',
      message: 'SYNCED 1 MIN AGO',
    },
    ...overrides,
  }
}

describe('parseSalesSummaryResponse pendingSales (#558)', () => {
  it('parses the additive pendingSales block and leaves legacy payloads untouched', () => {
    const legacy = parseSalesSummaryResponse(200, { state: 'OK', ...VIEW })
    expect(legacy.status).toBe('OK')
    if (legacy.status === 'OK') expect(legacy.view.pendingSales).toBeUndefined()

    const withPending = parseSalesSummaryResponse(200, {
      state: 'OK',
      ...VIEW,
      pendingSales: {
        available: true,
        tradingDay: { date: '2026-12-15', start: '06:00' },
        total: 150.5,
        tableCount: 2,
        excludedTotal: 20,
        excludedTableCount: 1,
        excludedTableNumbers: ['12'],
        noLocationCount: 1,
        tables: [
          {
            transactionId: 1,
            tableKey: '1:T:5',
            tableNumber: 5,
            tableName: 'SMITH',
            label: 'TABLE 5 · SMITH',
            locationNumber: 1,
            locationName: 'MAIN BAR',
            opened: '2026-12-15 18:00:00',
            covers: 2,
            clerk: 'Jane',
            todayValue: 150.5,
            excluded: false,
            ticketCount: 1,
          },
          {
            transactionId: 2,
            tableKey: '1:T:12',
            tableNumber: 12,
            tableName: 'STAFF',
            label: 'TABLE 12 · STAFF',
            locationNumber: 1,
            locationName: 'MAIN BAR',
            opened: '2026-12-15 09:00:00',
            covers: 0,
            clerk: 'Staff',
            // Legacy payload field — normalised into todayValue.
            saleTotal: 20,
            excluded: true,
            ticketCount: 1,
          },
        ],
        fetchedAt: '2026-12-15T01:00:00.000Z',
        freshness: {
          level: 'LIVE',
          vendorState: 'fresh',
          checkedAt: '2026-12-15T01:00:00Z',
          lastSuccessAt: '2026-12-15T00:59:00Z',
          message: 'SYNCED 1 MIN AGO',
        },
      },
    })
    expect(withPending.status).toBe('OK')
    if (withPending.status === 'OK') {
      expect(withPending.view.pendingSales).toMatchObject({
        available: true,
        tradingDay: { date: '2026-12-15', start: '06:00' },
        total: 150.5,
        tableCount: 2,
        excludedTotal: 20,
        excludedTableCount: 1,
        excludedTableNumbers: ['12'],
        noLocationCount: 1,
        fetchedAt: '2026-12-15T01:00:00.000Z',
        freshness: { level: 'LIVE', message: 'SYNCED 1 MIN AGO' },
      })
      expect(withPending.view.pendingSales?.tables).toHaveLength(2)
      expect(withPending.view.pendingSales?.tables[0].todayValue).toBe(150.5)
      expect(withPending.view.pendingSales?.tables[1]).toMatchObject({
        tableNumber: 12,
        excluded: true,
        todayValue: 20,
      })
      // Finalised totals are untouched by pending sales.
      expect(withPending.view.totals).toEqual(VIEW.totals)
    }
  })

  it('preserves pendingSales on each OK ALL VENUES row', () => {
    const result = parseSalesSummaryResponse(200, {
      state: 'ALL_VENUES',
      venues: [
        { state: 'OK', ...VIEW, venueId: 'A', sharedFrom: null, pendingSales: pending() },
        { state: 'OK', ...VIEW, venueId: 'B', sharedFrom: 'SOURCE', pendingSales: pending({ total: 50 }) },
      ],
    })
    expect(result.status).toBe('ALL_VENUES')
    if (result.status !== 'ALL_VENUES') return
    const [a, b] = result.view.venues
    if (a.state === 'OK') expect(a.view.pendingSales?.total).toBe(100)
    if (b.state === 'OK') expect(b.view.pendingSales?.total).toBe(50)
  })
})

describe('combineAllVenuesPendingSales (#558)', () => {
  const okRow = (
    venueId: string,
    pendingSales: PendingSalesSummary,
    sharedFrom: string | null = null,
  ) => ({
    state: 'OK' as const,
    sharedFrom,
    view: {
      ...(VIEW as SwiftPosSalesSummaryView),
      venueId,
      venueName: `VENUE ${venueId}`,
      pendingSales,
    },
  })

  const rows = (
    venues: SwiftPosSalesSummaryAllVenuesView['venues'],
  ): SwiftPosSalesSummaryAllVenuesView['venues'] => venues

  it('sums OK non-shared venues, ignores shared receivers and reports unavailable venues', () => {
    const combined = combineAllVenuesPendingSales(
      rows([
        okRow('A', pending({ excludedTableNumbers: ['12'], excludedTotal: 20, excludedTableCount: 1 })),
        // Shared receiver must not double-count.
        okRow('B', pending({ total: 9999, tableCount: 9 }), 'VENUE A'),
        {
          state: 'ERROR',
          venueId: 'C',
          venueName: 'VENUE C',
          sharedFrom: null,
          error: 'BOOM',
        },
        okRow(
          'D',
          pending({
            available: false,
            error: 'TABLE TRACKING UNAVAILABLE',
            total: 0,
            tableCount: 0,
            tables: [],
            excludedTableNumbers: ['15'],
            freshness: {
              level: 'UNKNOWN',
              vendorState: null,
              checkedAt: null,
              lastSuccessAt: null,
              message: 'FRESHNESS UNKNOWN',
            },
          }),
        ),
      ]),
    )
    expect(combined).not.toBeNull()
    expect(combined).toMatchObject({
      available: true,
      tradingDay: { date: '2026-12-15', start: '06:00' },
      total: 100,
      tableCount: 1,
      excludedTotal: 20,
      excludedTableCount: 1,
      excludedTableNumbers: ['12', '15'],
      fetchedAt: '2026-12-15T01:00:00.000Z',
      freshness: { level: 'UNKNOWN' },
    })
    expect(combined?.error).toContain('VENUE D')
    expect(combined?.error).toContain('TABLE TRACKING UNAVAILABLE')
    expect(combined?.tables[0]?.label).toBe('VENUE A · TABLE 5 · SMITH')
    expect(combined?.tables[0]?.todayValue).toBe(100)
  })

  it('returns an unavailable combined block when every contributing venue failed', () => {
    const combined = combineAllVenuesPendingSales(
      rows([
        okRow(
          'A',
          pending({
            available: false,
            error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
            total: 0,
            tableCount: 0,
            tables: [],
          }),
        ),
      ]),
    )
    expect(combined).toMatchObject({
      available: false,
      tradingDay: { date: '2026-12-15', start: '06:00' },
      error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      total: 0,
      tableCount: 0,
      tables: [],
      fetchedAt: null,
    })
  })

  it('returns null for legacy rows without any pendingSales block', () => {
    const okLegacy = {
      state: 'OK' as const,
      sharedFrom: null,
      view: VIEW as SwiftPosSalesSummaryView,
    }
    expect(combineAllVenuesPendingSales([okLegacy])).toBeNull()
    expect(combineAllVenuesPendingSales([])).toBeNull()
  })
})
