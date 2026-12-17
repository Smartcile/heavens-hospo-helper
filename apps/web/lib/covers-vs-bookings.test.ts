import { describe, expect, it } from 'vitest'
import {
  BOOKED_PAX_BOOKING_EXCLUDED_SOURCES,
  BOOKED_PAX_BOOKING_EXCLUDED_STATUSES,
  BOOKED_PAX_EVENT_STATUSES,
  bookedPaxBookingWhere,
  bookedPaxEventWhere,
  buildCoversOverview,
  coversAllVenuesMetrics,
  parseCoversResponse,
  spendPerCover,
  sumBookedPax,
  sumCoversVenueTotals,
  walkInDifference,
  type CoversPosTotals,
  type CoversVsBookingsView,
} from './covers-vs-bookings'
import { aggregateStatus, allVenuesTotalNote } from './dashboard-all-venues'

const POS: CoversPosTotals = {
  adultCovers: 20,
  childCovers: 3,
  covers: 23,
  receipts: 10,
  coversPerReceipt: 2.3,
  gross: 460.5,
  avgSpendPerCover: 20.02,
}

describe('spendPerCover', () => {
  it('rounds gross ÷ covers to 2dp', () => {
    expect(spendPerCover(460.5, 23)).toBe(20.02)
    expect(spendPerCover(100, 3)).toBe(33.33)
    expect(spendPerCover(50, 5)).toBe(10)
  })

  it('is null at zero or negative covers and for non-finite inputs', () => {
    expect(spendPerCover(460.5, 0)).toBeNull()
    expect(spendPerCover(0, 0)).toBeNull()
    expect(spendPerCover(10, -2)).toBeNull()
    expect(spendPerCover(Number.NaN, 5)).toBeNull()
    expect(spendPerCover(10, Number.POSITIVE_INFINITY)).toBeNull()
  })
})

describe('walkInDifference', () => {
  it('returns the signed POS covers − booked pax', () => {
    expect(walkInDifference(42, 30)).toBe(12)
    expect(walkInDifference(30, 30)).toBe(0)
    // Negative walk-ins are preserved, never clamped to zero.
    expect(walkInDifference(20, 30)).toBe(-10)
  })

  it('is null when either half is missing', () => {
    expect(walkInDifference(null, 30)).toBeNull()
    expect(walkInDifference(42, null)).toBeNull()
    expect(walkInDifference(null, null)).toBeNull()
  })
})

describe('buildCoversOverview', () => {
  it('combines POS totals with booked pax into a complete overview', () => {
    const overview = buildCoversOverview({
      pos: POS,
      bookedPax: 30,
      fetchedAt: '2026-12-15T01:05:00.000Z',
    })
    expect(overview).toEqual({
      bookedPax: 30,
      posCovers: 23,
      adultCovers: 20,
      childCovers: 3,
      receipts: 10,
      gross: 460.5,
      coversPerReceipt: 2.3,
      spendPerCover: 20.02,
      walkIns: -7,
      counterOnly: false,
      partial: false,
      truncated: false,
      complete: true,
      fetchedAt: '2026-12-15T01:05:00.000Z',
    })
  })

  it('keeps positive and zero walk-ins signed/plain', () => {
    const busy = buildCoversOverview({ pos: POS, bookedPax: 10 })
    expect(busy.walkIns).toBe(13)
    const even = buildCoversOverview({ pos: POS, bookedPax: 23 })
    expect(even.walkIns).toBe(0)
  })

  it('flags counter/takeaway-only receipts without inventing covers or dividing by zero', () => {
    const overview = buildCoversOverview({
      pos: { ...POS, covers: 0, adultCovers: 0, childCovers: 0, receipts: 12, gross: 180, avgSpendPerCover: null },
      bookedPax: 8,
    })
    expect(overview.posCovers).toBe(0)
    expect(overview.receipts).toBe(12)
    expect(overview.counterOnly).toBe(true)
    expect(overview.spendPerCover).toBeNull()
    // No head-count inferred from receipts: covers stay 0, walk-ins = 0 − 8.
    expect(overview.walkIns).toBe(-8)
    expect(overview.complete).toBe(true)
  })

  it('handles no vendor data (pos null) without fake numbers', () => {
    const overview = buildCoversOverview({ pos: null, bookedPax: 30 })
    expect(overview.bookedPax).toBe(30)
    expect(overview.posCovers).toBeNull()
    expect(overview.receipts).toBeNull()
    expect(overview.gross).toBeNull()
    expect(overview.spendPerCover).toBeNull()
    expect(overview.walkIns).toBeNull()
    expect(overview.counterOnly).toBe(false)
    expect(overview.complete).toBe(false)
    expect(overview.partial).toBe(false)
  })

  it('marks partial + incomplete when booked pax is unavailable', () => {
    const overview = buildCoversOverview({ pos: POS, bookedPax: null })
    expect(overview.bookedPax).toBeNull()
    expect(overview.posCovers).toBe(23)
    expect(overview.spendPerCover).toBe(20.02)
    expect(overview.walkIns).toBeNull()
    expect(overview.partial).toBe(true)
    expect(overview.complete).toBe(false)
  })

  it('preserves partial and truncated flags and marks complete false', () => {
    const truncated = buildCoversOverview({ pos: POS, bookedPax: 30, truncated: true })
    expect(truncated.truncated).toBe(true)
    expect(truncated.partial).toBe(false)
    expect(truncated.complete).toBe(false)

    const partial = buildCoversOverview({ pos: POS, bookedPax: 30, partial: true })
    expect(partial.partial).toBe(true)
    expect(partial.truncated).toBe(false)
    expect(partial.complete).toBe(false)
  })
})

