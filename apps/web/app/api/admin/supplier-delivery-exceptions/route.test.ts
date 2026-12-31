import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  staffHasPermission,
  resolveScopedVenueId,
  requireScopedVenueId,
  deliveryTodayForVenue,
  defaultDeliveryRange,
  listSupplierDeliveryContext,
  listSupplierDeliveryHolidays,
  createSupplierDeliveryExceptions,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  requireScopedVenueId: vi.fn(),
  deliveryTodayForVenue: vi.fn(),
  defaultDeliveryRange: vi.fn(),
  listSupplierDeliveryContext: vi.fn(),
  listSupplierDeliveryHolidays: vi.fn(),
  createSupplierDeliveryExceptions: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId, requireScopedVenueId }))
vi.mock('@/lib/supplier-deliveries.server', () => ({
  deliveryTodayForVenue,
  defaultDeliveryRange,
  listSupplierDeliveryContext,
  listSupplierDeliveryHolidays,
  createSupplierDeliveryExceptions,
}))

import { GET, POST } from './route'

const getReq = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

const CONTEXT = {
  suppliers: [
    {
      id: 's1',
      name: 'BIDFOOD',
      isActive: true,
      deliveryDays: [1, 4],
      deliveryWindowFrom: '06:00',
      deliveryWindowTo: '12:00',
    },
  ],
  exceptions: [],
  deliveriesByDay: { '2026-11-16': [{ supplierId: 's1', status: 'REGULAR' }] },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  deliveryTodayForVenue.mockResolvedValue('2026-11-15')
  defaultDeliveryRange.mockReturnValue({ from: '2026-11-15', to: '2027-02-12' })
  listSupplierDeliveryContext.mockResolvedValue(CONTEXT)
  listSupplierDeliveryHolidays.mockResolvedValue([{ date: '2026-12-25', name: 'CHRISTMAS DAY', isRegional: false }])
  createSupplierDeliveryExceptions.mockResolvedValue({ ok: true, exceptions: [{ id: 'e1' }] })
})

describe('GET /api/admin/supplier-delivery-exceptions', () => {
  it('requires session, inventory view grant and venue scope', async () => {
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

  it('returns the range payload with suppliers, exceptions, day map, holidays and canEdit', async () => {
    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    expect(listSupplierDeliveryContext).toHaveBeenCalledWith({
      venueId: 'v1',
      from: '2026-11-15',
      to: '2027-02-12',
      supplierId: undefined,
    })
    expect(listSupplierDeliveryHolidays).toHaveBeenCalledWith({
      venueId: 'v1',
      from: '2026-11-15',
      to: '2027-02-12',
    })
    expect(await res.json()).toEqual({
      canEdit: true,
      from: '2026-11-15',
      to: '2027-02-12',
      suppliers: CONTEXT.suppliers,
      exceptions: [],
      deliveriesByDay: CONTEXT.deliveriesByDay,
      holidays: [{ date: '2026-12-25', name: 'CHRISTMAS DAY', isRegional: false }],
    })
  })

  it('passes explicit from/to and supplierId and reports canEdit=false for view-only users', async () => {
    staffHasPermission.mockImplementation(async (_id: string, _venue: string, key: string) => key !== 'ops.inventory.edit')
    const res = await GET(getReq('from=2026-11-01&to=2026-11-30&supplierId=s1'))
    expect(res.status).toBe(200)
    expect(listSupplierDeliveryContext).toHaveBeenCalledWith({
      venueId: 'v1',
      from: '2026-11-01',
      to: '2026-11-30',
      supplierId: 's1',
    })
    expect((await res.json()).canEdit).toBe(false)
  })

  it('rejects an invalid or over-long date range with 400', async () => {
    expect((await GET(getReq('from=2026-13-01'))).status).toBe(400)
    expect((await GET(getReq('from=2026-11-30&to=2026-11-01'))).status).toBe(400)
    expect((await GET(getReq('from=2025-01-01&to=2026-11-27'))).status).toBe(400)
    expect(listSupplierDeliveryContext).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/supplier-delivery-exceptions', () => {
  const body = { supplierId: 's1', dates: ['2026-11-16'], kind: 'NO_DELIVERY' }

  it('requires the inventory edit grant and strict venue scope', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq(body))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.edit')
    guardAccess.mockResolvedValue(null)

    staffHasPermission.mockResolvedValue(false)
    expect((await POST(postReq(body))).status).toBe(403)
    staffHasPermission.mockResolvedValue(true)

    requireScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(postReq({ ...body, venueId: 'v2' }))).status).toBe(403)
    expect(requireScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'v2')
    expect(resolveScopedVenueId).not.toHaveBeenCalled()
  })

  it('refuses ALL VENUES with no venueId (VENUE_REQUIRED 400)', async () => {
    requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    const res = await POST(postReq(body))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })
    expect(requireScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), null)
    expect(createSupplierDeliveryExceptions).not.toHaveBeenCalled()
  })

  it('rejects non-object bodies with 400', async () => {
    expect((await POST(postReq(null))).status).toBe(400)
    expect((await POST(postReq([]))).status).toBe(400)
    expect(createSupplierDeliveryExceptions).not.toHaveBeenCalled()
  })

  it('creates exceptions and returns 201', async () => {
    const res = await POST(postReq({ ...body, venueId: 'v1' }))
    expect(res.status).toBe(201)
    expect(requireScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'v1')
    expect(createSupplierDeliveryExceptions).toHaveBeenCalledWith({
      venueId: 'v1',
      raw: { ...body, venueId: 'v1' },
    })
    expect(await res.json()).toEqual({ exceptions: [{ id: 'e1' }] })
  })

  it('passes through 409 conflicts (with dates) and 422 validation errors', async () => {
    createSupplierDeliveryExceptions.mockResolvedValueOnce({
      ok: false,
      status: 409,
      error: 'EXCEPTION ALREADY EXISTS FOR 2026-11-16',
      conflicts: ['2026-11-16'],
    })
    const conflict = await POST(postReq(body))
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toEqual({
      error: 'EXCEPTION ALREADY EXISTS FOR 2026-11-16',
      conflicts: ['2026-11-16'],
    })

    createSupplierDeliveryExceptions.mockResolvedValueOnce({
      ok: false,
      status: 422,
      error: 'KIND MUST BE NO_DELIVERY, SPECIAL_DELIVERY OR CHANGED_TIME',
    })
    const invalid = await POST(postReq(body))
    expect(invalid.status).toBe(422)
    expect(await invalid.json()).toEqual({
      error: 'KIND MUST BE NO_DELIVERY, SPECIAL_DELIVERY OR CHANGED_TIME',
    })
  })
})
