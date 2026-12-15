import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  staffFindUnique: vi.fn(),
  staffUpdate: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma: {
    staff: {
      findUnique: mocks.staffFindUnique,
      update: mocks.staffUpdate,
    },
  },
  Prisma: { DbNull: 'DbNull' },
}))

import { GET, PUT } from './route'
import { DEFAULT_WIDGET_ORDER } from '@/lib/dashboard-widgets'

function putRequest(body: unknown) {
  return new NextRequest('http://localhost/api/admin/dashboard/layout', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue({ user: { id: 'staff-1', role: 'ADMIN' } })
  mocks.staffFindUnique.mockResolvedValue({ dashboardLayout: null })
  mocks.staffUpdate.mockResolvedValue({})
})

describe('GET /api/admin/dashboard/layout', () => {
  it('requires a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await GET()
    expect(res.status).toBe(401)
  })

  it('returns a parsed default layout (including settings) when none is stored', async () => {
    const res = await GET()
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toEqual({
      order: DEFAULT_WIDGET_ORDER,
      hidden: [],
      settings: { swiftposSales: { locations: [] } },
    })
  })

  it('returns stored location settings', async () => {
    mocks.staffFindUnique.mockResolvedValue({
      dashboardLayout: {
        order: DEFAULT_WIDGET_ORDER,
        hidden: [],
        settings: { swiftposSales: { locations: ['1', '2'] } },
      },
    })
    const res = await GET()
    expect((await res.json()).settings.swiftposSales.locations).toEqual(['1', '2'])
  })
})

describe('PUT /api/admin/dashboard/layout', () => {
  it('stores null for a default layout', async () => {
    const res = await PUT(putRequest({}))
    expect(res.status).toBe(200)
    expect(mocks.staffUpdate).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      data: { dashboardLayout: 'DbNull' },
    })
    const body = await res.json()
    expect(body.layout.settings).toEqual({ swiftposSales: { locations: [] } })
  })

  it('persists a settings-only save (location filter) instead of dropping it', async () => {
    const res = await PUT(
      putRequest({
        order: DEFAULT_WIDGET_ORDER,
        hidden: [],
        settings: { swiftposSales: { locations: ['1'] } },
      }),
    )
    expect(res.status).toBe(200)
    expect(mocks.staffUpdate).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      data: {
        dashboardLayout: {
          order: DEFAULT_WIDGET_ORDER,
          hidden: [],
          settings: { swiftposSales: { locations: ['1'] } },
        },
      },
    })
    expect((await res.json()).layout.settings.swiftposSales.locations).toEqual(['1'])
  })

  it('still accepts the legacy { order, hidden } shape and persists non-default changes', async () => {
    const res = await PUT(putRequest({ order: ['MISSED', 'SUMMARY'], hidden: ['STOCK'] }))
    expect(res.status).toBe(200)
    const stored = mocks.staffUpdate.mock.calls[0][0].data.dashboardLayout
    expect(stored.hidden).toEqual(['STOCK'])
    expect(stored.order.slice(0, 2)).toEqual(['MISSED', 'SUMMARY'])
    expect(stored.settings).toEqual({ swiftposSales: { locations: [] } })
  })
})
