import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, canAccess, staffHasPermission, completionReportWheres } = vi.hoisted(
  () => ({
    prisma: {
      taskCompletion: {
        count: vi.fn(),
        findMany: vi.fn(),
      },
    },
    getServerSession: vi.fn(),
    canAccess: vi.fn(),
    staffHasPermission: vi.fn(),
    completionReportWheres: vi.fn(() => ({ all: {}, done: {} })),
  }),
)

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  canAccess,
  staffHasPermission,
}))
vi.mock('@/lib/report-filters', () => ({ completionReportWheres }))

import { GET } from './route'

const ADMIN = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

function req(query = '') {
  return new NextRequest(`http://localhost/api/admin/reports${query}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  canAccess.mockResolvedValue(true)
  staffHasPermission.mockResolvedValue(true)
  prisma.taskCompletion.count.mockResolvedValue(0)
  prisma.taskCompletion.findMany.mockResolvedValue([])
})

describe('GET /api/admin/reports', () => {
  it('refuses a requested venue where the caller lacks the report key', async () => {
    staffHasPermission.mockImplementation(async (_staffId: string, venueId: string) => venueId === 'v1')
    const res = await GET(req('?venueId=v2'))
    expect(res.status).toBe(403)
    expect(completionReportWheres).not.toHaveBeenCalled()
    expect(prisma.taskCompletion.findMany).not.toHaveBeenCalled()
  })

  it('filters an ALL VENUES scope to venues where the caller has a report key', async () => {
    staffHasPermission.mockImplementation(
      async (_staffId: string, venueId: string, key: string) =>
        venueId === 'v1' && key === 'performance.reports.view',
    )
    const res = await GET(req('?venueId=all'))
    expect(res.status).toBe(200)
    expect(completionReportWheres).toHaveBeenCalledWith(
      expect.objectContaining({ venueIds: ['v1'] }),
    )
  })
})
