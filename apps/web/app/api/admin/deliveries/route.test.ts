import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'

const { getServerSession, guardAccess, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    delivery: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    deliveryItem: { createMany: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    deliveryCapture: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    supplier: { findMany: vi.fn(), findFirst: vi.fn() },
    venue: { findUnique: vi.fn() },
    hsAlert: { createMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { GET, POST } from './route'

const SESSION = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } }

function post(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/deliveries', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function line(overrides: Record<string, unknown> = {}) {
  return {
    inventoryItemId: 'i1',
    itemName: 'MILK',
    storageType: 'CHILLED',
    qty: 10,
    unit: 'L',
    temp: 4,
    disposition: 'ACCEPTED',
    ...overrides,
  }
}

const CAPTURE = {
  id: 'c1',
  status: 'PENDING',
  supplierId: 's1',
  supplierName: 'BIDFOOD',
  capturedAt: new Date('2026-12-14T20:00:00Z'),
  photoUrls: ['delivery-captures/v1/2026-12-14/page-1.jpg', 'delivery-captures/v1/2026-12-14/page-2.jpg'],
  note: 'THREE BOXES',
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(SESSION)
  guardAccess.mockResolvedValue(null)
  prisma.delivery.findMany.mockResolvedValue([])
  prisma.inventoryItem.findMany.mockResolvedValue([])
  prisma.supplier.findMany.mockResolvedValue([])
  prisma.deliveryCapture.findMany.mockResolvedValue([])
  prisma.supplier.findFirst.mockResolvedValue({ id: 's1', name: 'BIDFOOD' })
  prisma.delivery.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'd1',
    ...data,
  }))
  prisma.deliveryItem.createMany.mockResolvedValue({ count: 1 })
  prisma.deliveryItem.findMany.mockResolvedValue([])
  prisma.deliveryItem.updateMany.mockResolvedValue({ count: 1 })
  prisma.deliveryCapture.findFirst.mockResolvedValue(null)
  prisma.deliveryCapture.updateMany.mockResolvedValue({ count: 1 })
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
})