describe('booked pax rules', () => {
  const day = new Date('2026-12-15T00:00:00.000Z')

  it('booking filter excludes cancelled/no-show and EVENT-pushed duplicates', () => {
    expect([...BOOKED_PAX_BOOKING_EXCLUDED_STATUSES]).toEqual(['CANCELLED', 'NO_SHOW'])
    expect([...BOOKED_PAX_BOOKING_EXCLUDED_SOURCES]).toEqual(['EVENT'])
    expect(bookedPaxBookingWhere('v1', day)).toEqual({
      venueId: 'v1',
      deletedAt: null,
      date: day,
      status: { notIn: ['CANCELLED', 'NO_SHOW'] },
      source: { notIn: ['EVENT'] },
    })
  })

  it('event filter counts only confirmed/in-progress/completed', () => {
    expect([...BOOKED_PAX_EVENT_STATUSES]).toEqual(['CONFIRMED', 'IN_PROGRESS', 'COMPLETED'])
    expect(bookedPaxEventWhere('v1', day)).toEqual({
      venueId: 'v1',
      deletedAt: null,
      eventDate: day,
      status: { in: ['CONFIRMED', 'IN_PROGRESS', 'COMPLETED'] },
    })
  })

  it('sums both aggregate halves defensively', () => {
    expect(sumBookedPax(24, 60)).toBe(84)
    expect(sumBookedPax(null, 12)).toBe(12)
    expect(sumBookedPax(5, null)).toBe(5)
    expect(sumBookedPax(undefined, undefined)).toBe(0)
    expect(sumBookedPax(-4, Number.NaN)).toBe(0)
  })
})

