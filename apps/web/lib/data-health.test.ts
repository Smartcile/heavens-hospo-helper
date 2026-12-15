import { describe, it, expect } from 'vitest'
import {
  COMPLETENESS_STALE_MINUTES,
  dataHealthView,
  describeCompleteness,
  formatVenueClock,
  parseCachedHealth,
} from './data-health'

const NOW = new Date('2026-11-12T16:00:00Z')

function snapshotRaw(overrides: Record<string, unknown> = {}) {
  return {
    checkedAt: '2026-11-12T15:55:00Z',
    ok: true,
    identity: { status: 'OK', service: 'SwiftDOSNet', apiVersion: '1', authMode: 'token' },
    health: {
      source: 'HEALTH',
      available: true,
      ok: true,
      degraded: false,
      unreadable: false,
      lastSyncAt: '2026-11-12T15:56:00Z',
      sources: [
        {
          name: 'raw',
          state: 'fresh',
          expected: true,
          lastError: 'SECRET VENDOR DETAIL',
          lastSuccess: { finishedAt: '2026-11-12T15:56:00Z' },
        },
        {
          name: 'tabletracking',
          state: 'running',
          expected: true,
          watchdog: 'IGNORED',
          watermarkAt: '2026-11-12T15:57:00Z',
        },
      ],
    },
    ...overrides,
  }
}

describe('formatVenueClock', () => {
  it('formats HH:mm in the venue timezone', () => {
    expect(formatVenueClock('2026-12-15T08:05:00Z', 'Pacific/Auckland')).toBe('21:05')
    expect(formatVenueClock('2026-12-15T08:05:00Z', 'UTC')).toBe('08:05')
    expect(formatVenueClock(new Date('2026-12-15T23:59:00Z'), 'UTC')).toBe('23:59')
  })

  it('returns a dash for missing/invalid input', () => {
    expect(formatVenueClock(null, 'UTC')).toBe('—')
    expect(formatVenueClock('not a date', 'UTC')).toBe('—')
  })
})

