import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    venue: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  },
}))

vi.mock('./swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./swiftpos.server')>()
  return {
    ...actual,
    fetchLookups: vi.fn(),
    fetchSwiftPosProbe: vi.fn(),
  }
})

vi.mock('./swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: vi.fn(),
}))

import { prisma } from '@hospo-ops/db'
import { fetchLookups, fetchSwiftPosProbe } from './swiftpos.server'
import { SwiftPosHttpError } from './swiftpos.server'
import { resolveSwiftPosIdentity } from './swiftpos-identity.server'
import { parseSwiftPosVersion } from './swiftpos-connection'
import {
  checkSwiftPosVenue,
  runSwiftPosHealthChecks,
  swiftPosHealthForVenue,
} from './swiftpos-health.server'
import {
  EXPIRY_SCAN_HOUR,
  PARKING_HEALTH_HOUR,
  SWIFTPOS_HEALTH_HOUR,
} from './internal-cron'

const venueMock = prisma.venue as unknown as {
  findMany: Mock
  findUnique: Mock
  update: Mock
}
const lookupsMock = vi.mocked(fetchLookups)
const probeMock = vi.mocked(fetchSwiftPosProbe)
const identityMock = vi.mocked(resolveSwiftPosIdentity)

// 2026-11-12 16:00 UTC = 2026-11-13 05:00 NZDT — after every daily job.
const NOW = new Date('2026-11-12T16:00:00Z')

const OK_IDENTITY = parseSwiftPosVersion({
  service: 'SwiftDOSNet',
  apiVersion: '1',
  authMode: 'none',
})

function venueRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'v1',
    swiftPosBaseUrl: 'http://swift-v1:5080',
    timezone: 'Pacific/Auckland',
    swiftPosLastCheckAt: null,
    swiftPosLastCheckOk: null,
    swiftPosLastCheck: null,
    ...overrides,
  }
}

const LOOKUPS = {
  locations: [{}, {}, {}],
  terminals: Array.from({ length: 12 }, () => ({})),
  clerks: Array.from({ length: 63 }, () => ({})),
}

beforeEach(() => {
  vi.clearAllMocks()
  venueMock.findMany.mockResolvedValue([])
  venueMock.findUnique.mockResolvedValue(null)
  venueMock.update.mockResolvedValue({ id: 'v1' })
  lookupsMock.mockResolvedValue(LOOKUPS)
  // The local 4-day-old SwiftDOSNet build answers neither optional endpoint.
  probeMock.mockResolvedValue({ httpStatus: 404, body: null })
  identityMock.mockResolvedValue(OK_IDENTITY)
})

describe('daily check order', () => {
  it('runs at 04:00, between the expiry scan and parking health', () => {
    expect(SWIFTPOS_HEALTH_HOUR).toBe(4)
    expect(SWIFTPOS_HEALTH_HOUR).toBeGreaterThan(EXPIRY_SCAN_HOUR)
    expect(SWIFTPOS_HEALTH_HOUR).toBeLessThan(PARKING_HEALTH_HOUR)
  })
})