describe('parseCoversResponse', () => {
  const OK_BODY = {
    state: 'OK',
    venueId: 'v1',
    venueName: 'TEST VENUE',
    date: '2026-12-15',
    timezone: 'Pacific/Auckland',
    tradingDay: { date: '2026-12-15', start: '06:00', label: 'TRADING DAY 2026-12-15 · 06:00–06:00' },
    refreshMinutes: 5,
    fetchedAt: '2026-12-15T01:05:00.000Z',
    cached: true,
    bookedPax: 30,
    posCovers: 42,
    adultCovers: 40,
    childCovers: 2,
    receipts: 18,
    gross: 510.5,
    coversPerReceipt: 2.33,
    spendPerCover: 12.15,
    walkIns: 12,
    counterOnly: false,
    partial: false,
    truncated: false,
    complete: true,
  }

  it('classifies 401/403 as NO_ACCESS', () => {
    expect(parseCoversResponse(401, null)).toEqual({ status: 'NO_ACCESS' })
    expect(parseCoversResponse(403, { error: 'Forbidden' })).toEqual({ status: 'NO_ACCESS' })
  })

  it('maps expected 200 states', () => {
    expect(
      parseCoversResponse(200, {
        state: 'SELECT_VENUE',
        needsVenue: true,
        code: 'VENUE_REQUIRED',
        error: 'SELECT A VENUE IN THE LEFT PANEL',
      }),
    ).toEqual({ status: 'SELECT_VENUE', message: 'SELECT A VENUE IN THE LEFT PANEL' })
    expect(parseCoversResponse(200, { state: 'NOT_CONFIGURED' })).toMatchObject({
      status: 'NOT_CONFIGURED',
    })
    expect(parseCoversResponse(200, { state: 'NOT_CONFIGURED', error: 'NO URL' })).toEqual({
      status: 'NOT_CONFIGURED',
      message: 'NO URL',
    })
    expect(
      parseCoversResponse(200, { state: 'AUTH_FAILED', error: 'BAD TOKEN', authFailed: true }),
    ).toEqual({ status: 'AUTH_FAILED', message: 'BAD TOKEN', authFailed: true })
    expect(parseCoversResponse(200, { state: 'ERROR', error: 'BROKEN' })).toEqual({
      status: 'ERROR',
      message: 'BROKEN',
    })
  })

  it('turns a 502 vendor failure into ERROR with the message (never OK)', () => {
    expect(
      parseCoversResponse(502, { state: 'ERROR', error: 'COULD NOT REACH SWIFTDOSNET' }),
    ).toEqual({ status: 'ERROR', message: 'COULD NOT REACH SWIFTDOSNET' })
    expect(parseCoversResponse(502, null)).toEqual({
      status: 'ERROR',
      message: 'COULD NOT LOAD COVERS VS BOOKINGS (HTTP 502)',
    })
  })

  it('normalises a full OK payload', () => {
    const parsed = parseCoversResponse(200, OK_BODY)
    expect(parsed.status).toBe('OK')
    if (parsed.status !== 'OK') return
    expect(parsed.view).toEqual({
      venueId: 'v1',
      venueName: 'TEST VENUE',
      date: '2026-12-15',
      timezone: 'Pacific/Auckland',
      tradingDay: {
        date: '2026-12-15',
        start: '06:00',
        label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
      },
      refreshMinutes: 5,
      fetchedAt: '2026-12-15T01:05:00.000Z',
      cached: true,
      bookedPax: 30,
      posCovers: 42,
      adultCovers: 40,
      childCovers: 2,
      receipts: 18,
      gross: 510.5,
      coversPerReceipt: 2.33,
      spendPerCover: 12.15,
      walkIns: 12,
      counterOnly: false,
      partial: false,
      truncated: false,
      complete: true,
    })
  })

  it('keeps nulls for missing ratios and flags, and rejects incomplete OK payloads', () => {
    const parsed = parseCoversResponse(200, {
      ...OK_BODY,
      cached: undefined,
      coversPerReceipt: null,
      spendPerCover: null,
      walkIns: null,
      bookedPax: null,
      partial: true,
      refreshMinutes: null,
    })
    expect(parsed.status).toBe('OK')
    if (parsed.status === 'OK') {
      expect(parsed.view.cached).toBe(false)
      expect(parsed.view.refreshMinutes).toBe(5)
      expect(parsed.view.coversPerReceipt).toBeNull()
      expect(parsed.view.spendPerCover).toBeNull()
      expect(parsed.view.walkIns).toBeNull()
      expect(parsed.view.bookedPax).toBeNull()
      expect(parsed.view.partial).toBe(true)
    }

    expect(parseCoversResponse(200, { ...OK_BODY, date: '' })).toEqual({
      status: 'ERROR',
      message: 'COVERS RESPONSE WAS INCOMPLETE',
    })
    expect(parseCoversResponse(200, { ...OK_BODY, fetchedAt: undefined })).toEqual({
      status: 'ERROR',
      message: 'COVERS RESPONSE WAS INCOMPLETE',
    })
    expect(parseCoversResponse(200, { state: 'WHATEVER' })).toEqual({
      status: 'ERROR',
      message: 'COULD NOT LOAD COVERS VS BOOKINGS',
    })
  })

  it('parses additive appliedLocations and omits it when empty (#443)', () => {
    const base = {
      state: 'OK',
      venueId: 'v1',
      venueName: 'TEST VENUE',
      date: '2026-12-15',
      timezone: 'UTC',
      fetchedAt: '2026-12-15T01:05:00.000Z',
      bookedPax: 10,
      posCovers: 12,
    }
    const scoped = parseCoversResponse(200, { ...base, appliedLocations: ['2', 1] })
    expect(scoped.status).toBe('OK')
    if (scoped.status === 'OK') expect(scoped.view.appliedLocations).toEqual([1, 2])

    const unscoped = parseCoversResponse(200, { ...base, appliedLocations: [] })
    expect(unscoped.status).toBe('OK')
    if (unscoped.status === 'OK') expect(unscoped.view.appliedLocations).toBeUndefined()
  })
})

