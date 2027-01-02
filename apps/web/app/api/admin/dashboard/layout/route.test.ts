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
import {
  DEFAULT_WIDGET_ORDER,
  parseDashboardLayout,
} from '@/lib/dashboard-widgets'

function putRequest(body: unknown) {
  return new NextRequest('http://localhost/api/admin/dashboard/layout', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function storedLayout() {
  return mocks.staffUpdate.mock.calls[0][0].data.dashboardLayout
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue({ user: { id: 'staff-1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  mocks.staffFindUnique.mockResolvedValue({ dashboardLayout: null })
  mocks.staffUpdate.mockResolvedValue({})
})

describe('GET /api/admin/dashboard/layout', () => {
  it('requires a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await GET()
    expect(res.status).toBe(401)
  })

  it('returns a canonical v2 default layout (including settings) when none is stored', async () => {
    const res = await GET()
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toEqual(parseDashboardLayout(null))
    expect(body.version).toBe(2)
    expect(body.desktop.hidden).toEqual([])
    expect(body.mobile.hidden).toEqual([])
    expect(body.desktop.items.find((i: { id: string }) => i.id === 'SUMMARY')).toMatchObject({ w: 12 })
    expect(body.desktop.items.find((i: { id: string }) => i.id === 'ATTENTION')).toMatchObject({ w: 6 })
    expect(body.mobile.items.find((i: { id: string }) => i.id === 'ATTENTION')).toMatchObject({ w: 4 })
    expect(body.settings).toEqual({ swiftposLocations: { locations: [] } })
  })

  it('returns stored location settings and reads the legacy key', async () => {
    mocks.staffFindUnique.mockResolvedValue({
      dashboardLayout: {
        order: DEFAULT_WIDGET_ORDER,
        hidden: [],
        settings: { swiftposLocations: { locations: ['1', '2'] } },
      },
    })
    let res = await GET()
    expect((await res.json()).settings.swiftposLocations.locations).toEqual(['1', '2'])

    mocks.staffFindUnique.mockResolvedValue({
      dashboardLayout: {
        order: DEFAULT_WIDGET_ORDER,
        hidden: [],
        settings: { swiftposSales: { locations: ['3'] } },
      },
    })
    res = await GET()
    expect((await res.json()).settings.swiftposLocations.locations).toEqual(['3'])
  })

  it('migrates a stored legacy layout into the v2 grid and reads stored v2', async () => {
    mocks.staffFindUnique.mockResolvedValue({
      dashboardLayout: { order: ['MISSED', 'SUMMARY'], hidden: ['STOCK'] },
    })
    let res = await GET()
    let body = await res.json()
    expect(body.version).toBe(2)
    expect(body.desktop.hidden).toEqual(['STOCK'])
    expect(body.mobile.hidden).toEqual(['STOCK'])
    expect(body.desktop.items).toHaveLength(DEFAULT_WIDGET_ORDER.length)
    expect(
      body.desktop.items.find((i: { id: string }) => i.id === 'SUMMARY'),
    ).toMatchObject({ w: 12 })

    const v2 = parseDashboardLayout({
      version: 2,
      desktop: { items: [{ id: 'SUMMARY', x: 0, y: 0, w: 12, h: 2 }], hidden: ['ORDERS'] },
      mobile: { items: [{ id: 'SUMMARY', x: 0, y: 0, w: 4, h: 2 }], hidden: [] },
    })
    mocks.staffFindUnique.mockResolvedValue({ dashboardLayout: v2 })
    res = await GET()
    body = await res.json()
    expect(body).toEqual(v2)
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
    expect(body.layout).toEqual(parseDashboardLayout(null))
  })

  it('persists a settings-only save as canonical v2 instead of dropping it', async () => {
    const res = await PUT(
      putRequest({
        order: DEFAULT_WIDGET_ORDER,
        hidden: [],
        settings: { swiftposLocations: { locations: ['1'] } },
      }),
    )
    expect(res.status).toBe(200)
    const stored = storedLayout()
    expect(stored.version).toBe(2)
    expect(stored.desktop.hidden).toEqual([])
    expect(stored.mobile.hidden).toEqual([])
    expect(stored.desktop.items).toHaveLength(DEFAULT_WIDGET_ORDER.length)
    expect(stored.settings).toEqual({ swiftposLocations: { locations: ['1'] } })
    expect((await res.json()).layout.settings.swiftposLocations.locations).toEqual(['1'])
  })

  it('reads a legacy swiftposSales settings save and persists it under the new key', async () => {
    const res = await PUT(
      putRequest({
        order: DEFAULT_WIDGET_ORDER,
        hidden: [],
        settings: { swiftposSales: { locations: ['2'] } },
      }),
    )
    expect(res.status).toBe(200)
    const stored = storedLayout()
    expect(stored.settings.swiftposLocations.locations).toEqual(['2'])
    expect(stored.version).toBe(2)
  })

  it('accepts the legacy { order, hidden } shape and persists canonical v2', async () => {
    const res = await PUT(putRequest({ order: ['MISSED', 'SUMMARY'], hidden: ['STOCK'] }))
    expect(res.status).toBe(200)
    const stored = storedLayout()
    expect(stored.version).toBe(2)
    expect(stored.desktop.hidden).toEqual(['STOCK'])
    expect(stored.mobile.hidden).toEqual(['STOCK'])
    const missed = stored.desktop.items.find((i: { id: string }) => i.id === 'MISSED')
    const summary = stored.desktop.items.find((i: { id: string }) => i.id === 'SUMMARY')
    expect(missed.y).toBeLessThan(summary.y)
    expect(summary).toMatchObject({ w: 12 })
    expect(stored.mobile.items.find((i: { id: string }) => i.id === 'SUMMARY')).toMatchObject({ w: 4 })
    expect(stored.settings).toEqual({ swiftposLocations: { locations: [] } })
  })

  it('round-trips a v2 layout with independent desktop/mobile hidden and custom geometry', async () => {
    const base = parseDashboardLayout(null)
    const custom = {
      ...base,
      desktop: {
        ...base.desktop,
        items: base.desktop.items.map((item) =>
          item.id === 'SUMMARY'
            ? { ...item, w: 6 }
            : item.id === 'ATTENTION'
              ? { ...item, x: 6, y: 0, w: 6, h: 4 }
              : item,
        ),
        hidden: ['STOCK'],
      },
      mobile: { ...base.mobile, hidden: ['ATTENTION'] },
    }
    const res = await PUT(putRequest(custom))
    expect(res.status).toBe(200)
    const stored = storedLayout()
    expect(stored).toEqual(parseDashboardLayout(custom))
    expect(stored.desktop.items.find((i: { id: string }) => i.id === 'ATTENTION')).toMatchObject({
      x: 6,
      y: 0,
      w: 6,
      h: 4,
    })
    expect(stored.desktop.hidden).toEqual(['STOCK'])
    expect(stored.mobile.hidden).toEqual(['ATTENTION'])
  })

  it('stores DbNull again when a v2 save is reset to defaults', async () => {
    const res = await PUT(putRequest(parseDashboardLayout(null)))
    expect(res.status).toBe(200)
    expect(mocks.staffUpdate).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      data: { dashboardLayout: 'DbNull' },
    })
  })
})
