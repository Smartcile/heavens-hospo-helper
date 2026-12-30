import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  staffHasPermission,
  requireScopedVenueId,
  deliveryTodayForVenue,
  deliverySupplierContext,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  requireScopedVenueId: vi.fn(),
  deliveryTodayForVenue: vi.fn(),
  deliverySupplierContext: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/venue-scope', () => ({ requireScopedVenueId }))
vi.mock('@/lib/supplier-deliveries.server', () => ({
  deliveryTodayForVenue,
  deliverySupplierContext,
}))

import { POST } from './route'

const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

const ICS = [
  'BEGIN:VCALENDAR',
  'BEGIN:VEVENT',
  'UID:drop-1',
  'DTSTART;VALUE=DATE:20261116',
  'SUMMARY:NO DELIVERY - HOLIDAY',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:drop-2',
  'DTSTART:20261117T060000Z',
  'DTEND:20261117T070000Z',
  'SUMMARY:EXTRA DROP',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  deliveryTodayForVenue.mockResolvedValue('2026-11-15')
  deliverySupplierContext.mockResolvedValue({
    supplier: { id: 's1', name: 'BIDFOOD', deliveryDays: [1, 4] },
    existingDates: ['2026-11-17'],
  })
})

describe('POST /api/admin/supplier-delivery-exceptions/ics', () => {
  const baseBody = { venueId: 'v1', supplierId: 's1', icsText: ICS }

  it('requires session, edit grant and strict venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(postReq(baseBody))).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })

    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq(baseBody))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.edit')
    guardAccess.mockResolvedValue(null)

    staffHasPermission.mockResolvedValue(false)
    expect((await POST(postReq(baseBody))).status).toBe(403)
    staffHasPermission.mockResolvedValue(true)

    requireScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(postReq(baseBody))).status).toBe(403)
    expect(requireScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'v1')
  })

  it('refuses ALL VENUES with no venueId (VENUE_REQUIRED 400)', async () => {
    requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    const res = await POST(postReq({ supplierId: 's1', icsText: ICS }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })
    expect(requireScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), null)
    expect(deliverySupplierContext).not.toHaveBeenCalled()
  })

  it('rejects a body that is not an iCalendar feed', async () => {
    const res = await POST(postReq({ ...baseBody, icsText: 'hello world' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/BEGIN:VCALENDAR/)
    expect(deliverySupplierContext).not.toHaveBeenCalled()
  })

  it('rejects a file over 100 KB', async () => {
    const res = await POST(postReq({ ...baseBody, icsText: `${ICS}\r\n${'X'.repeat(100_001)}` }))
    expect(res.status).toBe(413)
    expect(deliverySupplierContext).not.toHaveBeenCalled()
  })

  it('rejects a missing supplier or one outside the venue', async () => {
    expect((await POST(postReq({ ...baseBody, supplierId: '  ' }))).status).toBe(400)
    deliverySupplierContext.mockResolvedValueOnce(null)
    const res = await POST(postReq(baseBody))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'SUPPLIER NOT FOUND IN THIS VENUE' })
  })

  it('previews mapped candidates without writing anything', async () => {
    const res = await POST(postReq(baseBody))
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.from).toBe('2026-11-15')
    expect(data.to).toBe('2027-02-12')
    expect(requireScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'v1')
    expect(deliverySupplierContext).toHaveBeenCalledWith({ venueId: 'v1', supplierId: 's1' })
    expect(data.candidates).toEqual([
      {
        date: '2026-11-16',
        kind: 'NO_DELIVERY',
        timeFrom: null,
        timeTo: null,
        note: 'NO DELIVERY - HOLIDAY',
        title: 'NO DELIVERY - HOLIDAY',
        allDay: true,
        existing: false,
      },
      {
        date: '2026-11-17',
        kind: 'SPECIAL_DELIVERY',
        timeFrom: '06:00',
        timeTo: '07:00',
        note: 'EXTRA DROP',
        title: 'EXTRA DROP',
        allDay: false,
        existing: true,
      },
    ])
  })
})
