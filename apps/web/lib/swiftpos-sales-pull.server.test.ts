import { beforeEach, describe, expect, it, vi } from 'vitest'

interface RunRow {
  id: string
  venueId: string
  tradingDay: Date
  status: string
  attempts: number
  startedAt: Date
  finishedAt: Date | null
  durationMs: number | null
  calls: number | null
  complete: boolean
  partial: boolean
  truncated: boolean
  warnings: string[]
  error: string | null
  triggeredBy: string
  triggeredById: string | null
  report: unknown
  deletedAt: Date | null
}

const mocks = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn(), findMany: vi.fn() },
    swiftPosSalesRun: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  runSwiftPosSalesReport: vi.fn(),
  buildSalesReportPayload: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma, Prisma: { DbNull: null } }))
vi.mock('./swiftpos-sales.server', () => ({
  runSwiftPosSalesReport: mocks.runSwiftPosSalesReport,
  buildSalesReportPayload: mocks.buildSalesReportPayload,
}))

import {
  backfillVenueSalesPull,
  loadSwiftPosSalesRuns,
  runScheduledSalesPulls,
  runVenueSalesPull,
  swiftPosSalesHealthForVenue,
} from './swiftpos-sales-pull.server'

const NOW = new Date('2026-12-15T17:05:00Z') // 06:05 on the 16th in Pacific/Auckland
const LAST_COMPLETED = '2026-12-15'

const VENUE = {
  id: 'v1',
  name: 'VENUE',
  timezone: 'Pacific/Auckland',
  swiftPosBaseUrl: 'http://swift:5080',
  swiftPosAuthMode: 'NONE',
  swiftPosAuthToken: null,
  swiftPosLastCheck: null,
  swiftPosTradingDayStart: '06:00',
  swiftPosSalesPullTime: '06:05',
}

let store: Map<string, RunRow>
let nextId: number

function keyOf(venueId: string, tradingDay: Date): string {
  return `${venueId}|${tradingDay.toISOString().slice(0, 10)}`
}

function dayDate(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

function seedRun(
  overrides: Omit<Partial<RunRow>, 'tradingDay'> & { venueId?: string; tradingDay?: string } = {},
): RunRow {
  const { venueId: venueOverride, tradingDay: dayOverride, ...rest } = overrides
  const venueId = venueOverride ?? 'v1'
  const tradingDay = dayDate(dayOverride ?? LAST_COMPLETED)
  const row: RunRow = {
    id: `seed-${nextId++}`,
    venueId,
    tradingDay,
    status: 'COMPLETE',
    attempts: 1,
    startedAt: new Date(NOW.getTime() - 60_000),
    finishedAt: new Date(NOW.getTime() - 59_000),
    durationMs: 100,
    calls: 1,
    complete: true,
    partial: false,
    truncated: false,
    warnings: [],
    error: null,
    triggeredBy: 'CRON',
    triggeredById: null,
    report: null,
    deletedAt: null,
    ...rest,
  }
  store.set(keyOf(venueId, row.tradingDay), row)
  return row
}

function matchWhere(row: RunRow, where: Record<string, unknown>): boolean {
  if (where.id !== undefined && row.id !== where.id) return false
  if (where.venueId !== undefined && row.venueId !== where.venueId) return false
  if (where.deletedAt !== undefined) {
    if (where.deletedAt === null) {
      if (row.deletedAt !== null) return false
    } else if (typeof where.deletedAt === 'object' && where.deletedAt !== null) {
      const cond = where.deletedAt as { not?: unknown }
      if ('not' in cond && cond.not === null && row.deletedAt === null) return false
    }
  }
  if (where.status !== undefined) {
    if (typeof where.status === 'string') {
      if (row.status !== where.status) return false
    } else if (where.status && typeof where.status === 'object' && 'in' in where.status) {
      const list = (where.status as { in: string[] }).in
      if (!list.includes(row.status)) return false
    }
  }
  if (where.startedAt && typeof where.startedAt === 'object' && 'lt' in where.startedAt) {
    const lt = (where.startedAt as { lt: Date }).lt
    if (!(row.startedAt.getTime() < new Date(lt).getTime())) return false
  }
  if (where.attempts && typeof where.attempts === 'object') {
    const cond = where.attempts as { lt?: number; gte?: number }
    if (cond.lt !== undefined && !(row.attempts < cond.lt)) return false
    if (cond.gte !== undefined && !(row.attempts >= cond.gte)) return false
  }
  if (where.tradingDay && typeof where.tradingDay === 'object') {
    const cond = where.tradingDay as { gte?: Date; lte?: Date }
    const time = row.tradingDay.getTime()
    if (cond.gte && time < new Date(cond.gte).getTime()) return false
    if (cond.lte && time > new Date(cond.lte).getTime()) return false
  }
  return true
}

function applyData(row: RunRow, data: Record<string, unknown>): void {
  const target = row as unknown as Record<string, unknown>
  for (const [key, value] of Object.entries(data)) {
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !(value instanceof Date) &&
      'increment' in value
    ) {
      const inc = (value as { increment: number }).increment
      target[key] = Number(target[key] ?? 0) + inc
    } else {
      target[key] = value
    }
  }
}

