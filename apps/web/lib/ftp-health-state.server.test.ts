import { beforeEach, describe, expect, it, vi } from 'vitest'

const { typeFindMany, venueFindUnique, healthFindFirst } = vi.hoisted(() => ({
  typeFindMany: vi.fn(),
  venueFindUnique: vi.fn(),
  healthFindFirst: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    ftpParkingType: { findMany: typeFindMany },
    venue: { findUnique: venueFindUnique },
    parkingHealthCheck: { findFirst: healthFindFirst },
  },
}))

import {
  PUBLIC_FTP_HEALTH_FAILURE_MESSAGE,
  combinePipelineState,
  ftpHealthForVenue,
  worstFtpHealth,
} from './ftp-health-state.server'

const NOW = new Date('2026-12-03T10:00:00.000Z') // 23:00 NZDT

function type(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    venueId: 'v1',
    name: 'RAYC',
    lastCheckAt: new Date('2026-12-03T09:00:00.000Z'),
    lastCheckOk: true,
    lastCheckMessage: 'CLAIM FORM READY',
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  venueFindUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  healthFindFirst.mockResolvedValue(null)
})

describe('ftpHealthForVenue', () => {
  it('reports the daily check when no pipeline probe has run yet', async () => {
    typeFindMany.mockResolvedValue([type()])

    const [state] = await ftpHealthForVenue('v1', NOW)

    expect(state).toMatchObject({
      typeId: 't1',
      name: 'RAYC',
      ok: true,
      stale: false,
      message: 'CLAIM FORM READY',
    })
    expect(healthFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          source: 'FTP_CLAIM_PIPELINE',
          typeId: 't1',
        }),
      }),
    )
  })

  it('lets a failing claim-pipeline probe override a green daily check', async () => {
    typeFindMany.mockResolvedValue([type()])
    healthFindFirst.mockResolvedValue({
      checkedAt: new Date('2026-12-03T09:55:00.000Z'),
      ok: false,
      message: 'CLAIM PIPELINE FAILED: database down',
    })

    const [state] = await ftpHealthForVenue('v1', NOW)

    expect(state.ok).toBe(false)
    expect(state.message).toBe('CLAIM PIPELINE FAILED: database down')
  })

  it('masks raw DB error text for a public caller', async () => {
    typeFindMany.mockResolvedValue([type()])
    healthFindFirst.mockResolvedValue({
      checkedAt: new Date('2026-12-03T09:55:00.000Z'),
      ok: false,
      message:
        "CLAIM PIPELINE FAILED: Can't reach database server at db.internal:5432 — SELECT pg_advisory_xact_lock",
    })

    const states = await ftpHealthForVenue('v1', NOW, { publicView: true })

    expect(states[0]).toMatchObject({
      ok: false,
      message: PUBLIC_FTP_HEALTH_FAILURE_MESSAGE,
    })
    const serialised = JSON.stringify(states)
    expect(serialised).not.toContain('db.internal')
    expect(serialised).not.toContain('5432')
    expect(serialised).not.toContain('pg_advisory_xact_lock')
  })

  it('keeps the detailed DB error for the admin view', async () => {
    typeFindMany.mockResolvedValue([type()])
    healthFindFirst.mockResolvedValue({
      checkedAt: new Date('2026-12-03T09:55:00.000Z'),
      ok: false,
      message: 'CLAIM PIPELINE FAILED: database down',
    })

    const [state] = await ftpHealthForVenue('v1', NOW)

    expect(state.message).toBe('CLAIM PIPELINE FAILED: database down')
  })

  it('still alarms when an old pipeline row passed but the daily check is fresh', async () => {
    typeFindMany.mockResolvedValue([type()]) // daily check from an hour ago, OK
    healthFindFirst.mockResolvedValue({
      checkedAt: new Date(NOW.getTime() - 40 * 60 * 60 * 1000),
      ok: true,
      message: 'CLAIM PIPELINE OK',
    })

    const [state] = await ftpHealthForVenue('v1', NOW)

    expect(state.ok).toBe(false)
    expect(state.stale).toBe(true)
    expect(state.message).toMatch(/LAST CHECK WAS \d+H AGO/)
  })

  it('keeps a failing daily check when the pipeline probe passes', async () => {
    typeFindMany.mockResolvedValue([type({ lastCheckOk: false, lastCheckMessage: 'NO FORM' })])
    healthFindFirst.mockResolvedValue({
      checkedAt: new Date('2026-12-03T09:55:00.000Z'),
      ok: true,
      message: 'CLAIM PIPELINE OK',
    })

    const [state] = await ftpHealthForVenue('v1', NOW)

    expect(state.ok).toBe(false)
    expect(state.message).toBe('NO FORM')
  })

  it('marks a check from another venue-local day as stale', async () => {
    typeFindMany.mockResolvedValue([
      type({ lastCheckAt: new Date('2026-12-02T08:00:00.000Z') }),
    ])

    const [state] = await ftpHealthForVenue('v1', NOW)

    expect(state.stale).toBe(true)
  })

  it('returns no states and skips the pipeline query when the venue has no types', async () => {
    typeFindMany.mockResolvedValue([])

    await expect(ftpHealthForVenue('v1', NOW)).resolves.toEqual([])
    expect(healthFindFirst).not.toHaveBeenCalled()
  })
})

describe('combinePipelineState', () => {
  it('prefers a failing pipeline message over a passing daily state', () => {
    expect(
      combinePipelineState(
        { ok: true, stale: false, message: 'CLAIM FORM READY' },
        { ok: false, stale: false, message: 'CLAIM PIPELINE: FAILED' },
      ),
    ).toEqual({ ok: false, stale: false, message: 'CLAIM PIPELINE: FAILED' })
  })

  it('keeps the daily state when the pipeline passes or is missing', () => {
    const daily = { ok: true, stale: false, message: 'CLAIM FORM READY' }
    expect(combinePipelineState(daily, null)).toBe(daily)
    expect(
      combinePipelineState(daily, {
        ok: true,
        stale: false,
        message: 'CLAIM PIPELINE OK',
      }),
    ).toBe(daily)
  })

  it('alarms on a stale pipeline state even when its last run passed', () => {
    expect(
      combinePipelineState(
        { ok: true, stale: false, message: 'CLAIM FORM READY' },
        { ok: false, stale: true, message: 'LAST CHECK WAS 40H AGO' },
      ),
    ).toEqual({ ok: false, stale: true, message: 'LAST CHECK WAS 40H AGO' })
  })
})

describe('worstFtpHealth', () => {
  it('returns the failing type, else the first', () => {
    const ok = { ok: true, stale: false, message: 'OK', typeId: 't1', name: 'A', lastCheckAt: null }
    const failed = { ok: false, stale: false, message: 'BAD', typeId: 't2', name: 'B', lastCheckAt: null }
    expect(worstFtpHealth([ok, failed])).toBe(failed)
    expect(worstFtpHealth([ok])).toBe(ok)
    expect(worstFtpHealth([])).toBeNull()
  })
})