describe('parseCachedHealth', () => {
  it('is defensive about junk and missing fields', () => {
    for (const raw of [null, undefined, 'nope', [], 42]) {
      const parsed = parseCachedHealth(raw)
      expect(parsed.lastCheckAt).toBeNull()
      expect(parsed.lastCheckOk).toBeNull()
      expect(parsed.identityStatus).toBeNull()
      expect(parsed.healthSource).toBeNull()
      expect(parsed.sources).toEqual([])
    }
  })

  it('reads the Venue columns and per-source rows, never copying vendor lastError', () => {
    const parsed = parseCachedHealth(snapshotRaw(), {
      lastCheckAt: new Date('2026-11-12T15:55:00Z'),
      lastCheckOk: true,
    })
    expect(parsed.lastCheckAt).toBe('2026-11-12T15:55:00.000Z')
    expect(parsed.lastCheckOk).toBe(true)
    expect(parsed.identityStatus).toBe('OK')
    expect(parsed.healthSource).toBe('HEALTH')
    expect(parsed.healthOk).toBe(true)
    expect(parsed.lastSyncAt).toBe('2026-11-12T15:56:00Z')
    expect(parsed.sources).toEqual([
      {
        name: 'raw',
        state: 'fresh',
        expected: true,
        watermarkAt: null,
        finishedAt: '2026-11-12T15:56:00Z',
        lastSuccessAt: '2026-11-12T15:56:00Z',
      },
      {
        name: 'tabletracking',
        state: 'running',
        expected: true,
        watermarkAt: '2026-11-12T15:57:00Z',
        finishedAt: null,
        lastSuccessAt: '2026-11-12T15:57:00Z',
      },
    ])
    expect(JSON.stringify(parsed)).not.toContain('SECRET VENDOR DETAIL')
    expect(JSON.stringify(parsed)).not.toContain('lastError')
  })

  it('reads the exact #312 SwiftPosHealthSourceSummary shape (sanitised, hasError)', () => {
    const parsed = parseCachedHealth({
      checkedAt: '2026-12-15T11:59:00Z',
      identity: { status: 'OK' },
      health: {
        source: 'HEALTH',
        available: true,
        ok: true,
        sources: [
          {
            name: 'raw',
            state: 'fresh',
            expected: true,
            watermarkAt: '2026-12-15T11:55:00Z',
            finishedAt: '2026-12-15T11:54:00Z',
            lastSuccess: { finishedAt: '2026-12-15T11:54:00Z' },
            hasError: false,
          },
          {
            name: 'tabletracking',
            state: 'unknown',
            expected: true,
            watermarkAt: null,
            finishedAt: null,
            lastSuccess: null,
            hasError: true,
          },
        ],
      },
    })
    expect(parsed.sources).toEqual([
      {
        name: 'raw',
        state: 'fresh',
        expected: true,
        watermarkAt: '2026-12-15T11:55:00Z',
        finishedAt: '2026-12-15T11:54:00Z',
        lastSuccessAt: '2026-12-15T11:54:00Z',
      },
      {
        name: 'tabletracking',
        state: 'unknown',
        expected: true,
        watermarkAt: null,
        finishedAt: null,
        lastSuccessAt: null,
      },
    ])
    expect(JSON.stringify(parsed)).not.toContain('hasError')
  })

  it('reads PascalCase health fields and disabled sources', () => {
    const parsed = parseCachedHealth({
      CheckedAt: '2026-11-12T15:00:00Z',
      Identity: { Status: 'MISSING' },
      Health: {
        Source: 'STATUS',
        Available: true,
        Sources: [{ Name: 'raw', State: 'disabled' }],
      },
    })
    expect(parsed.lastCheckAt).toBe('2026-11-12T15:00:00Z')
    expect(parsed.identityStatus).toBe('MISSING')
    expect(parsed.healthSource).toBe('STATUS')
    expect(parsed.healthAvailable).toBe(true)
    expect(parsed.sources).toHaveLength(1)
    expect(parsed.sources[0].expected).toBe(false)
  })
})

