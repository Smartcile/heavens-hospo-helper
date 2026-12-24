import { describe, expect, it } from 'vitest'
import {
  CONNECTOR_BACKOFF_MS,
  CONNECTOR_RETRY_AFTER_CAP_MS,
  connectorBackoffMs,
  connectorConfigUrl,
  connectorResultLabel,
  connectorStatusLabel,
  isAllowedConnectorHost,
  isConnectorDue,
  isConnectorSource,
  nextAttemptAfterFailure,
  nextAttemptAfterSuccess,
  nextVenueDayStart,
  parseConnectorResult,
  parseRetryAfterMs,
  validateConnectorSettings,
  validateConnectorUrl,
} from './feedback-connectors'

describe('feedback connector sources', () => {
  it('allows only DISHCULT, GOOGLE and TRIPADVISOR (ResDiary stays CSV-only)', () => {
    expect(isConnectorSource('DISHCULT')).toBe(true)
    expect(isConnectorSource('GOOGLE')).toBe(true)
    expect(isConnectorSource('TRIPADVISOR')).toBe(true)
    expect(isConnectorSource('RESDIARY')).toBe(false)
    expect(isConnectorSource('CSV')).toBe(false)
    expect(isConnectorSource('')).toBe(false)
  })
})

describe('validateConnectorUrl (SSRF guard)', () => {
  it('accepts HTTPS URLs on the per-source host allowlist', () => {
    const dish = validateConnectorUrl('DISHCULT', 'https://dishcult.com/restaurant/akarana/reviews')
    expect(dish).toEqual({ ok: true, url: 'https://dishcult.com/restaurant/akarana/reviews' })
    expect(validateConnectorUrl('DISHCULT', 'https://www.dishcult.com/restaurant/a').ok).toBe(true)
    expect(validateConnectorUrl('GOOGLE', 'https://www.google.com/maps/place/Somewhere').ok).toBe(true)
    expect(validateConnectorUrl('GOOGLE', 'https://maps.google.co.nz/place/x').ok).toBe(true)
    expect(validateConnectorUrl('GOOGLE', 'https://maps.app.goo.gl/abc123').ok).toBe(true)
    expect(validateConnectorUrl('TRIPADVISOR', 'https://www.tripadvisor.co.nz/Restaurant_Review-x').ok).toBe(true)
  })

  it('rejects HTTP, non-allowed hosts and wrong-source hosts', () => {
    expect(validateConnectorUrl('DISHCULT', 'http://dishcult.com/restaurant/a')).toMatchObject({ ok: false })
    expect(validateConnectorUrl('DISHCULT', 'https://evil.example/restaurant/a')).toMatchObject({ ok: false })
    expect(validateConnectorUrl('DISHCULT', 'https://dishcult.com.evil.example/a').ok).toBe(false)
    expect(validateConnectorUrl('GOOGLE', 'https://www.tripadvisor.com/x').ok).toBe(false)
    expect(validateConnectorUrl('TRIPADVISOR', 'https://www.google.com/maps/place/x').ok).toBe(false)
    expect(validateConnectorUrl('DISHCULT', 'javascript:alert(1)').ok).toBe(false)
    expect(validateConnectorUrl('DISHCULT', 'not a url').ok).toBe(false)
    expect(validateConnectorUrl('DISHCULT', '').ok).toBe(false)
  })

  it('rejects credentials, non-standard ports, localhost, IP literals and private hosts', () => {
    expect(validateConnectorUrl('DISHCULT', 'https://user:pass@dishcult.com/x').ok).toBe(false)
    expect(validateConnectorUrl('DISHCULT', 'https://dishcult.com:8443/x').ok).toBe(false)
    expect(validateConnectorUrl('DISHCULT', 'https://localhost/x').ok).toBe(false)
    expect(validateConnectorUrl('DISHCULT', 'https://127.0.0.1/x').ok).toBe(false)
    expect(validateConnectorUrl('DISHCULT', 'https://10.0.0.5/x').ok).toBe(false)
    expect(validateConnectorUrl('DISHCULT', 'https://192.168.1.10/x').ok).toBe(false)
    expect(validateConnectorUrl('DISHCULT', 'https://172.16.0.1/x').ok).toBe(false)
    expect(validateConnectorUrl('DISHCULT', 'https://[::1]/x').ok).toBe(false)
    expect(validateConnectorUrl('DISHCULT', 'https://dishcult.local/x').ok).toBe(false)
  })

  it('rejects over-long URLs', () => {
    const long = `https://dishcult.com/${'a'.repeat(2100)}`
    expect(validateConnectorUrl('DISHCULT', long)).toEqual({ ok: false, error: 'SOURCE URL IS TOO LONG' })
  })

  it('isAllowedConnectorHost enforces suffix boundaries', () => {
    expect(isAllowedConnectorHost('DISHCULT', 'dishcult.com')).toBe(true)
    expect(isAllowedConnectorHost('DISHCULT', 'shop.dishcult.com')).toBe(true)
    expect(isAllowedConnectorHost('DISHCULT', 'evil-dishcult.com')).toBe(false)
    expect(isAllowedConnectorHost('DISHCULT', 'dishcult.com.evil.com')).toBe(false)
    expect(isAllowedConnectorHost('GOOGLE', '172.16.5.5')).toBe(false)
  })

  it('validates settings: URL optional when disabled, required when enabling', () => {
    expect(validateConnectorSettings('DISHCULT', '', false)).toEqual({ ok: true, url: null })
    expect(validateConnectorSettings('DISHCULT', '', true)).toEqual({
      ok: false,
      error: 'A SOURCE URL IS REQUIRED BEFORE ENABLING',
    })
    expect(validateConnectorSettings('DISHCULT', 'https://dishcult.com/a', true)).toEqual({
      ok: true,
      url: 'https://dishcult.com/a',
    })
    expect(validateConnectorSettings('GOOGLE', '', true, true)).toEqual({ ok: true, url: null })
    expect(validateConnectorSettings('GOOGLE', 'https://evil.example/x', true, true)).toMatchObject({
      ok: false,
    })
  })

  it('reads config URLs from object or string', () => {
    expect(connectorConfigUrl({ url: 'https://dishcult.com/a' })).toBe('https://dishcult.com/a')
    expect(connectorConfigUrl('https://dishcult.com/b')).toBe('https://dishcult.com/b')
    expect(connectorConfigUrl(null)).toBeNull()
    expect(connectorConfigUrl({})).toBeNull()
  })
})

