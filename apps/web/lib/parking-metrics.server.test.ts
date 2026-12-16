import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    parkingKioskEvent: { findMany: vi.fn() },
    parkingRegistration: { findMany: vi.fn() },
    ftpClaim: { findMany: vi.fn() },
    staffParkingPlate: { count: vi.fn() },
    staffParkingPlateRequest: { count: vi.fn() },
    member: { count: vi.fn() },
    memberPlate: { count: vi.fn() },
    parkingHealthCheck: { groupBy: vi.fn(), findFirst: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { loadParkingMetrics } from './parking-metrics.server'

interface HealthRow {
  checkedAt: Date
  ok: boolean
  message: string
  source: string
  mode: string
}

interface HealthWhere {
  source?: { not?: string }
}

function healthRow(overrides: Partial<HealthRow> = {}): HealthRow {
  return {
    checkedAt: new Date('2026-12-03T05:00:00.000Z'),
    ok: true,
    message: 'CLAIM FORM READY',
    source: 'FTP_CLAIM',
    mode: 'BROWSER',
    ...overrides,
  }
}

function allowed(row: HealthRow, where: HealthWhere): boolean {
  return !where.source?.not || row.source !== where.source.not
}

/** Mock the health queries with real filtering semantics for `source.not`. */
function installHealthRows(rows: HealthRow[]) {
  prisma.parkingHealthCheck.groupBy.mockImplementation(
    async ({ where }: { where: HealthWhere }) => {
      const counts = new Map<boolean, number>()
      for (const row of rows) {
        if (!allowed(row, where)) continue
        counts.set(row.ok, (counts.get(row.ok) ?? 0) + 1)
      }
      return [...counts.entries()].map(([ok, count]) => ({
        ok,
        _count: { _all: count },
      }))
    },
  )
  prisma.parkingHealthCheck.findFirst.mockImplementation(
    async ({ where }: { where: HealthWhere }) => {
      const matching = rows
        .filter((row) => allowed(row, where))
        .sort((a, b) => b.checkedAt.getTime() - a.checkedAt.getTime())
      return matching[0] ?? null
    },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.parkingKioskEvent.findMany.mockResolvedValue([])
  prisma.parkingRegistration.findMany.mockResolvedValue([])
  prisma.ftpClaim.findMany.mockResolvedValue([])
  prisma.staffParkingPlate.count.mockResolvedValue(0)
  prisma.staffParkingPlateRequest.count.mockResolvedValue(0)
  prisma.member.count.mockResolvedValue(0)
  prisma.memberPlate.count.mockResolvedValue(0)
  installHealthRows([])
})

const TO = new Date('2026-12-04T00:00:00.000Z')

describe('loadParkingMetrics health', () => {
  it('ignores claim-pipeline rows and reports the latest real check', async () => {
    installHealthRows([
      healthRow({
        checkedAt: new Date('2026-12-03T10:00:00.000Z'),
        ok: false,
        message: 'CLAIM PIPELINE FAILED: database down',
        source: 'FTP_CLAIM_PIPELINE',
        mode: 'PIPELINE',
      }),
      healthRow({
        checkedAt: new Date('2026-12-03T05:00:00.000Z'),
        ok: true,
        message: 'CLAIM FORM READY',
      }),
    ])

    const { metrics } = await loadParkingMetrics({ venueId: 'v1', from: null, to: TO })

    // The 200+ pipeline rows a day must not inflate the card's counts...
    expect(metrics.health).toMatchObject({
      ok: 1,
      failed: 0,
      lastCheckOk: true,
      message: 'CLAIM FORM READY',
    })
    // ...or become the "last check" above the real daily BROWSER row.
    expect(metrics.health.lastCheckAt).toEqual(new Date('2026-12-03T05:00:00.000Z'))
    expect(prisma.parkingHealthCheck.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ source: { not: 'FTP_CLAIM_PIPELINE' } }),
      }),
    )
    expect(prisma.parkingHealthCheck.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ source: { not: 'FTP_CLAIM_PIPELINE' } }),
      }),
    )
  })

  it('reports a failed real check even when a newer pipeline row passes', async () => {
    installHealthRows([
      healthRow({
        checkedAt: new Date('2026-12-03T10:00:00.000Z'),
        ok: true,
        message: 'CLAIM PIPELINE OK',
        source: 'FTP_CLAIM_PIPELINE',
        mode: 'PIPELINE',
      }),
      healthRow({
        checkedAt: new Date('2026-12-03T05:00:00.000Z'),
        ok: false,
        message: 'HTTP 502',
        mode: 'BROWSER',
      }),
    ])

    const { metrics } = await loadParkingMetrics({ venueId: 'v1', from: null, to: TO })

    expect(metrics.health).toMatchObject({
      ok: 0,
      failed: 1,
      lastCheckOk: false,
      message: 'HTTP 502',
    })
  })
})
