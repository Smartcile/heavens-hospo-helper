import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, tx, getServerSession, guardAccess, saveVenueClosure } = vi.hoisted(() => {
  const tx = {
    budgetPeriod: { update: vi.fn() },
    budgetCategory: { updateMany: vi.fn(), upsert: vi.fn(), findFirst: vi.fn() },
    budgetDay: { updateMany: vi.fn() },
    budgetDayAllocation: { upsert: vi.fn(), updateMany: vi.fn() },
  }
  const prisma = {
    budgetPeriod: { findFirst: vi.fn() },
    budgetCategory: { findFirst: vi.fn() },
    budgetDay: { findMany: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  }
  return {
    prisma,
    tx,
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    saveVenueClosure: vi.fn(),
  }
})

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/closed-days.server', () => ({ saveVenueClosure }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))

import { PUT } from './route'

const PERIOD = { id: 'p1', venueId: 'v1', year: 2026, month: 12, totalBudget: 50000 }

const FULL_PERIOD = {
  ...PERIOD,
  categories: [{ id: 'rev', name: 'REVENUE', allocations: [] }],
  days: [
    { id: 'd1', date: new Date(Date.UTC(2026, 11, 1)), isWorkingDay: false, label: 'CHRISTMAS DAY — CLOSED', pinnedAmount: null },
  ],
}

function putReq(body: unknown) {
  return { json: async () => body } as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  // The first lookup has no `include`; the final re-read includes categories/days.
  prisma.budgetPeriod.findFirst.mockImplementation(async (args: { include?: unknown }) =>
    args?.include ? FULL_PERIOD : PERIOD,
  )
  tx.budgetCategory.findFirst.mockResolvedValue({ id: 'rev' })
  tx.budgetDay.updateMany.mockResolvedValue({ count: 1 })
  prisma.budgetDay.findMany.mockResolvedValue([])
  saveVenueClosure.mockResolvedValue(null)
})

