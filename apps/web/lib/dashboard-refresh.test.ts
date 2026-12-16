import { describe, expect, it } from 'vitest'
import {
  LOCAL_REFRESH_INTERVAL_MS,
  clampSwiftPosRefreshMinutes,
  fastestRefreshIntervalMs,
  formatLastUpdated,
  formatRefreshFailed,
  initialSourceSnapshot,
  isLiveSource,
  parseSwiftPosRefreshMinutes,
  resolveRefreshIntervals,
  selectDueSources,
  sourceFailure,
  sourceSuccess,
  swiftPosRefreshIntervalMs,
} from '@/lib/dashboard-refresh'

describe('refresh interval resolution', () => {
  it('defaults SwiftPOS refresh to 5 minutes and clamps to 1–60', () => {
    expect(clampSwiftPosRefreshMinutes(undefined)).toBe(5)
    expect(clampSwiftPosRefreshMinutes(null)).toBe(5)
    expect(clampSwiftPosRefreshMinutes(Number.NaN)).toBe(5)
    expect(clampSwiftPosRefreshMinutes(0)).toBe(1)
    expect(clampSwiftPosRefreshMinutes(-4)).toBe(1)
    expect(clampSwiftPosRefreshMinutes(15)).toBe(15)
    expect(clampSwiftPosRefreshMinutes(60)).toBe(60)
    expect(clampSwiftPosRefreshMinutes(999)).toBe(60)
    expect(clampSwiftPosRefreshMinutes(2.6)).toBe(3)
  })

  it('parses the stored refresh setting strictly: blank/null → 5, whole 1–60, else error', () => {
    expect(parseSwiftPosRefreshMinutes(null)).toEqual({ ok: true, minutes: 5 })
    expect(parseSwiftPosRefreshMinutes(undefined)).toEqual({ ok: true, minutes: 5 })
    expect(parseSwiftPosRefreshMinutes('')).toEqual({ ok: true, minutes: 5 })
    expect(parseSwiftPosRefreshMinutes('   ')).toEqual({ ok: true, minutes: 5 })
    expect(parseSwiftPosRefreshMinutes(1)).toEqual({ ok: true, minutes: 1 })
    expect(parseSwiftPosRefreshMinutes(60)).toEqual({ ok: true, minutes: 60 })
    expect(parseSwiftPosRefreshMinutes('15')).toEqual({ ok: true, minutes: 15 })
    for (const invalid of [0, 61, -1, 5.5, '2.5', 'abc', true, false, {}]) {
      const parsed = parseSwiftPosRefreshMinutes(invalid)
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.error).toContain('1 TO 60 MINUTES')
    }
  })

  it('resolves local ~60 s and SwiftPOS minutes to ms', () => {
    expect(swiftPosRefreshIntervalMs()).toBe(5 * 60_000)
    expect(swiftPosRefreshIntervalMs(1)).toBe(60_000)
    expect(swiftPosRefreshIntervalMs(60)).toBe(60 * 60_000)
    expect(resolveRefreshIntervals(10)).toEqual({
      localMs: LOCAL_REFRESH_INTERVAL_MS,
      swiftPosMs: 10 * 60_000,
    })
    expect(LOCAL_REFRESH_INTERVAL_MS).toBe(60_000)
  })

  it('treats null/zero intervals as one-shot, non-live sources', () => {
    expect(isLiveSource({ key: 'layout', intervalMs: null })).toBe(false)
    expect(isLiveSource({ key: 'bad', intervalMs: 0 })).toBe(false)
    expect(isLiveSource({ key: 'dashboard', intervalMs: 60_000 })).toBe(true)
  })

  it('resolves the fastest live source interval for the header cadence', () => {
    expect(fastestRefreshIntervalMs([])).toBeNull()
    expect(
      fastestRefreshIntervalMs([
        { key: 'layout', intervalMs: null },
        { key: 'local', intervalMs: 60_000 },
        { key: 'sales', intervalMs: 300_000 },
      ]),
    ).toBe(60_000)
    expect(fastestRefreshIntervalMs([{ key: 'sales', intervalMs: 300_000 }])).toBe(300_000)
  })
})