describe('runSwiftPosHealthChecks', () => {
  it('does no network calls when no venue has a SwiftDOSNet URL', async () => {
    const rows = await runSwiftPosHealthChecks({ now: NOW })

    expect(rows).toEqual([])
    expect(venueMock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isActive: true, isDemo: false, deletedAt: null }),
      }),
    )
    expect(identityMock).not.toHaveBeenCalled()
    expect(lookupsMock).not.toHaveBeenCalled()
    expect(probeMock).not.toHaveBeenCalled()
  })

  it('skips a venue already checked earlier the same venue-local day', async () => {
    // 2026-11-12 14:00 UTC = 03:00 NZDT on the same local date as NOW.
    venueMock.findMany.mockResolvedValue([
      venueRow({ swiftPosLastCheckAt: new Date('2026-11-12T14:00:00Z') }),
    ])

    const rows = await runSwiftPosHealthChecks({ now: NOW })

    expect(rows).toEqual([{ venueId: 'v1', skipped: 'ALREADY CHECKED TODAY' }])
    expect(identityMock).not.toHaveBeenCalled()
    expect(lookupsMock).not.toHaveBeenCalled()
  })

  it('checks a venue whose last check was the previous local day', async () => {
    venueMock.findMany.mockResolvedValue([
      venueRow({ swiftPosLastCheckAt: new Date('2026-11-11T16:00:00Z') }),
    ])

    const rows = await runSwiftPosHealthChecks({ now: NOW })

    expect(rows).toHaveLength(1)
    expect(rows[0].result?.ok).toBe(true)
    expect(rows[0].result?.snapshot.counts).toEqual({ locations: 3, terminals: 12, clerks: 63 })
    expect(venueMock.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'v1' } }),
    )
  })

  it('checks every configured venue when forced', async () => {
    venueMock.findMany.mockResolvedValue([
      venueRow({ id: 'v1', swiftPosLastCheckAt: new Date('2026-11-12T14:00:00Z') }),
      venueRow({ id: 'v2', swiftPosBaseUrl: 'http://swift-v2:5080' }),
    ])

    const rows = await runSwiftPosHealthChecks({ now: NOW, force: true })

    expect(rows.map((r) => r.result?.venueId)).toEqual(['v1', 'v2'])
  })

  it('continues after one venue throws and records a failed row', async () => {
    venueMock.findMany.mockResolvedValue([
      venueRow({ id: 'v1' }),
      venueRow({ id: 'v2', swiftPosBaseUrl: 'http://swift-v2:5080' }),
    ])
    // v1's cache write blows up; v2 must still be checked.
    venueMock.update.mockImplementation(({ where }: { where: { id: string } }) =>
      where.id === 'v1' ? Promise.reject(new Error('db write failed')) : Promise.resolve({ id: 'v2' }),
    )

    const rows = await runSwiftPosHealthChecks({ now: NOW })

    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ venueId: 'v1', error: 'db write failed' })
    expect(rows[0].result).toBeUndefined()
    expect(rows[1]).toMatchObject({ venueId: 'v2', result: { ok: true } })
  })
})