function okCombined(overrides: Record<string, unknown> = {}) {
  return {
    calls: 1,
    partial: false,
    truncated: false,
    complete: true,
    sales: [],
    groups: [],
    ...overrides,
  }
}

function okReport(overrides: { combined?: Record<string, unknown>; durationMs?: number } = {}) {
  return {
    ok: true as const,
    venue: VENUE,
    results: [],
    combined: okCombined(overrides.combined),
    durationMs: overrides.durationMs ?? 12,
  }
}

function payloadFor(
  args: { from: string; to: string },
  overrides: Record<string, unknown> = {},
) {
  return {
    from: args.from,
    to: args.to,
    fetchedAt: '2026-12-15T17:05:00.000Z',
    products: 0,
    mapped: 0,
    totalQty: 0,
    matchedQty: 0,
    matched: [],
    unmatched: [],
    duplicates: [],
    ambiguous: [],
    filter: { locations: [], terminals: [] },
    calls: 1,
    durationMs: 12,
    partial: false,
    truncated: false,
    complete: true,
    groups: [],
    failures: [],
    warnings: [],
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  store = new Map()
  nextId = 1

  mocks.prisma.venue.findUnique.mockResolvedValue(VENUE)
  mocks.prisma.venue.findMany.mockResolvedValue([VENUE])

  mocks.prisma.swiftPosSalesRun.findUnique.mockImplementation(
    async (args: { where: Record<string, unknown> }) => {
      const where = args.where
      if (where.venueId_tradingDay) {
        const key = where.venueId_tradingDay as { venueId: string; tradingDay: Date }
        const row = store.get(keyOf(key.venueId, key.tradingDay))
        return row ? { ...row } : null
      }
      if (where.id) {
        for (const row of store.values()) if (row.id === where.id) return { ...row }
      }
      return null
    },
  )
  mocks.prisma.swiftPosSalesRun.findMany.mockImplementation(
    async (args: { where?: Record<string, unknown>; take?: number } = {}) => {
      const rows = [...store.values()]
        .filter((row) => matchWhere(row, args.where ?? {}))
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      return (args.take ? rows.slice(0, args.take) : rows).map((row) => ({ ...row }))
    },
  )
  mocks.prisma.swiftPosSalesRun.findFirst.mockImplementation(
    async (args: { where?: Record<string, unknown> } = {}) => {
      const rows = [...store.values()]
        .filter((row) => matchWhere(row, args.where ?? {}))
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      return rows[0] ? { ...rows[0] } : null
    },
  )
  mocks.prisma.swiftPosSalesRun.create.mockImplementation(
    async (args: { data: Record<string, unknown> }) => {
      const data = args.data
      const venueId = data.venueId as string
      const tradingDay = new Date(data.tradingDay as Date)
      const key = keyOf(venueId, tradingDay)
      if (store.has(key)) {
        const error = new Error('Unique constraint failed') as Error & { code?: string }
        error.code = 'P2002'
        throw error
      }
      const row: RunRow = {
        id: `run-${nextId++}`,
        venueId,
        tradingDay,
        status: data.status as string,
        attempts: (data.attempts as number) ?? 1,
        startedAt: data.startedAt as Date,
        finishedAt: null,
        durationMs: null,
        calls: null,
        complete: false,
        partial: false,
        truncated: false,
        warnings: [],
        error: null,
        triggeredBy: data.triggeredBy as string,
        triggeredById: (data.triggeredById as string | null) ?? null,
        report: null,
        deletedAt: null,
      }
      applyData(row, data)
      store.set(key, row)
      return { ...row }
    },
  )
  mocks.prisma.swiftPosSalesRun.update.mockImplementation(
    async (args: { where: { id: string }; data: Record<string, unknown> }) => {
      for (const row of store.values()) {
        if (row.id === args.where.id) {
          applyData(row, args.data)
          return { ...row }
        }
      }
      throw new Error(`Run ${args.where.id} not found`)
    },
  )
  mocks.prisma.swiftPosSalesRun.updateMany.mockImplementation(
    async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      let count = 0
      for (const row of store.values()) {
        if (matchWhere(row, args.where)) {
          applyData(row, args.data)
          count++
        }
      }
      return { count }
    },
  )

  mocks.runSwiftPosSalesReport.mockImplementation(
    async (args: { from: string; to: string }) => okReport(),
  )
  mocks.buildSalesReportPayload.mockImplementation(
    async (args: { from: string; to: string }) => payloadFor(args),
  )
})