function coversView(overrides: Partial<CoversVsBookingsView> = {}): CoversVsBookingsView {
  return {
    venueId: 'v1',
    venueName: 'VENUE ONE',
    date: '2026-12-15',
    timezone: 'UTC',
    tradingDay: { date: '2026-12-15', start: '06:00', label: 'TRADING DAY 2026-12-15 · 06:00–06:00' },
    refreshMinutes: 5,
    fetchedAt: '2026-12-15T01:05:00.000Z',
    cached: false,
    bookedPax: 30,
    posCovers: 42,
    adultCovers: 40,
    childCovers: 2,
    receipts: 18,
    gross: 510.5,
    coversPerReceipt: 2.33,
    spendPerCover: 12.15,
    walkIns: 12,
    counterOnly: false,
    partial: false,
    truncated: false,
    complete: true,
    ...overrides,
  }
}

describe('sumCoversVenueTotals (#494)', () => {
  it('sums booked pax, covers, receipts and gross and recomputes the ratios', () => {
    const totals = sumCoversVenueTotals([
      coversView(),
      coversView({
        venueId: 'v2',
        venueName: 'VENUE TWO',
        bookedPax: 20,
        posCovers: 18,
        adultCovers: 16,
        childCovers: 2,
        receipts: 8,
        gross: 260.5,
        coversPerReceipt: 2.25,
        spendPerCover: 14.47,
        walkIns: -2,
      }),
    ])
    expect(totals).toEqual({
      bookedPax: 50,
      posCovers: 60,
      adultCovers: 56,
      childCovers: 4,
      receipts: 26,
      gross: 771,
      coversPerReceipt: 2.31,
      spendPerCover: 12.85,
      walkIns: 10,
      counterOnly: false,
    })
  })

  it('keeps booked pax and walk-ins null when any contributing venue read failed', () => {
    const totals = sumCoversVenueTotals([
      coversView(),
      coversView({ venueId: 'v2', bookedPax: null, walkIns: null }),
    ])
    expect(totals.bookedPax).toBeNull()
    expect(totals.walkIns).toBeNull()
    expect(totals.posCovers).toBe(84)
    expect(totals.receipts).toBe(36)
    expect(totals.spendPerCover).toBe(12.15)
  })

  it('keeps negative walk-ins signed and returns nulls for no contributing venues', () => {
    const negative = sumCoversVenueTotals([
      coversView({ bookedPax: 100, posCovers: 42, walkIns: -58 }),
      coversView({ venueId: 'v2', bookedPax: 50, posCovers: 18, walkIns: -32 }),
    ])
    expect(negative.walkIns).toBe(-90)
    expect(negative.bookedPax).toBe(150)
    expect(negative.posCovers).toBe(60)

    expect(sumCoversVenueTotals([])).toEqual({
      bookedPax: null,
      posCovers: null,
      adultCovers: null,
      childCovers: null,
      receipts: null,
      gross: null,
      coversPerReceipt: null,
      spendPerCover: null,
      walkIns: null,
      counterOnly: false,
    })
  })
})

