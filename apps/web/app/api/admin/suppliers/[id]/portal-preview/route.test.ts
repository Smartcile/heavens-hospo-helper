import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission, loadSupplierPortalPayload } =
  vi.hoisted(() => ({
    prisma: { supplier: { findFirst: vi.fn() } },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    staffHasPermission: vi.fn(),
    loadSupplierPortalPayload: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/supplier-portal.server', () => ({ loadSupplierPortalPayload }))

import { GET } from './route'

const params = { params: { id: 's1' } }

const VIEW = {
  venueName: 'AKARANA WATERFRONT',
  supplier: {
    name: 'BIDFOOD',
    contact: 'JO',
    email: 'orders@bidfood.co.nz',
    phone: '0800 123',
    repName: 'JANE DOE',
    repRole: 'ACCOUNT MANAGER',
    repEmail: 'jane@bidfood.co.nz',
    repPhone: '021 555',
  },
  terms: {
    deliveryDays: [1, 4],
    orderingDays: [3],
    minimumDeliverySpend: 150,
    minimumOrderQty: 2.5,
    freightCharge: 20,
    freightFreeThreshold: 250,
    leadTimeDays: 2,
    deliveryWindowFrom: '06:00',
    deliveryWindowTo: '12:00',
    deliveryMethod: 'COURIER',
    orderCutoffDay: 2,
    orderCutoffTime: '15:00',
    orderingMethods: ['EMAIL', 'PORTAL'],
    orderingUrl: 'https://portal.example.com/order',
    orderingNotes: 'CALL BEFORE 8AM',
  },
  exceptions: [],
  orders: [],
  deliveries: [],
  guide: null,
}

function request(qs = '') {
  return new NextRequest(
    `http://localhost/api/admin/suppliers/s1/portal-preview${qs ? `?${qs}` : ''}`,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.supplier.findFirst.mockResolvedValue({ id: 's1', venueId: 'v1' })
  loadSupplierPortalPayload.mockResolvedValue(VIEW)
})

describe('GET /api/admin/suppliers/[id]/portal-preview', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET(request(), params)
    expect(res.status).toBe(401)
    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()
  })

  it('requires the view guard and view permission', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const denied = await GET(request(), params)
    expect(denied.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')
    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()

    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValue(false)
    const noGrant = await GET(request(), params)
    expect(noGrant.status).toBe(403)
    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()
  })

  it('forbids a venue the session cannot access', async () => {
    const res = await GET(request('venueId=v3'), params)
    expect(res.status).toBe(403)
    expect(staffHasPermission).not.toHaveBeenCalled()
    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()
    expect(loadSupplierPortalPayload).not.toHaveBeenCalled()
  })

  it('404s for a supplier outside the scoped venue (no-store)', async () => {
    prisma.supplier.findFirst.mockResolvedValue(null)

    const res = await GET(request('venueId=v2'), params)

    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(prisma.supplier.findFirst).toHaveBeenCalledWith({
      where: { id: 's1', venueId: 'v2', deletedAt: null },
      select: { id: true, venueId: true },
    })
    expect(staffHasPermission).toHaveBeenCalledWith('u1', 'v2', 'ops.inventory.view')
    expect(loadSupplierPortalPayload).not.toHaveBeenCalled()
  })

  it('returns the same whitelisted payload as the public route, no-store', async () => {
    const res = await GET(request('venueId=v1'), params)

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(loadSupplierPortalPayload).toHaveBeenCalledWith('s1', 'v1')
    expect(await res.json()).toEqual(VIEW)
  })

  it('404s when the loader cannot build a payload', async () => {
    loadSupplierPortalPayload.mockResolvedValue(null)
    const res = await GET(request('venueId=v1'), params)
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })
})