describe('runScheduledSalesPulls — claim and idempotency', () => {
  it('pulls once for the last completed trading day; a second tick does not call the vendor again', async () => {
    // Older backfill days are already present, so only the last completed day is missing.
    for (let day = 14; day >= 9; day--) {
      seedRun({ tradingDay: `2026-12-${String(day).padStart(2, '0')}` })
    }
    const first = await runScheduledSalesPulls({ now: NOW })
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ venueId: 'v1', status: 'COMPLETE', tradingDay: LAST_COMPLETED })
    expect(mocks.runSwiftPosSalesReport).toHaveBeenCalledTimes(1)
    expect(mocks.runSwiftPosSalesReport).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'v1', from: LAST_COMPLETED, to: LAST_COMPLETED }),
    )
    const rowsForLastDay = () =>
      [...store.values()].filter(
        (row) => row.tradingDay.toISOString().slice(0, 10) === LAST_COMPLETED,
      )
    expect(rowsForLastDay()).toHaveLength(1)
    const sizeAfterFirst = store.size

    const second = await runScheduledSalesPulls({ now: NOW })
    expect(second[0]).toMatchObject({ status: 'SKIPPED' })
    expect(mocks.runSwiftPosSalesReport).toHaveBeenCalledTimes(1)
    expect(store.size).toBe(sizeAfterFirst)
    expect(rowsForLastDay()).toHaveLength(1)
  })

  it('does not pull before the venue-local pull time', async () => {
    const beforePull = new Date('2026-12-15T17:04:00Z') // 06:04 local
    const rows = await runScheduledSalesPulls({ now: beforePull })
    expect(rows[0]).toMatchObject({ status: 'SKIPPED', reason: 'NOT DUE YET' })
    expect(mocks.runSwiftPosSalesReport).not.toHaveBeenCalled()
  })

  it('force bypasses the pull-time gate but still never duplicates a day', async () => {
    // 06:04 local on the 16th — before the 06:05 pull time.
    const beforePull = new Date('2026-12-15T17:04:00Z')
    for (let day = 14; day >= 9; day--) {
      seedRun({ tradingDay: `2026-12-${String(day).padStart(2, '0')}` })
    }
    const rows = await runScheduledSalesPulls({ now: beforePull, force: true })
    expect(rows[0]).toMatchObject({ status: 'COMPLETE', tradingDay: LAST_COMPLETED })
    expect(mocks.runSwiftPosSalesReport).toHaveBeenCalledTimes(1)

    const again = await runScheduledSalesPulls({ now: beforePull, force: true })
    expect(again[0]).toMatchObject({ status: 'SKIPPED' })
    expect(mocks.runSwiftPosSalesReport).toHaveBeenCalledTimes(1)
  })

  it('reclaims a stale RUNNING row once (attempts < 2)', async () => {
    seedRun({
      tradingDay: LAST_COMPLETED,
      status: 'RUNNING',
      attempts: 1,
      startedAt: new Date(NOW.getTime() - 31 * 60_000),
      finishedAt: null,
    })

    const rows = await runScheduledSalesPulls({ now: NOW })

    expect(rows[0]).toMatchObject({ status: 'COMPLETE', tradingDay: LAST_COMPLETED })
    expect(mocks.runSwiftPosSalesReport).toHaveBeenCalledTimes(1)
    const row = store.get(keyOf('v1', dayDate(LAST_COMPLETED)))
    expect(row).toMatchObject({ status: 'COMPLETE', attempts: 2 })
  })

  it('marks a stale RUNNING row FAILED instead of reclaiming it when attempts reach the cap', async () => {
    seedRun({
      tradingDay: LAST_COMPLETED,
      status: 'RUNNING',
      attempts: 2,
      startedAt: new Date(NOW.getTime() - 31 * 60_000),
      finishedAt: null,
    })

    const rows = await runScheduledSalesPulls({ now: NOW })

    expect(rows[0]).toMatchObject({ status: 'SKIPPED', reason: 'STALE RUN — MARKED FAILED' })
    expect(mocks.runSwiftPosSalesReport).not.toHaveBeenCalled()
    const row = store.get(keyOf('v1', dayDate(LAST_COMPLETED)))
    expect(row).toMatchObject({
      status: 'FAILED',
      error: 'SALES PULL DID NOT FINISH — RETRY MANUALLY',
    })
  })

  it('does not reclaim a fresh RUNNING row', async () => {
    seedRun({
      tradingDay: LAST_COMPLETED,
      status: 'RUNNING',
      attempts: 1,
      startedAt: new Date(NOW.getTime() - 5 * 60_000),
      finishedAt: null,
    })
    // Cover the older 6 days so the planner has nothing else to catch up.
    for (let i = 1; i < 7; i++) {
      seedRun({ tradingDay: `2026-12-${String(15 - i).padStart(2, '0')}` })
    }

    const rows = await runScheduledSalesPulls({ now: NOW })
    expect(rows[0]).toMatchObject({ status: 'SKIPPED' })
    expect(mocks.runSwiftPosSalesReport).not.toHaveBeenCalled()
  })

  it('never auto-retries a FAILED row', async () => {
    seedRun({ tradingDay: LAST_COMPLETED, status: 'FAILED', error: 'BOOM', complete: false, finishedAt: null })
    for (let day = 14; day >= 9; day--) {
      seedRun({ tradingDay: `2026-12-${String(day).padStart(2, '0')}` })
    }

    const rows = await runScheduledSalesPulls({ now: NOW })
    expect(rows[0]).toMatchObject({ status: 'SKIPPED' })
    expect(mocks.runSwiftPosSalesReport).not.toHaveBeenCalled()

    const direct = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'CRON',
      now: NOW,
      venue: VENUE,
    })
    expect(direct).toMatchObject({ status: 'SKIPPED', reason: 'FAILED — RETRY MANUALLY' })
    expect(mocks.runSwiftPosSalesReport).not.toHaveBeenCalled()
  })

  it('makes no calls when no venue has a SwiftDOSnet URL', async () => {
    mocks.prisma.venue.findMany.mockResolvedValue([])
    const rows = await runScheduledSalesPulls({ now: NOW })
    expect(rows).toEqual([])
    expect(mocks.runSwiftPosSalesReport).not.toHaveBeenCalled()
  })

  it('queries only active non-demo venues with a URL and skips blank URLs', async () => {
    for (let day = 14; day >= 9; day--) {
      seedRun({ tradingDay: `2026-12-${String(day).padStart(2, '0')}` })
    }
    mocks.prisma.venue.findMany.mockResolvedValue([
      VENUE,
      { ...VENUE, id: 'v2', swiftPosBaseUrl: '   ' },
    ])

    const rows = await runScheduledSalesPulls({ now: NOW })

    expect(mocks.prisma.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isActive: true,
          isDemo: false,
          deletedAt: null,
        },
      }),
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ venueId: 'v1', status: 'COMPLETE' })
    expect(mocks.runSwiftPosSalesReport).toHaveBeenCalledTimes(1)
  })

  it('cron never revives a soft-deleted run and never calls the vendor for it', async () => {
    seedRun({
      tradingDay: LAST_COMPLETED,
      status: 'COMPLETE',
      deletedAt: new Date('2026-12-15T16:00:00Z'),
      report: { old: true },
    })
    for (let day = 14; day >= 9; day--) {
      seedRun({ tradingDay: `2026-12-${String(day).padStart(2, '0')}` })
    }

    const rows = await runScheduledSalesPulls({ now: NOW })
    expect(rows[0]).toMatchObject({ status: 'SKIPPED', reason: 'NOTHING DUE' })
    expect(mocks.runSwiftPosSalesReport).not.toHaveBeenCalled()
    expect(store.get(keyOf('v1', dayDate(LAST_COMPLETED)))?.deletedAt).not.toBeNull()

    const direct = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'CRON',
      now: NOW,
      venue: VENUE,
    })
    expect(direct).toMatchObject({ status: 'SKIPPED', reason: 'DELETED RUN — RETRY MANUALLY' })
    expect(mocks.runSwiftPosSalesReport).not.toHaveBeenCalled()
  })

  it('one venue throwing never stops the rest', async () => {
    const venueB = { ...VENUE, id: 'v2', swiftPosBaseUrl: 'http://swift-b:5080' }
    mocks.prisma.venue.findMany.mockResolvedValue([VENUE, venueB])
    mocks.prisma.swiftPosSalesRun.findMany.mockImplementation(
      async (args: { where?: Record<string, unknown> } = {}) => {
        const venueId = args.where?.venueId
        if (venueId === 'v1') throw new Error('DB DOWN FOR V1')
        return []
      },
    )

    const rows = await runScheduledSalesPulls({ now: NOW })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ venueId: 'v1', status: 'ERROR', error: 'DB DOWN FOR V1' })
    expect(rows[1]).toMatchObject({ venueId: 'v2', status: 'COMPLETE' })
    expect(mocks.runSwiftPosSalesReport).toHaveBeenCalledTimes(1)
  })
})

