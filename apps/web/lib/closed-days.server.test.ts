import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, tx } = vi.hoisted(() => {
  const tx = {
    venueClosedDay: { upsert: vi.fn(), updateMany: vi.fn() },
    budgetDay: { findMany: vi.fn(), updateMany: vi.fn() },
    budgetDayAllocation: { updateMany: vi.fn() },
  }
  const prisma = {
    venueClosedDay: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    budgetDay: { findMany: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
    budgetDayAllocation: { updateMany: vi.fn() },
    task: { findMany: vi.fn() },
    shift: { count: vi.fn() },
    openShift: { count: vi.fn() },
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  }
  return { prisma, tx }
})

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  closedDayForDate,
  closedDayFromRow,
  loadClosedDateKeys,
  loadClosedDateKeysForVenues,
  loadVenueClosedDays,
  loadVenueClosedDaysForVenues,
  previewClosureImpact,
  saveVenueClosure,
} from '@/lib/closed-days.server'

const DAY = new Date('2026-12-25T00:00:00.000Z')

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    venueId: 'v1',
    date: DAY,
    label: 'CHRISTMAS',
    affectsTasks: true,
    affectsCalendar: true,
    affectsRoster: false,
    affectsBudget: true,
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  tx.venueClosedDay.upsert.mockResolvedValue(row())
  tx.venueClosedDay.updateMany.mockResolvedValue({ count: 1 })
  tx.budgetDay.findMany.mockResolvedValue([])
  tx.budgetDay.updateMany.mockResolvedValue({ count: 0 })
  tx.budgetDayAllocation.updateMany.mockResolvedValue({ count: 0 })
})

describe('closed-day loaders', () => {
  it('maps a row to area flags and queries live rows in the range', async () => {
    prisma.venueClosedDay.findMany.mockResolvedValue([row()])
    const records = await loadVenueClosedDays('v1', '2026-12-01', '2026-12-31')
    expect(records).toEqual([{
      id: 'c1',
      venueId: 'v1',
      date: '2026-12-25',
      label: 'CHRISTMAS',
      areas: { tasks: true, calendar: true, roster: false, budget: true },
    }])
    expect(prisma.venueClosedDay.findMany.mock.calls[0][0].where).toEqual({
      venueId: 'v1',
      deletedAt: null,
      date: {
        gte: new Date('2026-12-01T00:00:00.000Z'),
        lte: new Date('2026-12-31T00:00:00.000Z'),
      },
    })
  })

  it('maps closed date keys per venue', async () => {
    prisma.venueClosedDay.findMany.mockResolvedValue([
      { venueId: 'v1', date: new Date('2026-12-25T00:00:00.000Z') },
      { venueId: 'v1', date: new Date('2026-12-26T00:00:00.000Z') },
      { venueId: 'v2', date: new Date('2026-12-25T00:00:00.000Z') },
    ])
    const map = await loadClosedDateKeysForVenues(['v1', 'v2', 'v3'], '2026-12-01', '2026-12-31', 'tasks')
    expect([...map.get('v1')!]).toEqual(['2026-12-25', '2026-12-26'])
    expect([...map.get('v2')!]).toEqual(['2026-12-25'])
    expect([...map.get('v3')!]).toEqual([])
    const where = prisma.venueClosedDay.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({ venueId: { in: ['v1', 'v2', 'v3'] }, affectsTasks: true, deletedAt: null })
  })

  it('loads a single venue key set filtered by area', async () => {
    prisma.venueClosedDay.findMany.mockResolvedValue([{ date: DAY }])
    const keys = await loadClosedDateKeys('v1', '2026-12-01', '2026-12-31', 'roster')
    expect([...keys]).toEqual(['2026-12-25'])
    expect(prisma.venueClosedDay.findMany.mock.calls[0][0].where).toMatchObject({ affectsRoster: true })
  })

  it('groups closures by venue for multi-venue callers', async () => {
    prisma.venueClosedDay.findMany.mockResolvedValue([row(), row({ id: 'c2', venueId: 'v2' })])
    const map = await loadVenueClosedDaysForVenues(['v1', 'v2'], '2026-12-01', '2026-12-31')
    expect(map.get('v1')?.map((r) => r.id)).toEqual(['c1'])
    expect(map.get('v2')?.map((r) => r.id)).toEqual(['c2'])
  })

  it('closedDayForDate filters by area when provided', async () => {
    prisma.venueClosedDay.findFirst.mockResolvedValue(row({ affectsRoster: false }))
    expect(await closedDayForDate('v1', '2026-12-25')).toMatchObject({ id: 'c1', date: '2026-12-25' })
    expect(prisma.venueClosedDay.findFirst.mock.calls[0][0].where).toEqual({
      venueId: 'v1',
      deletedAt: null,
      date: DAY,
    })
    await closedDayForDate('v1', '2026-12-25', 'roster')
    expect(prisma.venueClosedDay.findFirst.mock.calls[1][0].where).toMatchObject({ affectsRoster: true })
    prisma.venueClosedDay.findFirst.mockResolvedValue(null)
    expect(await closedDayForDate('v1', DAY)).toBeNull()
  })

  it('closedDayFromRow exposes a date key', () => {
    expect(closedDayFromRow(row()).date).toBe('2026-12-25')
  })
})