describe('checkSwiftPosVenue', () => {
  it('caches a successful check with the health detail', async () => {
    probeMock.mockImplementation((_base, path) =>
      Promise.resolve(
        path === '/api/health'
          ? { httpStatus: 200, body: { lastSyncAt: '2026-11-12T15:56:00Z' } }
          : { httpStatus: 404, body: null },
      ),
    )

    const result = await checkSwiftPosVenue(venueRow(), { now: NOW })

    expect(result.httpStatus).toBe(200)
    expect(result.ok).toBe(true)
    expect(result.snapshot).toMatchObject({
      ok: true,
      identity: { status: 'OK' },
      counts: { locations: 3, terminals: 12, clerks: 63 },
      health: { source: 'HEALTH', available: true, lastSyncAt: '2026-11-12T15:56:00Z' },
    })
    expect(result.snapshot.health.message).toBe('HEALTH: OK — WAREHOUSE SYNCED 4 MIN AGO')
    expect(venueMock.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'v1' },
        data: expect.objectContaining({ swiftPosLastCheckOk: true }),
      }),
    )
  })

  it('falls back to /api/status when /api/health is missing', async () => {
    probeMock.mockImplementation((_base, path) =>
      Promise.resolve(
        path === '/api/health'
          ? { httpStatus: 404, body: null }
          : { httpStatus: 200, body: { lastSyncAt: '2026-11-12T15:56:00Z' } },
      ),
    )

    const result = await checkSwiftPosVenue(venueRow(), { now: NOW })

    expect(result.snapshot.health).toMatchObject({ source: 'STATUS', available: true })
    expect(result.snapshot.health.message).toContain('STATUS FALLBACK')
  })

  it('records HEALTH: NOT AVAILABLE when both endpoints 404 (the current vendor build)', async () => {
    const result = await checkSwiftPosVenue(venueRow(), { now: NOW })

    expect(result.ok).toBe(true)
    expect(result.snapshot.health).toMatchObject({ source: 'NONE', available: false })
    expect(result.snapshot.health.message).toBe('HEALTH: NOT AVAILABLE')
    expect(result.snapshot.timeclockPath).toBeNull()
  })

  it('stores the timeclock path diagnostic on the snapshot without changing ok', async () => {
    probeMock.mockImplementation((_base, path) =>
      Promise.resolve(
        path === '/api/auth?path=%2Fapi%2Ftimeclock'
          ? { httpStatus: 200, body: { path: '/api/timeclock', pathDecision: 'Pass' } }
          : { httpStatus: 404, body: null },
      ),
    )

    const result = await checkSwiftPosVenue(venueRow(), { now: NOW })

    expect(result.ok).toBe(true)
    expect(result.httpStatus).toBe(200)
    expect(result.snapshot.identity.status).toBe('OK')
    expect(result.snapshot.timeclockPath).toEqual({
      path: '/api/timeclock',
      pathDecision: 'PASS',
    })
  })

  it('stores null for a malformed diagnostic body and keeps the check ok', async () => {
    probeMock.mockImplementation((_base, path) =>
      Promise.resolve(
        path === '/api/auth?path=%2Fapi%2Ftimeclock'
          ? { httpStatus: 200, body: { path: '/api/timeclock', pathDecision: 'WHATEVER' } }
          : { httpStatus: 404, body: null },
      ),
    )

    const result = await checkSwiftPosVenue(venueRow(), { now: NOW })

    expect(result.ok).toBe(true)
    expect(result.snapshot.timeclockPath).toBeNull()
  })

  it('keeps the check ok when the diagnostic probe fails or is absent', async () => {
    probeMock.mockImplementation((_base, path) => {
      if (path === '/api/auth?path=%2Fapi%2Ftimeclock') {
        return Promise.resolve({ httpStatus: 500, body: null })
      }
      if (path === '/api/health') {
        return Promise.resolve({
          httpStatus: 200,
          body: { ok: true, sources: [{ name: 'tabletracking', state: 'fresh' }] },
        })
      }
      return Promise.resolve({ httpStatus: 404, body: null })
    })

    const result = await checkSwiftPosVenue(venueRow(), { now: NOW })

    expect(result.ok).toBe(true)
    expect(result.snapshot.identity.status).toBe('OK')
    expect(result.snapshot.health).toMatchObject({ source: 'HEALTH', ok: true, degraded: false })
    expect(result.snapshot.timeclockPath).toBeNull()
  })

  it('fails closed on an identity mismatch without calling lookups', async () => {
    identityMock.mockResolvedValue(
      parseSwiftPosVersion({ service: 'OtherPOS', apiVersion: '1', authMode: 'none' }),
    )

    const result = await checkSwiftPosVenue(venueRow(), { now: NOW })

    expect(result.httpStatus).toBe(409)
    expect(result.error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(lookupsMock).not.toHaveBeenCalled()
    expect(probeMock).not.toHaveBeenCalled()
    expect(venueMock.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ swiftPosLastCheckOk: false }) }),
    )
  })

  it('caches a lookup failure as not connected (502)', async () => {
    lookupsMock.mockRejectedValue(new Error('SwiftDOSnet returned 503 — SQL is down'))

    const result = await checkSwiftPosVenue(venueRow(), { now: NOW })

    expect(result.httpStatus).toBe(502)
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/COULD NOT REACH SWIFTDOSNET.*SQL is down/)
    expect(result.authFailed).toBe(false)
    expect(result.snapshot.health.message).toBe('HEALTH: NOT AVAILABLE')
    expect(venueMock.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ swiftPosLastCheckOk: false }) }),
    )
  })

  it('names an auth failure instead of a reachability failure', async () => {
    lookupsMock.mockRejectedValue(new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'))

    const result = await checkSwiftPosVenue(venueRow(), { now: NOW })

    expect(result.httpStatus).toBe(502)
    expect(result.authFailed).toBe(true)
    expect(result.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(result.snapshot.ok).toBe(false)
    expect(result.snapshot.message).toBe('NOT CONNECTED — AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
  })

  it('fails cleanly for a whitespace-only URL without building a connection', async () => {
    const result = await checkSwiftPosVenue(venueRow({ swiftPosBaseUrl: '   ' }), { now: NOW })

    expect(result.httpStatus).toBe(502)
    expect(result.ok).toBe(false)
    expect(result.authFailed).toBe(false)
    expect(result.error).toBe('COULD NOT REACH SWIFTDOSNET — URL NOT CONFIGURED')
    expect(result.snapshot.message).toBe(
      'NOT CONNECTED — COULD NOT REACH SWIFTDOSNET — URL NOT CONFIGURED',
    )
    expect(identityMock).not.toHaveBeenCalled()
    expect(lookupsMock).not.toHaveBeenCalled()
    expect(venueMock.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ swiftPosLastCheckOk: false }) }),
    )
  })

  it('probes /api/health, /api/status?limit=1 then the timeclock path diagnostic — never /api/diagnostics', async () => {
    await checkSwiftPosVenue(venueRow(), { now: NOW })

    const paths = probeMock.mock.calls.map((call) => call[1])
    expect(paths).toEqual([
      '/api/health',
      '/api/status?limit=1',
      '/api/auth?path=%2Fapi%2Ftimeclock',
    ])
    expect(paths).not.toContain('/api/diagnostics')
  })
})