describe('runVenueSalesPull — status mapping and errors', () => {
  it('maps a complete/zero-sales day to COMPLETE and stores the shaped report', async () => {
    const result = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'MANUAL',
      now: NOW,
      venue: VENUE,
    })
    expect(result.status).toBe('COMPLETE')
    expect(mocks.buildSalesReportPayload).toHaveBeenCalledWith(
      expect.objectContaining({
        venueId: 'v1',
        from: LAST_COMPLETED,
        to: LAST_COMPLETED,
        drawdown: true,
      }),
    )
    const row = store.get(keyOf('v1', dayDate(LAST_COMPLETED)))
    expect(row).toMatchObject({ status: 'COMPLETE', complete: true, partial: false, truncated: false })
    expect(row?.report).toMatchObject({
      from: LAST_COMPLETED,
      to: LAST_COMPLETED,
      tradingDay: { date: LAST_COMPLETED, start: '06:00', defaulted: true },
    })
  })

  it('maps partial and truncated reports to PARTIAL and never complete', async () => {
    mocks.runSwiftPosSalesReport.mockResolvedValue(
      okReport({ combined: { partial: true, complete: false } }),
    )
    mocks.buildSalesReportPayload.mockImplementation(async (args: { from: string; to: string }) =>
      payloadFor(args, { partial: true, complete: false }),
    )
    const partial = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'MANUAL',
      now: NOW,
      venue: VENUE,
    })
    expect(partial.status).toBe('PARTIAL')
    expect(store.get(keyOf('v1', dayDate(LAST_COMPLETED)))).toMatchObject({
      status: 'PARTIAL',
      partial: true,
      complete: false,
    })

    store.clear()
    mocks.runSwiftPosSalesReport.mockResolvedValue(
      okReport({ combined: { truncated: true, complete: false } }),
    )
    mocks.buildSalesReportPayload.mockImplementation(async (args: { from: string; to: string }) =>
      payloadFor(args, { truncated: true, complete: false }),
    )
    const truncated = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'MANUAL',
      now: NOW,
      venue: VENUE,
    })
    expect(truncated.status).toBe('PARTIAL')
    expect(store.get(keyOf('v1', dayDate(LAST_COMPLETED)))).toMatchObject({
      status: 'PARTIAL',
      truncated: true,
      complete: false,
    })
  })

  it('records a FAILED row with the vendor error and no report; truncates very long errors', async () => {
    const longError = 'X'.repeat(700)
    mocks.runSwiftPosSalesReport.mockResolvedValue({
      ok: false,
      status: 502,
      body: { error: longError, calls: 3 },
    })

    const result = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'CRON',
      now: NOW,
      venue: VENUE,
    })

    expect(result).toMatchObject({ status: 'FAILED', httpStatus: 502 })
    const row = store.get(keyOf('v1', dayDate(LAST_COMPLETED)))
    expect(row).toMatchObject({ status: 'FAILED', calls: 3, report: null })
    expect(row?.error).toHaveLength(500)
  })

  it('manual RETRY re-runs a FAILED day in place and keeps the last good report when it fails again', async () => {
    seedRun({
      tradingDay: LAST_COMPLETED,
      status: 'PARTIAL',
      partial: true,
      complete: false,
      report: { old: true },
      attempts: 1,
    })
    mocks.runSwiftPosSalesReport.mockResolvedValue({
      ok: false,
      status: 502,
      body: { error: 'STILL DOWN' },
    })

    const result = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'MANUAL',
      actorId: 'staff-1',
      now: NOW,
      venue: VENUE,
    })

    expect(result.status).toBe('FAILED')
    const row = store.get(keyOf('v1', dayDate(LAST_COMPLETED)))
    expect(row).toMatchObject({
      status: 'FAILED',
      error: 'STILL DOWN',
      report: { old: true },
      attempts: 2,
      triggeredBy: 'MANUAL',
      triggeredById: 'staff-1',
    })
  })

  it('a venue without a SwiftDOSnet URL fails before claiming a row or calling the vendor', async () => {
    const result = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'CRON',
      now: NOW,
      venue: { ...VENUE, swiftPosBaseUrl: null },
    })
    expect(result).toMatchObject({ status: 'FAILED', httpStatus: 400 })
    expect(store.size).toBe(0)
    expect(mocks.prisma.swiftPosSalesRun.create).not.toHaveBeenCalled()
    expect(mocks.runSwiftPosSalesReport).not.toHaveBeenCalled()
  })

  it('manual retry revives a soft-deleted run in place and clears the old report', async () => {
    seedRun({
      tradingDay: LAST_COMPLETED,
      status: 'COMPLETE',
      deletedAt: new Date('2026-12-15T16:00:00Z'),
      report: { old: true },
    })
    mocks.runSwiftPosSalesReport.mockResolvedValue({
      ok: false,
      status: 502,
      body: { error: 'STILL DOWN' },
    })

    const result = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'MANUAL',
      actorId: 'staff-1',
      now: NOW,
      venue: VENUE,
    })

    expect(result.status).toBe('FAILED')
    const row = store.get(keyOf('v1', dayDate(LAST_COMPLETED)))
    expect(row).toMatchObject({
      deletedAt: null,
      status: 'FAILED',
      report: null,
      error: 'STILL DOWN',
      triggeredBy: 'MANUAL',
      triggeredById: 'staff-1',
    })
  })

  it('manual retry reclaims a stale RUNNING row at the attempt cap in one click', async () => {
    seedRun({
      tradingDay: LAST_COMPLETED,
      status: 'RUNNING',
      attempts: 2,
      startedAt: new Date(NOW.getTime() - 45 * 60_000),
      finishedAt: null,
      complete: false,
    })

    const result = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'MANUAL',
      actorId: 'staff-1',
      now: NOW,
      venue: VENUE,
    })

    expect(result.status).toBe('COMPLETE')
    expect(mocks.runSwiftPosSalesReport).toHaveBeenCalledTimes(1)
    expect(store.get(keyOf('v1', dayDate(LAST_COMPLETED)))).toMatchObject({
      status: 'COMPLETE',
      attempts: 3,
      triggeredBy: 'MANUAL',
      triggeredById: 'staff-1',
    })
  })

  it('manual RETRY succeeds on a FAILED row and records the actor', async () => {
    seedRun({ tradingDay: LAST_COMPLETED, status: 'FAILED', error: 'OLD', complete: false })
    const result = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'MANUAL',
      actorId: 'staff-1',
      now: NOW,
      venue: VENUE,
    })
    expect(result.status).toBe('COMPLETE')
    expect(store.get(keyOf('v1', dayDate(LAST_COMPLETED)))).toMatchObject({
      status: 'COMPLETE',
      attempts: 2,
      error: null,
      triggeredBy: 'MANUAL',
      triggeredById: 'staff-1',
    })
  })

  it('refuses a manual retry when the day is already COMPLETE', async () => {
    seedRun({ tradingDay: LAST_COMPLETED, status: 'COMPLETE' })
    const result = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'MANUAL',
      actorId: 'staff-1',
      now: NOW,
      venue: VENUE,
    })
    expect(result).toMatchObject({ status: 'SKIPPED', reason: 'ALREADY PULLED' })
    expect(mocks.runSwiftPosSalesReport).not.toHaveBeenCalled()
  })

  it('turns a thrown report error into a FAILED row with a truncated message', async () => {
    mocks.runSwiftPosSalesReport.mockRejectedValue(new Error('Y'.repeat(900)))
    const result = await runVenueSalesPull({
      venueId: 'v1',
      tradingDay: LAST_COMPLETED,
      trigger: 'CRON',
      now: NOW,
      venue: VENUE,
    })
    expect(result).toMatchObject({ status: 'FAILED', httpStatus: 502 })
    const row = store.get(keyOf('v1', dayDate(LAST_COMPLETED)))
    expect(row?.status).toBe('FAILED')
    expect(row?.error).toHaveLength(500)
  })
})