describe('PUT /api/admin/budget/[id] — day label/pin (#295)', () => {
  it('persists a trimmed, uppercased label and a pin, scoped to the period', async () => {
    const res = await PUT(
      putReq({ days: [{ id: 'd1', isWorkingDay: true, label: '  christmas day — closed  ', pinnedAmount: 1234.5 }] }),
      { params: { id: 'p1' } },
    )
    expect(res.status).toBe(200)
    expect(tx.budgetDay.updateMany).toHaveBeenCalledWith({
      where: { id: 'd1', budgetPeriodId: 'p1' },
      data: { isWorkingDay: true, label: 'CHRISTMAS DAY — CLOSED', pinnedAmount: 1234.5 },
    })
  })

  it('caps a label at 80 characters and turns a blank label into null', async () => {
    await PUT(
      putReq({
        days: [
          { id: 'd1', isWorkingDay: true, label: 'X'.repeat(100), pinnedAmount: null },
          { id: 'd2', isWorkingDay: true, label: '   ', pinnedAmount: null },
        ],
      }),
      { params: { id: 'p1' } },
    )
    const first = tx.budgetDay.updateMany.mock.calls[0][0]
    expect(first.data.label).toHaveLength(80)
    const second = tx.budgetDay.updateMany.mock.calls[1][0]
    expect(second.data.label).toBeNull()
  })

  it('rejects a negative/non-finite pin by storing null', async () => {
    await PUT(
      putReq({ days: [{ id: 'd1', isWorkingDay: true, label: null, pinnedAmount: -5 }] }),
      { params: { id: 'p1' } },
    )
    expect(tx.budgetDay.updateMany.mock.calls[0][0].data.pinnedAmount).toBeNull()

    await PUT(
      putReq({ days: [{ id: 'd1', isWorkingDay: true, label: null, pinnedAmount: Number.POSITIVE_INFINITY }] }),
      { params: { id: 'p1' } },
    )
    expect(tx.budgetDay.updateMany.mock.calls[1][0].data.pinnedAmount).toBeNull()
  })

  it('forces pinnedAmount null on a closed day and zeroes its REVENUE allocation', async () => {
    await PUT(
      putReq({
        days: [{ id: 'd1', isWorkingDay: false, label: 'CLOSED', pinnedAmount: 5000 }],
        allocations: [{ budgetDayId: 'd1', budgetCategoryId: 'rev', amount: 5000, note: null }],
      }),
      { params: { id: 'p1' } },
    )
    expect(tx.budgetDay.updateMany.mock.calls[0][0].data.pinnedAmount).toBeNull()
    expect(tx.budgetCategory.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ budgetPeriodId: 'p1', name: 'REVENUE' }) }),
    )
    // Zeroing runs AFTER the allocation upsert so a stale amount cannot win.
    const upsertOrder = tx.budgetDayAllocation.upsert.mock.invocationCallOrder[0]
    const zeroOrder = tx.budgetDayAllocation.updateMany.mock.invocationCallOrder[0]
    expect(zeroOrder).toBeGreaterThan(upsertOrder)
    expect(tx.budgetDayAllocation.updateMany).toHaveBeenCalledWith({
      where: { budgetDayId: { in: ['d1'] }, budgetCategoryId: 'rev' },
      data: { amount: 0 },
    })
  })

  it('does not zero anything when every sent day stays open', async () => {
    await PUT(
      putReq({ days: [{ id: 'd1', isWorkingDay: true, label: null, pinnedAmount: 1000 }] }),
      { params: { id: 'p1' } },
    )
    expect(tx.budgetDayAllocation.updateMany).not.toHaveBeenCalled()
  })

  it('a day from another period is not updated (and cannot be zeroed)', async () => {
    tx.budgetDay.updateMany.mockResolvedValue({ count: 0 })
    await PUT(
      putReq({ days: [{ id: 'foreign', isWorkingDay: false, label: null, pinnedAmount: null }] }),
      { params: { id: 'p1' } },
    )
    expect(tx.budgetDay.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'foreign', budgetPeriodId: 'p1' } }),
    )
    expect(tx.budgetDayAllocation.updateMany).not.toHaveBeenCalled()
  })

  it('leaves label and pinnedAmount untouched when an old client omits them', async () => {
    await PUT(
      putReq({ days: [{ id: 'd1', isWorkingDay: true }] }),
      { params: { id: 'p1' } },
    )
    expect(tx.budgetDay.updateMany).toHaveBeenCalledWith({
      where: { id: 'd1', budgetPeriodId: 'p1' },
      data: { isWorkingDay: true },
    })
  })

  it('clears a label and pin when the payload explicitly sends null', async () => {
    await PUT(
      putReq({ days: [{ id: 'd1', isWorkingDay: true, label: null, pinnedAmount: null }] }),
      { params: { id: 'p1' } },
    )
    expect(tx.budgetDay.updateMany).toHaveBeenCalledWith({
      where: { id: 'd1', budgetPeriodId: 'p1' },
      data: { isWorkingDay: true, label: null, pinnedAmount: null },
    })
  })

  it('forces pinnedAmount null on a closed day even when the pin is omitted', async () => {
    await PUT(
      putReq({ days: [{ id: 'd1', isWorkingDay: false }] }),
      { params: { id: 'p1' } },
    )
    expect(tx.budgetDay.updateMany).toHaveBeenCalledWith({
      where: { id: 'd1', budgetPeriodId: 'p1' },
      data: { isWorkingDay: false, pinnedAmount: null },
    })
  })

  it('persists the submitted values and re-reads the saved period', async () => {
    const res = await PUT(
      putReq({ days: [{ id: 'd1', isWorkingDay: false, label: 'CHRISTMAS DAY — CLOSED', pinnedAmount: 0 }] }),
      { params: { id: 'p1' } },
    )
    expect(res.status).toBe(200)
    expect(tx.budgetDay.updateMany).toHaveBeenCalledWith({
      where: { id: 'd1', budgetPeriodId: 'p1' },
      data: { isWorkingDay: false, label: 'CHRISTMAS DAY — CLOSED', pinnedAmount: null },
    })
    const body = await res.json()
    expect(body.period).toBeTruthy()
  })

  it('403s a MANAGER whose venue does not own the period', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'm1', role: 'MANAGER', venueId: 'v2' } })
    const res = await PUT(
      putReq({ days: [{ id: 'd1', isWorkingDay: true }] }),
      { params: { id: 'p1' } },
    )
    expect(res.status).toBe(403)
    expect(tx.budgetDay.updateMany).not.toHaveBeenCalled()
  })

  it('401s without a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PUT(putReq({}), { params: { id: 'p1' } })).status).toBe(401)
  })
})