describe('swiftPosHealthForVenue', () => {
  it('is null (never a warning) when the venue has no SwiftDOSNet URL', async () => {
    venueMock.findUnique.mockResolvedValue({ ...venueRow(), swiftPosBaseUrl: null })
    expect(await swiftPosHealthForVenue('v1', NOW)).toBeNull()
  })

  it('is null when the venue does not exist', async () => {
    expect(await swiftPosHealthForVenue('missing', NOW)).toBeNull()
  })

  it('reports a stale check as not ok (dashboard ATTENTION)', async () => {
    venueMock.findUnique.mockResolvedValue(
      venueRow({
        swiftPosLastCheckAt: new Date('2026-11-10T16:00:00Z'),
        swiftPosLastCheckOk: true,
        swiftPosLastCheck: { message: 'CONNECTED' },
      }),
    )

    const state = await swiftPosHealthForVenue('v1', NOW)
    expect(state).toMatchObject({ ok: false, stale: true })
    expect(state?.message).toMatch(/LAST CHECK WAS/)
  })

  it('reports the cached failure message when the last check failed', async () => {
    venueMock.findUnique.mockResolvedValue(
      venueRow({
        swiftPosLastCheckAt: new Date('2026-11-12T14:00:00Z'),
        swiftPosLastCheckOk: false,
        swiftPosLastCheck: { message: 'NOT CONNECTED — connection refused' },
      }),
    )

    expect(await swiftPosHealthForVenue('v1', NOW)).toEqual({
      ok: false,
      stale: false,
      message: 'NOT CONNECTED — connection refused',
    })
  })

  it('reports a fresh successful check as ok', async () => {
    venueMock.findUnique.mockResolvedValue(
      venueRow({
        swiftPosLastCheckAt: new Date('2026-11-12T14:00:00Z'),
        swiftPosLastCheckOk: true,
        swiftPosLastCheck: { message: 'CONNECTED — SWIFTDOSNET — API 1 — AUTH NONE' },
      }),
    )

    expect(await swiftPosHealthForVenue('v1', NOW)).toMatchObject({ ok: true, stale: false })
  })
})
