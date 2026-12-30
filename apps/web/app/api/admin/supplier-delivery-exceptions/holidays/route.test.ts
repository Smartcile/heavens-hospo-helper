import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  staffHasPermission,
  resolveScopedVenueId,
  deliveryTodayForVenue,
  defaultDeliveryRange,
  listSupplierDeliveryHolidays,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  deliveryTodayForVenue: vi.fn(),
  defaultDeliveryRange: vi.fn(),
  listSupplierDeliveryHolidays: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@/lib/supplier-deliveries.server', () => ({
  deliveryTodayForVenue,
  defaultDeliveryRange,
  listSupplierDeliveryHolidays,
}))

import { GET } from './route'

const getReq = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  deliveryTodayForVenue.mockResolvedValue('2026-11-15')
  defaultDeliveryRange.mockReturnValue({ from: '2026-11-15', to: '2027-11-14' })
  listSupplierDeliveryHolidays.mockResolvedValue([
    { date: '2026-12-25', name: 'CHRISTMAS DAY', isRegional: false },
    { date: '2027-02-06', name: 'WAITANGI DAY', isRegional: false },
  ])
})

describe('GET /api/admin/supplier-delivery-exceptions/holidays', () => {
  it('requires session, inventory view grant (not payroll) and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })

    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')
    guardAccess.mockResolvedValue(null)

    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq('venueId=v2'))).status).toBe(403)
    resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })

    staffHasPermission.mockResolvedValue(false)
    expect((await GET(getReq())).status).toBe(403)
    expect(staffHasPermission).toHaveBeenCalledWith('u1', 'v1', 'ops.inventory.view')
  })

  it('returns national + venue holidays in the range', async () => {
    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    expect(listSupplierDeliveryHolidays).toHaveBeenCalledWith({
      venueId: 'v1',
      from: '2026-11-15',
      to: '2027-11-14',
    })
    expect(await res.json()).toEqual({
      from: '2026-11-15',
      to: '2027-11-14',
      holidays: [
        { date: '2026-12-25', name: 'CHRISTMAS DAY', isRegional: false },
        { date: '2027-02-06', name: 'WAITANGI DAY', isRegional: false },
      ],
    })
  })

  it('rejects an invalid range', async () => {
    expect((await GET(getReq('from=not-a-date'))).status).toBe(400)
    expect(listSupplierDeliveryHolidays).not.toHaveBeenCalled()
  })
})