describe('runScheduledSalesPulls — missing-day catch-up', () => {
  it('catches up one missing day per tick', async () => {
    seedRun({ tradingDay: '2026-12-15' })
    // 2026-12-14 and 2026-12-13 missing.
    const first = await runScheduledSalesPulls({ now: NOW })
    expect(first[0]).toMatchObject({ status: 'COMPLETE', tradingDay: '2026-12-14' })
    expect(mocks.runSwiftPosSalesReport).toHaveBeenCalledTimes(1)

    const second = await runScheduledSalesPulls({ now: NOW })
    expect(second[0]).toMatchObject({ status: 'COMPLETE', tradingDay: '2026-12-13' })
    expect(mocks.runSwiftPosSalesReport).toHaveBeenCalledTimes(2)
  })

  it('stops at the 7-day catch-up cap', async () => {
    for (const day of ['15', '14', '13', '12', '11', '10', '09']) {
      seedRun({ tradingDay: `2026-12-${day}` })
    }
    const rows = await runScheduledSalesPulls({ now: NOW })
    expect(rows[0]).toMatchObject({ status: 'SKIPPED', reason: 'NOTHING DUE' })
    expect(mocks.runSwiftPosSalesReport).not.toHaveBeenCalled()
  })
})

describe('loadSwiftPosSalesRuns + swiftPosSalesHealthForVenue', () => {
  it('returns recent runs without inline reports and the stored last-completed report', async () => {
    seedRun({
      tradingDay: LAST_COMPLETED,
      status: 'COMPLETE',
      report: { from: LAST_COMPLETED, to: LAST_COMPLETED, totalQty: 7 },
    })
    seedRun({
      tradingDay: '2026-12-14',
      status: 'FAILED',
      error: 'OLD FAILURE',
      complete: false,
    })

    const history = await loadSwiftPosSalesRuns('v1', { now: NOW, venue: VENUE })
    expect(history).toMatchObject({
      venueId: 'v1',
      tradingDayStart: '06:00',
      salesPullTime: '06:05',
      lastCompletedTradingDay: LAST_COMPLETED,
      pullDue: true,
    })
    expect(history?.lastCompletedRun).toMatchObject({
      tradingDay: LAST_COMPLETED,
      status: 'COMPLETE',
      report: { totalQty: 7 },
    })
    // Summary rows (lastRun + list) never carry the full report payload.
    expect(history?.lastRun?.report).toBeNull()
    expect(history?.runs).toHaveLength(2)
    expect(history?.runs.every((run) => run.report === null)).toBe(true)
  })

  it('reports pullDue false before the venue pull time', async () => {
    const before = new Date('2026-12-15T17:02:00Z') // 06:02 local
    const history = await loadSwiftPosSalesRuns('v1', { now: before, venue: VENUE })
    expect(history?.pullDue).toBe(false)
  })

  it('is quiet for an unconfigured or never-run venue', async () => {
    expect(await swiftPosSalesHealthForVenue('v1', NOW)).toBeNull() // no runs yet
    mocks.prisma.venue.findUnique.mockResolvedValue({ ...VENUE, swiftPosBaseUrl: null })
    expect(await swiftPosSalesHealthForVenue('v1', NOW)).toBeNull()
  })

  it('reports FAILED as DANGER and PARTIAL as WARN', async () => {
    seedRun({
      tradingDay: LAST_COMPLETED,
      status: 'FAILED',
      error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      complete: false,
    })
    expect(await swiftPosSalesHealthForVenue('v1', NOW)).toMatchObject({
      tone: 'DANGER',
      message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
    })

    store.clear()
    seedRun({
      tradingDay: LAST_COMPLETED,
      status: 'PARTIAL',
      partial: true,
      complete: false,
    })
    expect(await swiftPosSalesHealthForVenue('v1', NOW)).toMatchObject({
      tone: 'WARN',
      message: `SALES PULL PARTIAL — TRADING DAY ${LAST_COMPLETED}`,
    })
  })

  it('reports a missing expected day only once it is genuinely overdue', async () => {
    const overdue = new Date('2026-12-15T17:30:00Z') // 06:30 local (06:05 + grace)
    seedRun({ tradingDay: '2026-12-14', status: 'COMPLETE' })
    expect(await swiftPosSalesHealthForVenue('v1', overdue)).toMatchObject({
      tone: 'WARN',
      message: `NO SALES PULL FOR TRADING DAY ${LAST_COMPLETED}`,
    })

    store.clear()
    seedRun({ tradingDay: LAST_COMPLETED, status: 'COMPLETE' })
    expect(await swiftPosSalesHealthForVenue('v1', overdue)).toBeNull()
  })

  it('stays quiet at 06:02 before the 06:05 pull time when the prior day is complete', async () => {
    seedRun({ tradingDay: '2026-12-14', status: 'COMPLETE' })
    expect(await swiftPosSalesHealthForVenue('v1', new Date('2026-12-15T17:02:00Z'))).toBeNull()
  })

  it('stays quiet inside the alert grace window after the pull time', async () => {
    seedRun({ tradingDay: '2026-12-14', status: 'COMPLETE' })
    expect(await swiftPosSalesHealthForVenue('v1', new Date('2026-12-15T17:10:00Z'))).toBeNull()
  })

  it('stays quiet with a custom 08:00 pull time at 07:00 when the prior day is complete', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue({
      ...VENUE,
      swiftPosSalesPullTime: '08:00',
    })
    seedRun({ tradingDay: '2026-12-14', status: 'COMPLETE' })
    expect(await swiftPosSalesHealthForVenue('v1', new Date('2026-12-15T18:00:00Z'))).toBeNull()
  })

  it('still warns when the genuinely overdue previous day is missing', async () => {
    seedRun({ tradingDay: '2026-12-13', status: 'COMPLETE' })
    // 06:02 local: the 15th is not due yet; the 14th is genuinely overdue and missing.
    expect(await swiftPosSalesHealthForVenue('v1', new Date('2026-12-15T17:02:00Z'))).toMatchObject({
      tone: 'WARN',
      message: 'NO SALES PULL FOR TRADING DAY 2026-12-14',
    })
  })

  it('still warns red for an overdue FAILED day', async () => {
    seedRun({
      tradingDay: LAST_COMPLETED,
      status: 'FAILED',
      error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      complete: false,
    })
    expect(
      await swiftPosSalesHealthForVenue('v1', new Date('2026-12-15T17:30:00Z')),
    ).toMatchObject({
      tone: 'DANGER',
      message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
    })
  })

  it('warns about a stale RUNNING row', async () => {
    seedRun({
      tradingDay: LAST_COMPLETED,
      status: 'RUNNING',
      startedAt: new Date(NOW.getTime() - 45 * 60_000),
      finishedAt: null,
      complete: false,
    })
    expect(await swiftPosSalesHealthForVenue('v1', NOW)).toMatchObject({
      tone: 'WARN',
      message: `SALES PULL DID NOT FINISH — TRADING DAY ${LAST_COMPLETED}`,
    })
  })
})

