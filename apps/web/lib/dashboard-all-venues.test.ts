import { describe, expect, it } from 'vitest'
import {
  aggregateStatus,
  allVenuesComplete,
  allVenuesPartial,
  allVenuesTotalNote,
  allVenuesTruncated,
  isAllVenuesErrorState,
  normaliseSharedFrom,
  oldestFetchedAt,
  rowIncludedInTotal,
  smallestRefreshMinutes,
  sumGroupedTotals,
  unavailableVenueCount,
  venueRowIncomplete,
} from './dashboard-all-venues'

describe('dashboard-all-venues total/status helpers', () => {
  it('includes only OK, non-shared venues in a combined total', () => {
    expect(rowIncludedInTotal({ state: 'OK', sharedFrom: null })).toBe(true)
    expect(rowIncludedInTotal({ state: 'OK' })).toBe(true)
    expect(rowIncludedInTotal({ state: 'OK', sharedFrom: 'SOURCE VENUE' })).toBe(false)
    expect(rowIncludedInTotal({ state: 'ERROR', sharedFrom: null })).toBe(false)
    expect(rowIncludedInTotal({ state: 'NO_ACCESS', sharedFrom: null })).toBe(false)
    expect(rowIncludedInTotal({ state: 'NOT_CONFIGURED' })).toBe(false)
  })

  it('marks failed, denied, partial and truncated rows incomplete', () => {
    expect(venueRowIncomplete({ state: 'OK', complete: true })).toBe(false)
    expect(venueRowIncomplete({ state: 'OK', complete: false })).toBe(true)
    expect(venueRowIncomplete({ state: 'OK', complete: true, partial: true })).toBe(true)
    expect(venueRowIncomplete({ state: 'OK', complete: true, truncated: true })).toBe(true)
    expect(venueRowIncomplete({ state: 'ERROR' })).toBe(true)
    expect(venueRowIncomplete({ state: 'NO_ACCESS' })).toBe(true)
    expect(venueRowIncomplete({ state: 'NOT_CONFIGURED' })).toBe(true)
  })

  it('aggregates COMPLETE / PARTIAL / TRUNCATED with truncation winning', () => {
    expect(aggregateStatus([])).toBe('COMPLETE')
    expect(
      aggregateStatus([
        { state: 'OK', complete: true },
        { state: 'OK', complete: true },
      ]),
    ).toBe('COMPLETE')
    // Shared OK rows are still complete rows for the badge.
    expect(
      aggregateStatus([
        { state: 'OK', complete: true },
        { state: 'OK', complete: true },
      ]),
    ).toBe('COMPLETE')
    expect(
      aggregateStatus([
        { state: 'OK', complete: true },
        { state: 'ERROR' },
      ]),
    ).toBe('PARTIAL')
    expect(
      aggregateStatus([
        { state: 'OK', complete: false, partial: true },
        { state: 'OK', complete: true },
      ]),
    ).toBe('PARTIAL')
    expect(
      aggregateStatus([
        { state: 'OK', complete: false, truncated: true },
        { state: 'OK', complete: true },
      ]),
    ).toBe('TRUNCATED')
    expect(
      aggregateStatus([
        { state: 'OK', complete: false, truncated: true },
        { state: 'ERROR' },
      ]),
    ).toBe('TRUNCATED')
  })

  it('computes the partial flags and unavailable venue count', () => {
    const complete = [
      { state: 'OK', complete: true },
      { state: 'OK', complete: true },
    ]
    expect(allVenuesPartial(complete)).toBe(false)
    expect(allVenuesTruncated(complete)).toBe(false)
    expect(allVenuesComplete(complete)).toBe(true)
    expect(unavailableVenueCount(complete)).toBe(0)

    const withFailure = [
      { state: 'OK', complete: true },
      { state: 'ERROR' },
      { state: 'NO_ACCESS' },
      { state: 'OK', complete: false, truncated: true },
    ]
    expect(allVenuesPartial(withFailure)).toBe(true)
    expect(allVenuesComplete(withFailure)).toBe(false)
    expect(allVenuesTruncated(withFailure)).toBe(true)
    expect(unavailableVenueCount(withFailure)).toBe(3)
  })

  it('labels the total PARTIAL with the unavailable venue count when incomplete', () => {
    expect(allVenuesTotalNote([{ state: 'OK', complete: true }])).toBeNull()
    expect(allVenuesTotalNote([{ state: 'OK', complete: true }, { state: 'ERROR' }])).toBe(
      'PARTIAL TOTAL — 1 VENUE UNAVAILABLE',
    )
    expect(
      allVenuesTotalNote([
        { state: 'OK', complete: true },
        { state: 'ERROR' },
        { state: 'NO_ACCESS' },
      ]),
    ).toBe('PARTIAL TOTAL — 2 VENUES UNAVAILABLE')
  })

  it('picks the oldest valid fetchedAt and ignores blank/invalid values', () => {
    expect(
      oldestFetchedAt([
        { fetchedAt: '2026-12-15T01:05:00.000Z' },
        { fetchedAt: null },
        { fetchedAt: '' },
        { fetchedAt: 'not a date' },
        { fetchedAt: '2026-12-15T01:01:00.000Z' },
        { fetchedAt: '2026-12-15T01:03:00.000Z' },
      ]),
    ).toBe('2026-12-15T01:01:00.000Z')
    expect(oldestFetchedAt([{ fetchedAt: null }])).toBeNull()
    expect(oldestFetchedAt([])).toBeNull()
  })

  it('picks the smallest positive refresh cadence and falls back to 5 minutes', () => {
    expect(
      smallestRefreshMinutes([{ refreshMinutes: 15 }, { refreshMinutes: 3 }, { refreshMinutes: 5 }]),
    ).toBe(3)
    expect(
      smallestRefreshMinutes([
        { refreshMinutes: 0 },
        { refreshMinutes: -1 },
        { refreshMinutes: null },
        { refreshMinutes: Number.NaN },
      ]),
    ).toBe(5)
    expect(smallestRefreshMinutes([])).toBe(5)
    expect(smallestRefreshMinutes([{ refreshMinutes: 12 }])).toBe(12)
  })

  it('sums grouped sales totals and recomputes the average', () => {
    expect(
      sumGroupedTotals([
        { gross: 100.1, net: 87.04, gst: 13.06, receipts: 2, qty: 3, avg: 50.05 },
        { gross: 200.2, net: 174.09, gst: 26.11, receipts: 3, qty: 5, avg: 66.73 },
      ]),
    ).toEqual({
      gross: 300.3,
      net: 261.13,
      gst: 39.17,
      receipts: 5,
      qty: 8,
      avg: 60.06,
    })
    expect(sumGroupedTotals([])).toEqual({
      gross: 0,
      net: 0,
      gst: 0,
      receipts: 0,
      qty: 0,
      avg: null,
    })
  })

  it('normalises shared source names and classifies error states', () => {
    expect(normaliseSharedFrom(' SOURCE VENUE ')).toBe('SOURCE VENUE')
    expect(normaliseSharedFrom('')).toBeNull()
    expect(normaliseSharedFrom(null)).toBeNull()
    expect(normaliseSharedFrom(42)).toBeNull()
    expect(isAllVenuesErrorState('NO_ACCESS')).toBe(true)
    expect(isAllVenuesErrorState('NOT_CONFIGURED')).toBe(true)
    expect(isAllVenuesErrorState('AUTH_FAILED')).toBe(true)
    expect(isAllVenuesErrorState('ERROR')).toBe(true)
    expect(isAllVenuesErrorState('OK')).toBe(false)
    expect(isAllVenuesErrorState('ALL_VENUES')).toBe(false)
  })
})