describe('GET /api/admin/deliveries', () => {
  it('lists PENDING captures separately from deliveries and hides storage paths', async () => {
    prisma.delivery.findMany.mockResolvedValue([
      {
        id: 'd1',
        supplierName: 'BIDFOOD',
        deliveredAt: new Date('2026-12-14T20:00:00Z'),
        photoUrls: ['delivery-captures/v1/2026-12-14/page-1.jpg'],
        items: [],
      },
    ])
    prisma.deliveryCapture.findMany.mockResolvedValue([
      {
        id: 'c1',
        capturedAt: new Date('2026-12-14T20:00:00Z'),
        supplierId: 's1',
        supplierName: 'BIDFOOD',
        supplier: { id: 's1', name: 'BIDFOOD' },
        staff: { id: 'st1', firstName: 'ALEX', lastName: 'CHEN' },
        note: 'THREE BOXES',
        status: 'PENDING',
        photoUrls: ['delivery-captures/v1/2026-12-14/a.jpg', 'delivery-captures/v1/2026-12-14/b.jpg'],
      },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/deliveries?venueId=v1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    // Evidence paths never leave the server — deliveries and captures both
    // expose only a count for the private photo route.
    expect(body.deliveries).toHaveLength(1)
    expect(body.deliveries[0].photoCount).toBe(1)
    expect(body.deliveries[0].photoUrls).toBeUndefined()
    expect(body.captures).toHaveLength(1)
    expect(body.captures[0].photoCount).toBe(2)
    expect(body.captures[0].photoUrls).toBeUndefined()
    expect(body.todayKey).toBe(formatDateKey(getTodayDate('Pacific/Auckland')))
    expect(prisma.venue.findUnique).toHaveBeenCalledWith({
      where: { id: 'v1' },
      select: { timezone: true },
    })
    expect(prisma.deliveryCapture.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', status: 'PENDING', deletedAt: null } }),
    )
  })
})

describe('POST /api/admin/deliveries (capture completion)', () => {
  it('copies the capture photos, supplier and goods-in time onto the receipt and links COMPLETED', async () => {
    prisma.deliveryCapture.findFirst.mockResolvedValue(CAPTURE)

    const res = await POST(post({ venueId: 'v1', fromCaptureId: 'c1', items: [line()] }))
    expect(res.status).toBe(201)

    expect(prisma.delivery.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        supplierId: 's1',
        supplierName: 'BIDFOOD',
        deliveredAt: CAPTURE.capturedAt,
        notes: 'THREE BOXES',
        photoUrls: CAPTURE.photoUrls,
      }),
    })
    // The API response exposes a count, never the private storage paths.
    const body = await res.json()
    expect(body.photoCount).toBe(2)
    expect(body.photoUrls).toBeUndefined()
    expect(prisma.deliveryCapture.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', status: 'PENDING', deletedAt: null },
      data: expect.objectContaining({
        status: 'COMPLETED',
        deliveryId: 'd1',
        reviewedById: 'u1',
        reviewedAt: expect.any(Date),
      }),
    })
    // The capture itself never raises an H&S alert — only failed lines do.
    expect(prisma.hsAlert.createMany).not.toHaveBeenCalled()
  })

  it('lets the COMPLETE form clear the prefilled supplier and note', async () => {
    prisma.deliveryCapture.findFirst.mockResolvedValue(CAPTURE)

    const res = await POST(
      post({
        venueId: 'v1',
        fromCaptureId: 'c1',
        supplierId: null,
        supplierName: null,
        notes: null,
        items: [line()],
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()
    expect(prisma.delivery.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        supplierId: null,
        supplierName: 'UNKNOWN SUPPLIER',
        notes: null,
      }),
    })
  })

  it('prefers explicitly typed values over the capture prefill', async () => {
    prisma.deliveryCapture.findFirst.mockResolvedValue(CAPTURE)

    await POST(
      post({
        venueId: 'v1',
        fromCaptureId: 'c1',
        supplierId: null,
        supplierName: 'NEW SUPPLIER',
        notes: 'TYPED NOTE',
        items: [line()],
      }),
    )
    expect(prisma.delivery.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        supplierName: 'NEW SUPPLIER',
        notes: 'TYPED NOTE',
      }),
    })
  })

  it('404s an unknown capture and 409s one already reviewed', async () => {
    prisma.deliveryCapture.findFirst.mockResolvedValue(null)
    const missing = await POST(post({ venueId: 'v1', fromCaptureId: 'c9', items: [line()] }))
    expect(missing.status).toBe(404)
    expect(prisma.delivery.create).not.toHaveBeenCalled()

    prisma.deliveryCapture.findFirst.mockResolvedValue({ ...CAPTURE, status: 'DISMISSED' })
    const reviewed = await POST(post({ venueId: 'v1', fromCaptureId: 'c1', items: [line()] }))
    expect(reviewed.status).toBe(409)
    expect((await reviewed.json()).error).toBe('CAPTURE ALREADY REVIEWED')
    expect(prisma.delivery.create).not.toHaveBeenCalled()
  })

  it('rolls the receipt back when a racing reviewer claims the capture first', async () => {
    prisma.deliveryCapture.findFirst.mockResolvedValue(CAPTURE)
    prisma.deliveryCapture.updateMany.mockResolvedValue({ count: 0 })

    const res = await POST(post({ venueId: 'v1', fromCaptureId: 'c1', items: [line()] }))
    expect(res.status).toBe(409)
    expect(prisma.deliveryItem.updateMany).toHaveBeenCalledWith({
      where: { deliveryId: 'd1' },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.delivery.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('still records a normal delivery with no photos when no capture is supplied', async () => {
    const res = await POST(post({ venueId: 'v1', items: [line()] }))
    expect(res.status).toBe(201)
    expect(prisma.deliveryCapture.findFirst).not.toHaveBeenCalled()
    expect(prisma.delivery.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ photoUrls: [] }),
    })
    expect(prisma.deliveryCapture.updateMany).not.toHaveBeenCalled()
  })

  it('binds a manager to their own venue', async () => {
    getServerSession.mockResolvedValue({ user: { ...SESSION.user, role: 'MANAGER' } })
    const res = await POST(post({ venueId: 'v2', items: [line()] }))
    // A MANAGER is forced onto their own venue, never the posted one.
    expect(res.status).toBe(201)
    expect(prisma.delivery.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ venueId: 'v1' }),
    })
  })
})
