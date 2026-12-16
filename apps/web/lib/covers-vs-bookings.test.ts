import { describe, expect, it } from 'vitest'
import {
  BOOKED_PAX_BOOKING_EXCLUDED_SOURCES,
  BOOKED_PAX_BOOKING_EXCLUDED_STATUSES,
  BOOKED_PAX_EVENT_STATUSES,
  bookedPaxBookingWhere,
  bookedPaxEventWhere,
  buildCoversOverview,
  parseCoversResponse,
  spendPerCover,
  sumBookedPax,
  walkInDifference,
  type CoversPosTotals,
} from './covers-vs-bookings'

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