describe('PUT /api/admin/budget/[id] — shared closed days (#706)', () => {
  const storedDay = (over: Record<string, unknown> = {}) => ({
    id: 'd1',
    date: new Date(Date.UTC(2026, 11, 1)),
    isWorkingDay: true,
    label: null,
    ...over,
  })

  it('closing a day through the legacy isWorkingDay payload creates an all-areas closure', async () => {
    prisma.budgetDay.findMany.mockResolvedValue([storedDay()])
    await PUT(
      putReq({ days: [{ id: 'd1', isWorkingDay: false, label: 'CHRISTMAS DAY' }] }),
      { params: { id: 'p1' } },
    )
    expect(saveVenueClosure).toHaveBeenCalledWith({
      venueId: 'v1',
      date: '2026-12-01',
      label: 'CHRISTMAS DAY',
      areas: { tasks: true, calendar: true, roster: true, budget: true },
      closed: true,
      actorId: 'u1',
    })
  })

  it('reopening a day through a legacy transition soft-deletes the closure', async () => {
    prisma.budgetDay.findMany.mockResolvedValue([storedDay({ isWorkingDay: false })])
    await PUT(
      putReq({ days: [{ id: 'd1', isWorkingDay: true, label: null }] }),
      { params: { id: 'p1' } },
    )
    expect(saveVenueClosure).toHaveBeenCalledWith(expect.objectContaining({
      venueId: 'v1',
      date: '2026-12-01',
      closed: false,
    }))
  })

  it('a plain SAVE with unchanged days never touches closures', async () => {
    prisma.budgetDay.findMany.mockResolvedValue([storedDay()])
    await PUT(
      putReq({ days: [{ id: 'd1', isWorkingDay: true, label: null, pinnedAmount: 1000 }] }),
      { params: { id: 'p1' } },
    )
    expect(saveVenueClosure).not.toHaveBeenCalled()
  })

  it('persists explicit closures payload areas and label', async () => {
    prisma.budgetDay.findMany.mockResolvedValue([storedDay()])
    const res = await PUT(
      putReq({
        days: [{ id: 'd1', isWorkingDay: false, label: 'OPERATIONAL DAY' }],
        closures: [{
          date: '2026-12-01',
          label: ' operational day ',
          areas: { tasks: true, calendar: true, roster: false, budget: true },
        }],
      }),
      { params: { id: 'p1' } },
    )
    expect(res.status).toBe(200)
    expect(saveVenueClosure).toHaveBeenCalledWith({
      venueId: 'v1',
      date: '2026-12-01',
      label: 'OPERATIONAL DAY',
      areas: { tasks: true, calendar: true, roster: false, budget: true },
      closed: true,
      actorId: 'u1',
    })
  })

  it('rejects an invalid closures array with 400', async () => {
    const res = await PUT(
      putReq({ closures: [{ date: 'not-a-date' }] }),
      { params: { id: 'p1' } },
    )
    expect(res.status).toBe(400)
    expect(saveVenueClosure).not.toHaveBeenCalled()
  })

  it('an explicit budget-affecting closure forces the budget day closed even when days[].isWorkingDay says open', async () => {
    prisma.budgetDay.findMany.mockResolvedValue([storedDay()])
    await PUT(
      putReq({
        days: [{ id: 'd1', isWorkingDay: true, label: null, pinnedAmount: 500 }],
        allocations: [{ budgetDayId: 'd1', budgetCategoryId: 'rev', amount: 500, note: null }],
        closures: [{ date: '2026-12-01', areas: { tasks: true, calendar: true, roster: true, budget: true } }],
      }),
      { params: { id: 'p1' } },
    )
    expect(tx.budgetDay.updateMany).toHaveBeenCalledWith({
      where: { id: 'd1', budgetPeriodId: 'p1' },
      data: { isWorkingDay: false, label: null, pinnedAmount: null },
    })
    expect(tx.budgetDayAllocation.updateMany).toHaveBeenCalledWith({
      where: { budgetDayId: { in: ['d1'] }, budgetCategoryId: 'rev' },
      data: { amount: 0 },
    })
  })
})