describe('parseCoversResponse ALL VENUES (#494)', () => {
  const ALL_OK_ROW = {
    venueId: 'v1',
    venueName: 'VENUE ONE',
    date: '2026-12-15',
    timezone: 'Pacific/Auckland',
    tradingDay: {
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
    },
    refreshMinutes: 5,
    fetchedAt: '2026-12-15T01:05:00.000Z',
    cached: true,
    bookedPax: 30,
    posCovers: 42,
    adultCovers: 40,
    childCovers: 2,
    receipts: 18,
    gross: 510.5,
    coversPerReceipt: 2.33,
    spendPerCover: 12.15,
    walkIns: 12,
    counterOnly: false,
    partial: false,
    truncated: false,
    complete: true,
  }
  const okRow = (venueId: string, overrides: Record<string, unknown> = {}) => ({
    state: 'OK',
    ...ALL_OK_ROW,
    venueId,
    venueName: `VENUE ${venueId}`,
    sharedFrom: null,
    ...overrides,
  })

  const ALL_BODY = {
    state: 'ALL_VENUES',
    generatedAt: '2026-12-15T01:10:00.000Z',
    refreshMinutes: 9,
    appliedLocations: ['2', 1],
    venues: [
      okRow('A'),
      okRow('B', { sharedFrom: 'SOURCE VENUE', complete: false, partial: true }),
      {
        state: 'NO_ACCESS',
        venueId: 'C',
        venueName: 'VENUE C',
        sharedFrom: null,
        error: 'NO ACCESS',
      },
      {
        state: 'AUTH_FAILED',
        venueId: 'D',
        venueName: 'VENUE D',
        sharedFrom: null,
        error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      },
    ],
    totals: {
      bookedPax: 60,
      posCovers: 84,
      adultCovers: 80,
      childCovers: 4,
      receipts: 36,
      gross: 1021,
      coversPerReceipt: 2.33,
      spendPerCover: 12.15,
      walkIns: 24,
      counterOnly: false,
    },
    partial: true,
    complete: false,
    truncated: false,
  }

  it('parses per-venue rows, totals, flags, shared source and error rows', () => {
    const result = parseCoversResponse(200, ALL_BODY)
    expect(result.status).toBe('ALL_VENUES')
    if (result.status !== 'ALL_VENUES') return
    expect(result.view.generatedAt).toBe('2026-12-15T01:10:00.000Z')
    expect(result.view.refreshMinutes).toBe(9)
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
      expect(a.view.posCovers).toBe(42)
    }
    expect(b).toMatchObject({ state: 'OK', sharedFrom: 'SOURCE VENUE' })
    if (b.state === 'OK') {
      expect(b.view.venueName).toBe('VENUE B')
      expect(b.view.partial).toBe(true)
      expect(b.view.complete).toBe(false)
    }
    expect(c).toEqual({
      state: 'NO_ACCESS',
      venueId: 'C',
      venueName: 'VENUE C',
      sharedFrom: null,
      error: 'NO ACCESS',
    })
    expect(d).toMatchObject({ state: 'AUTH_FAILED', venueId: 'D' })

    const metrics = coversAllVenuesMetrics(result.view.venues)
    expect(aggregateStatus(metrics)).toBe('PARTIAL')
    expect(allVenuesTotalNote(metrics)).toBe('PARTIAL TOTAL — 3 VENUES UNAVAILABLE')
  })

  it('recomputes missing totals from the contributing OK rows only', () => {
    const shared = okRow('B', { sharedFrom: 'SOURCE VENUE' })
    const result = parseCoversResponse(200, {
      state: 'ALL_VENUES',
      venues: [okRow('A'), shared],
    })
    expect(result.status).toBe('ALL_VENUES')
    if (result.status !== 'ALL_VENUES') return
    // Booked pax / covers / receipts / gross match ONE venue, not two.
    expect(result.view.totals.bookedPax).toBe(30)
    expect(result.view.totals.posCovers).toBe(42)
    expect(result.view.totals.receipts).toBe(18)
    expect(result.view.totals.gross).toBe(510.5)
    expect(result.view.totals.walkIns).toBe(12)
    expect(result.view.refreshMinutes).toBe(5)
    expect(result.view.complete).toBe(true)
    expect(result.view.partial).toBe(false)
  })

  it('turns a malformed OK row into an error row and rejects a missing venues list', () => {
    const result = parseCoversResponse(200, {
      state: 'ALL_VENUES',
      venues: [{ ...okRow('A'), date: '' }],
    })
    expect(result.status).toBe('ALL_VENUES')
    if (result.status === 'ALL_VENUES') {
      expect(result.view.venues[0]).toEqual({
        state: 'ERROR',
        venueId: 'A',
        venueName: 'VENUE A',
        sharedFrom: null,
        error: 'COVERS RESPONSE WAS INCOMPLETE',
      })
    }
    expect(parseCoversResponse(200, { state: 'ALL_VENUES' })).toEqual({
      status: 'ERROR',
      message: 'COVERS RESPONSE WAS INCOMPLETE',
    })
  })

  it('keeps legacy SELECT_VENUE parsing for older servers', () => {
    expect(
      parseCoversResponse(200, {
        state: 'SELECT_VENUE',
        needsVenue: true,
        code: 'VENUE_REQUIRED',
      }),
    ).toEqual({ status: 'SELECT_VENUE', message: 'SELECT A VENUE IN THE LEFT PANEL' })
  })
})