describe('run log range + limit (#578)', () => {
  it('filters the run list by trading-day range and limit while lastRun stays overall latest', async () => {
    for (let day = 1; day <= 15; day++) {
      seedRun({
        tradingDay: `2026-12-${String(day).padStart(2, '0')}`,
        startedAt: new Date(NOW.getTime() - day * 60_000),
      })
    }

    const latest = await loadSwiftPosSalesRuns('v1', { now: NOW, venue: VENUE })
    expect(latest?.runs).toHaveLength(10)
    expect(latest?.runs.map((run) => run.tradingDay)).not.toContain('2026-12-13')

    const range = await loadSwiftPosSalesRuns('v1', {
      now: NOW,
      venue: VENUE,
      from: '2026-12-13',
      to: '2026-12-15',
      limit: 100,
    })
    expect(range?.runs.map((run) => run.tradingDay).sort()).toEqual([
      '2026-12-13',
      '2026-12-14',
      '2026-12-15',
    ])
    expect(range?.runs.every((run) => run.report === null)).toBe(true)
    // The latest run stays the venue's newest attempt, not the newest in range.
    expect(range?.lastRun?.tradingDay).toBe('2026-12-01')

    const limited = await loadSwiftPosSalesRuns('v1', {
      now: NOW,
      venue: VENUE,
      from: '2026-12-13',
      to: '2026-12-15',
      limit: 2,
    })
    expect(limited?.runs).toHaveLength(2)

    const clamped = await loadSwiftPosSalesRuns('v1', {
      now: NOW,
      venue: VENUE,
      limit: 999,
    })
    expect(clamped?.runs).toHaveLength(15)
  })
})