describe('saveVenueClosure', () => {
  it('closing with budget affected upserts all flags and projects the closed day into budget', async () => {
    tx.budgetDay.findMany.mockResolvedValue([{ id: 'd1' }])
    const saved = await saveVenueClosure({
      venueId: 'v1',
      date: '2026-12-25',
      label: '  christmas day ',
      areas: { tasks: true, calendar: true, roster: false, budget: true },
      closed: true,
      actorId: 'u1',
    })
    expect(saved).toMatchObject({ id: 'c1', date: '2026-12-25' })

    expect(tx.venueClosedDay.upsert).toHaveBeenCalledWith({
      where: { venueId_date: { venueId: 'v1', date: DAY } },
      create: {
        venueId: 'v1',
        date: DAY,
        label: 'CHRISTMAS DAY',
        affectsTasks: true,
        affectsCalendar: true,
        affectsRoster: false,
        affectsBudget: true,
        createdById: 'u1',
      },
      update: {
        label: 'CHRISTMAS DAY',
        affectsTasks: true,
        affectsCalendar: true,
        affectsRoster: false,
        affectsBudget: true,
        deletedAt: null,
      },
      select: expect.any(Object),
    })
    expect(tx.budgetDay.findMany).toHaveBeenCalledWith({
      where: { date: DAY, period: { venueId: 'v1', deletedAt: null } },
      select: { id: true },
    })
    expect(tx.budgetDay.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['d1'] } },
      data: { isWorkingDay: false, pinnedAmount: null },
    })
    expect(tx.budgetDayAllocation.updateMany).toHaveBeenCalledWith({
      where: {
        budgetDayId: { in: ['d1'] },
        category: { name: 'REVENUE', deletedAt: null },
      },
      data: { amount: 0 },
    })
  })

  it('closing with budget deselected does not close the budget day', async () => {
    tx.budgetDay.findMany.mockResolvedValue([{ id: 'd1' }])
    await saveVenueClosure({
      venueId: 'v1',
      date: '2026-12-25',
      label: null,
      areas: { tasks: true, calendar: true, roster: true, budget: false },
      closed: true,
    })
    expect(tx.venueClosedDay.upsert.mock.calls[0][0].create).toMatchObject({ affectsBudget: false })
    expect(tx.budgetDay.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['d1'] } },
      data: { isWorkingDay: true },
    })
    expect(tx.budgetDayAllocation.updateMany).not.toHaveBeenCalled()
  })

  it('reopening soft-deletes the closure and restores the budget day to working', async () => {
    tx.budgetDay.findMany.mockResolvedValue([{ id: 'd1' }])
    const result = await saveVenueClosure({
      venueId: 'v1',
      date: '2026-12-25',
      closed: false,
      actorId: 'u1',
    })
    expect(result).toBeNull()
    expect(tx.venueClosedDay.upsert).not.toHaveBeenCalled()
    expect(tx.venueClosedDay.updateMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', date: DAY, deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(tx.budgetDay.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['d1'] } },
      data: { isWorkingDay: true },
    })
  })

  it('writes a missing closure on reopen without touching budget rows that do not exist', async () => {
    tx.budgetDay.findMany.mockResolvedValue([])
    await saveVenueClosure({ venueId: 'v1', date: '2026-12-25', closed: true, actorId: null })
    expect(tx.venueClosedDay.upsert.mock.calls[0][0].create.createdById).toBeNull()
    expect(tx.budgetDay.updateMany).not.toHaveBeenCalled()
    expect(tx.budgetDayAllocation.updateMany).not.toHaveBeenCalled()
  })
})

describe('previewClosureImpact', () => {
  it('counts due tasks, roster shifts, open shifts and the budget day', async () => {
    prisma.task.findMany.mockResolvedValue([
      { scheduleType: 'DAILY', scheduleDays: [], customCron: null },
      { scheduleType: 'WEEKLY', scheduleDays: [1], customCron: null }, // Friday 25 Dec 2026 is not Monday
      { scheduleType: 'DAILY', scheduleDays: [], customCron: null },
    ])
    prisma.shift.count.mockResolvedValueOnce(3).mockResolvedValueOnce(2)
    prisma.openShift.count.mockResolvedValue(1)
    prisma.budgetDay.findFirst.mockResolvedValue({
      pinnedAmount: 400,
      period: { year: 2026, month: 12 },
      allocations: [{ amount: 2000 }, { amount: 500 }],
    })
    prisma.venueClosedDay.findFirst.mockResolvedValue(row())

    const preview = await previewClosureImpact('v1', '2026-12-25')
    expect(preview.closure).toMatchObject({ id: 'c1', date: '2026-12-25' })
    expect(preview.impact).toEqual({
      date: '2026-12-25',
      tasksDue: 2,
      shifts: 3,
      publishedShifts: 2,
      openShifts: 1,
      budgetDay: { exists: true, revenue: 2500, pinnedAmount: 400, year: 2026, month: 12 },
    })
  })

  it('reports a missing budget day as absent with no closure', async () => {
    prisma.task.findMany.mockResolvedValue([])
    prisma.shift.count.mockResolvedValue(0)
    prisma.openShift.count.mockResolvedValue(0)
    prisma.budgetDay.findFirst.mockResolvedValue(null)
    prisma.venueClosedDay.findFirst.mockResolvedValue(null)
    const preview = await previewClosureImpact('v1', DAY)
    expect(preview.closure).toBeNull()
    expect(preview.impact).toEqual({
      date: '2026-12-25',
      tasksDue: 0,
      shifts: 0,
      publishedShifts: 0,
      openShifts: 0,
      budgetDay: { exists: false, revenue: 0, pinnedAmount: null, year: null, month: null },
    })
  })
})