describe('dataHealthView', () => {
  function viewFrom(raw: Record<string, unknown>, extras: Record<string, unknown> = {}) {
    return dataHealthView({
      snapshot: parseCachedHealth(raw, {
        lastCheckAt: (extras.lastCheckAt as string | undefined) ?? (raw.checkedAt as string),
        lastCheckOk: (raw.ok as boolean | undefined) ?? null,
      }),
      authMode: 'TOKEN',
      authConfigured: true,
      now: NOW,
      timezone: 'UTC',
      ...extras,
    })
  }

  it('renders a fresh configured venue with source ages', () => {
    const view = viewFrom(snapshotRaw())
    expect(view).toMatchObject({
      configured: true,
      tone: 'OK',
      identityStatus: 'OK',
      authMode: 'TOKEN',
      authConfigured: true,
      lastCheckAge: '5 MIN AGO',
      lastCheckClock: '15:55',
      stale: false,
      failed: false,
      neverChecked: false,
      source: 'HEALTH',
      warehouseAge: '4 MIN AGO',
      degraded: false,
      unreadable: false,
      warnings: [],
    })
    expect(view.sources).toEqual([
      { name: 'RAW', state: 'FRESH', expected: true, ageLabel: '4 MIN AGO' },
      { name: 'TABLETRACKING', state: 'RUNNING', expected: true, ageLabel: '3 MIN AGO' },
    ])
  })

  it('flags a stale check (>36h) as a warning', () => {
    const view = viewFrom(snapshotRaw({ checkedAt: '2026-11-10T16:00:00Z' }), {
      lastCheckAt: '2026-11-10T16:00:00Z',
    })
    expect(view.tone).toBe('WARN')
    expect(view.stale).toBe(true)
    expect(view.warnings).toContain('LAST CHECK IS STALE — 2 DAYS AGO')
  })

  it('flags a configured venue that has never been checked', () => {
    const view = dataHealthView({
      snapshot: parseCachedHealth(null, { lastCheckAt: null, lastCheckOk: null }),
      authMode: 'NONE',
      authConfigured: false,
      now: NOW,
      timezone: 'UTC',
    })
    expect(view.tone).toBe('WARN')
    expect(view.neverChecked).toBe(true)
    expect(view.stale).toBe(true)
    expect(view.lastCheckAge).toBeNull()
    expect(view.warnings).toContain('NO CHECK HAS RUN YET — RUN TEST CONNECTION')
  })

  it('flags a failed last check as DANGER', () => {
    const view = dataHealthView({
      snapshot: parseCachedHealth(snapshotRaw({ ok: false }), {
        lastCheckAt: '2026-11-12T15:55:00Z',
        lastCheckOk: false,
      }),
      authMode: 'TOKEN',
      authConfigured: true,
      now: NOW,
      timezone: 'UTC',
    })
    expect(view.tone).toBe('DANGER')
    expect(view.failed).toBe(true)
    expect(view.warnings).toContain('LAST CHECK FAILED — RUN TEST CONNECTION')
  })

  it('flags an identity failure and all-unreadable health as DANGER', () => {
    const view = viewFrom(
      snapshotRaw({
        identity: { status: 'MISMATCH' },
        health: {
          source: 'HEALTH',
          available: true,
          ok: false,
          degraded: true,
          unreadable: true,
          sources: [{ name: 'raw', state: 'unknown', lastError: 'db down' }],
        },
      }),
    )
    expect(view.tone).toBe('DANGER')
    expect(view.unreadable).toBe(true)
    expect(view.failed).toBe(true)
    expect(view.warnings).toContain('IDENTITY MISMATCH — CHECK SETTINGS')
    expect(view.warnings).toContain('HEALTH UNAVAILABLE — ALL SOURCES UNREADABLE')
  })

  it('keeps legacy snapshots without health.sources valid', () => {
    const view = viewFrom({
      checkedAt: '2026-11-12T15:55:00Z',
      ok: true,
      identity: { status: 'OK' },
      health: { source: 'NONE', available: false, message: 'HEALTH: NOT AVAILABLE' },
    })
    expect(view.tone).toBe('OK')
    expect(view.source).toBe('NONE')
    expect(view.sources).toEqual([])
  })

  it('reports configured=false for a null snapshot', () => {
    const view = dataHealthView({
      snapshot: null,
      authMode: null,
      authConfigured: false,
      now: NOW,
      timezone: 'UTC',
    })
    expect(view.configured).toBe(false)
    expect(view.sources).toEqual([])
  })
})

describe('describeCompleteness', () => {
  const now = new Date('2026-12-15T09:30:00Z')

  it('lists PARTIAL, TRUNCATED and LAST UPDATED labels', () => {
    const view = describeCompleteness(
      {
        partial: true,
        truncated: true,
        lastUpdatedAt: '2026-12-15T09:25:00Z',
        timezone: 'UTC',
      },
      now,
    )
    expect(view.labels).toEqual(['PARTIAL', 'TRUNCATED', 'LAST UPDATED 09:25'])
    expect(view.stale).toBe(false)
    expect(view.text).toBe('PARTIAL · TRUNCATED · LAST UPDATED 09:25')
  })

  it('shows COMPLETE only when neither partial nor truncated', () => {
    expect(describeCompleteness({ complete: true }, now).labels).toEqual(['COMPLETE'])
    expect(describeCompleteness({ complete: true, partial: true }, now).labels).toEqual([
      'PARTIAL',
    ])
  })

  it('flags MAY BE STALE when the update is older than the threshold', () => {
    const old = new Date(now.getTime() - (COMPLETENESS_STALE_MINUTES + 1) * 60_000).toISOString()
    const view = describeCompleteness({ lastUpdatedAt: old, timezone: 'UTC' }, now)
    expect(view.stale).toBe(true)
    expect(view.labels).toContain('MAY BE STALE')
  })
})