describe('backfillVenueSalesPull (#578)', () => {
  it('pulls only missing/FAILED/PARTIAL days oldest first, skips COMPLETE and deleted rows', async () => {
    seedRun({ tradingDay: '2026-12-01', status: 'COMPLETE' })
    seedRun({ tradingDay: '2026-12-02', status: 'FAILED', error: 'OLD', complete: false })
    seedRun({
      tradingDay: '2026-12-03',
      status: 'PARTIAL',
      partial: true,
      complete: false,
    })
    seedRun({
      tradingDay: '2026-12-04',
      status: 'COMPLETE',
      deletedAt: new Date('2026-12-15T16:00:00Z'),
      report: { old: true },
    })

    const result = await backfillVenueSalesPull({
      venueId: 'v1',
      from: '2026-12-01',
      to: '2026-12-06',
      actorId: 'staff-1',
      now: NOW,
      venue: VENUE,
    })

    expect(result.from).toBe('2026-12-01')
    expect(result.to).toBe('2026-12-06')
    expect(result.days.map((day) => [day.tradingDay, day.status])).toEqual([
      ['2026-12-01', 'SKIPPED'],
      ['2026-12-02', 'COMPLETE'],
      ['2026-12-03', 'COMPLETE'],
      ['2026-12-04', 'SKIPPED'],
      ['2026-12-05', 'COMPLETE'],
      ['2026-12-06', 'COMPLETE'],
    ])
    expect(result.summary).toEqual({
      total: 6,
      complete: 4,
      partial: 0,
      failed: 0,
      skipped: 2,
    })
    expect(mocks.runSwiftPosSalesReport.mock.calls.map((call) => call[0].from)).toEqual([
      '2026-12-02',
      '2026-12-03',
      '2026-12-05',
      '2026-12-06',
    ])
    for (const call of mocks.runSwiftPosSalesReport.mock.calls) {
      expect(call[0].from).toBe(call[0].to)
    }
    const retried = store.get(keyOf('v1', dayDate('2026-12-02')))
    expect(retried).toMatchObject({
      status: 'COMPLETE',
      attempts: 2,
      triggeredBy: 'MANUAL',
      triggeredById: 'staff-1',
      error: null,
    })
    const deleted = store.get(keyOf('v1', dayDate('2026-12-04')))
    expect(deleted).toMatchObject({
      status: 'COMPLETE',
      deletedAt: new Date('2026-12-15T16:00:00Z'),
      report: { old: true },
    })
  })

  it('records FAILED and PARTIAL days in the per-day summary and keeps going', async () => {
    mocks.runSwiftPosSalesReport.mockImplementation(async (args: { from: string }) => {
      if (args.from === '2026-12-02') {
        return { ok: false, status: 502, body: { error: 'VENDOR DOWN' } }
      }
      return okReport()
    })
    mocks.buildSalesReportPayload.mockImplementation(
      async (args: { from: string; to: string }) =>
        payloadFor(args, args.from === '2026-12-03' ? { partial: true, complete: false } : {}),
    )

    const result = await backfillVenueSalesPull({
      venueId: 'v1',
      from: '2026-12-01',
      to: '2026-12-03',
      now: NOW,
      venue: VENUE,
    })

    expect(result.days.map((day) => [day.tradingDay, day.status])).toEqual([
      ['2026-12-01', 'COMPLETE'],
      ['2026-12-02', 'FAILED'],
      ['2026-12-03', 'PARTIAL'],
    ])
    expect(result.summary).toEqual({
      total: 3,
      complete: 1,
      partial: 1,
      failed: 1,
      skipped: 0,
    })
    expect(result.days[1].error).toBe('VENDOR DOWN')
    expect(store.get(keyOf('v1', dayDate('2026-12-02')))?.status).toBe('FAILED')
    expect(store.get(keyOf('v1', dayDate('2026-12-03')))?.status).toBe('PARTIAL')
  })

  it('refuses an over-cap range instead of calling the vendor', async () => {
    await expect(
      backfillVenueSalesPull({
        venueId: 'v1',
        from: '2026-11-01',
        to: '2026-12-02',
        now: NOW,
        venue: VENUE,
      }),
    ).rejects.toThrow('DATE RANGE TOO WIDE — 32 DAYS (MAX 31)')
    expect(mocks.runSwiftPosSalesReport).not.toHaveBeenCalled()
  })
})