describe('selectDueSources', () => {
  const sources = [
    { key: 'layout', intervalMs: null },
    { key: 'dashboard', intervalMs: 60_000 },
    { key: 'swiftpos', intervalMs: 300_000 },
  ]

  it('never marks one-shot sources due and treats never-updated live sources as due', () => {
    expect(selectDueSources(sources, {}, 1_000)).toEqual(['dashboard', 'swiftpos'])
    expect(selectDueSources(sources, { dashboard: null, swiftpos: undefined }, 1_000)).toEqual([
      'dashboard',
      'swiftpos',
    ])
  })

  it('selects only sources whose interval has elapsed', () => {
    const last = { dashboard: 1_000, swiftpos: 1_000 }
    expect(selectDueSources(sources, last, 60_000)).toEqual([])
    expect(selectDueSources(sources, last, 61_000)).toEqual(['dashboard'])
    expect(selectDueSources(sources, last, 300_000)).toEqual(['dashboard'])
    expect(selectDueSources(sources, last, 301_000)).toEqual(['dashboard', 'swiftpos'])
  })

  it('does not mark sources due when the clock moves backwards', () => {
    expect(selectDueSources(sources, { dashboard: 10_000, swiftpos: 10_000 }, 5_000)).toEqual([])
  })
})

describe('last updated / refresh failed formatting', () => {
  it('formats LAST UPDATED HH:mm in local 24h time', () => {
    expect(formatLastUpdated(new Date(2026, 11, 15, 9, 5))).toBe('LAST UPDATED 09:05')
    expect(formatLastUpdated(new Date(2026, 11, 15, 23, 59))).toBe('LAST UPDATED 23:59')
    expect(formatLastUpdated(new Date(2026, 11, 15, 0, 0).getTime())).toBe('LAST UPDATED 00:00')
  })

  it('returns an em dash when nothing has loaded yet or the timestamp is invalid', () => {
    expect(formatLastUpdated(null)).toBe('LAST UPDATED —')
    expect(formatLastUpdated(undefined)).toBe('LAST UPDATED —')
    expect(formatLastUpdated(new Date('not a date'))).toBe('LAST UPDATED —')
  })

  it('formats the subtle refresh-failed warning with the shown data time', () => {
    expect(formatRefreshFailed(new Date(2026, 11, 15, 9, 5))).toBe(
      'REFRESH FAILED — SHOWING 09:05 DATA',
    )
    expect(formatRefreshFailed(null)).toBe('REFRESH FAILED')
    expect(formatRefreshFailed(new Date('bad'))).toBe('REFRESH FAILED')
  })
})

describe('source state transitions', () => {
  it('a success replaces data, stamps lastUpdatedAt and clears any error', () => {
    const initial = initialSourceSnapshot<{ n: number }>()
    expect(initial).toEqual({ data: null, lastUpdatedAt: null, error: null })
    const first = sourceSuccess(initial, { n: 1 }, 1_000)
    expect(first).toEqual({ data: { n: 1 }, lastUpdatedAt: 1_000, error: null })
    const failed = sourceFailure(first, 'NETWORK DOWN')
    const recovered = sourceSuccess(failed, { n: 2 }, 2_000)
    expect(recovered).toEqual({ data: { n: 2 }, lastUpdatedAt: 2_000, error: null })
  })

  it('a failure keeps the last good data and its timestamp', () => {
    const good = sourceSuccess(initialSourceSnapshot<string>(), 'old data', 1_000)
    const failed = sourceFailure(good, 'HTTP 500')
    expect(failed).toEqual({ data: 'old data', lastUpdatedAt: 1_000, error: 'HTTP 500' })
  })

  it('a failure before any success leaves data and timestamp empty', () => {
    const failed = sourceFailure(initialSourceSnapshot<string>(), 'HTTP 500')
    expect(failed).toEqual({ data: null, lastUpdatedAt: null, error: 'HTTP 500' })
  })
})
