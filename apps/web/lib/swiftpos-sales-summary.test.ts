import { describe, expect, it } from 'vitest'
import {
  averagePerReceipt,
  parseSalesSummaryResponse,
  selectLocationSales,
  toggleLocationFilter,
  type SwiftPosSalesSummaryView,
} from '@/lib/swiftpos-sales-summary'

const VIEW = {
  venueId: 'v1',
  venueName: 'TEST VENUE',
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
          budgetAmount: 20000.555,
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
        budgetAmount: 20000.56,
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
