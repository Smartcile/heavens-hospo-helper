import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: {
    budgetPeriod: { findMany: vi.fn(), create: vi.fn() },
    budgetCategory: { updateMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    venueClosedDay: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))

import { POST } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.budgetPeriod.findMany.mockResolvedValue([])
  prisma.budgetPeriod.create.mockResolvedValue({ id: 'p-new' })
  prisma.budgetCategory.updateMany.mockResolvedValue({ count: 0 })
  prisma.venueClosedDay.findMany.mockResolvedValue([
    { date: new Date('2026-02-14T00:00:00.000Z') },
  ])
})

describe('POST /api/admin/budget/sync-breakdowns — closed days (#706)', () => {
  it('seeds new month days with closed budget days as isWorkingDay false', async () => {
    const req = new NextRequest('http://localhost/api/admin/budget/sync-breakdowns', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        venueId: 'v1',
        year: 2026,
        targetMonths: [2],
        sourceCategories: [],
      }),
    })
    const res = await POST(req)
    expect(res.status).toBe(200)
    const create = prisma.budgetPeriod.create.mock.calls[0][0]
    const days = create.data.days.create as { date: Date; isWorkingDay: boolean }[]
    expect(days.find((d) => d.date.toISOString().slice(0, 10) === '2026-02-14')?.isWorkingDay).toBe(false)
    expect(days.find((d) => d.date.toISOString().slice(0, 10) === '2026-02-13')?.isWorkingDay).toBe(true)
    const where = prisma.venueClosedDay.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({ venueId: 'v1', affectsBudget: true, deletedAt: null })
  })
})