describe('schedule and backoff', () => {
  const NOW = new Date('2026-12-21T20:00:00Z')

  it('is due only when enabled, not deleted and nextAttemptAt has passed', () => {
    expect(isConnectorDue({ isEnabled: true }, NOW)).toBe(true)
    expect(isConnectorDue({ isEnabled: true, nextAttemptAt: null }, NOW)).toBe(true)
    expect(isConnectorDue({ isEnabled: false }, NOW)).toBe(false)
    expect(isConnectorDue({ isEnabled: true, deletedAt: new Date() }, NOW)).toBe(false)
    expect(isConnectorDue({ isEnabled: true, nextAttemptAt: new Date('2026-12-21T19:59:59Z') }, NOW)).toBe(true)
    expect(isConnectorDue({ isEnabled: true, nextAttemptAt: new Date('2026-12-21T20:00:01Z') }, NOW)).toBe(false)
  })

  it('backs off 1h, 6h, 24h then caps at 3d', () => {
    expect(CONNECTOR_BACKOFF_MS.map((ms) => ms / 3_600_000)).toEqual([1, 6, 24, 72])
    expect(connectorBackoffMs(1)).toBe(3_600_000)
    expect(connectorBackoffMs(2)).toBe(6 * 3_600_000)
    expect(connectorBackoffMs(3)).toBe(24 * 3_600_000)
    expect(connectorBackoffMs(4)).toBe(72 * 3_600_000)
    expect(connectorBackoffMs(20)).toBe(72 * 3_600_000)
    expect(nextAttemptAfterFailure(2, NOW).toISOString()).toBe('2026-12-22T02:00:00.000Z')
  })

  it('schedules the next attempt at the next venue-local day start', () => {
    // 2026-12-21T20:00Z = 2026-12-22 09:00 NZDT (UTC+13)
    const next = nextAttemptAfterSuccess(NOW, 'Pacific/Auckland')
    expect(next.toISOString()).toBe('2026-12-22T11:00:00.000Z') // 2026-12-23 00:00 NZDT
    expect(nextVenueDayStart(NOW, 'Pacific/Auckland').toISOString()).toBe(
      '2026-12-22T11:00:00.000Z',
    )
  })

  it('parses Retry-After seconds and HTTP dates with a 7-day cap', () => {
    expect(parseRetryAfterMs('120', NOW)).toBe(120_000)
    expect(parseRetryAfterMs('0', NOW)).toBe(0)
    expect(parseRetryAfterMs('999999999', NOW)).toBe(CONNECTOR_RETRY_AFTER_CAP_MS)
    expect(parseRetryAfterMs('Mon, 21 Dec 2026 20:30:00 GMT', NOW)).toBe(30 * 60_000)
    expect(parseRetryAfterMs('Mon, 21 Dec 2026 19:00:00 GMT', NOW)).toBeNull()
    expect(parseRetryAfterMs('nonsense', NOW)).toBeNull()
    expect(parseRetryAfterMs(null, NOW)).toBeNull()
  })
})

describe('result labels', () => {
  it('parses stored counts and labels runs', () => {
    expect(parseConnectorResult({ fetched: 5, created: 2, skipped: 3, warnings: 1, extra: 'x' })).toEqual({
      fetched: 5,
      created: 2,
      skipped: 3,
      warnings: 1,
    })
    expect(parseConnectorResult(null)).toBeNull()
    expect(parseConnectorResult({ fetched: -1, created: 'x' })).toEqual({
      fetched: 0,
      created: 0,
      skipped: 0,
      warnings: 0,
    })
    expect(connectorResultLabel({ fetched: 5, created: 2, skipped: 3, warnings: 1 })).toBe(
      'FETCHED 5 · NEW 2 · SKIPPED 3 · WARNINGS 1',
    )
    expect(connectorResultLabel(null)).toBe('NO RUN YET')
    expect(connectorStatusLabel(null)).toBe('NEVER SYNCED')
    expect(connectorStatusLabel('SUCCESS')).toBe('SUCCESS')
  })
})
