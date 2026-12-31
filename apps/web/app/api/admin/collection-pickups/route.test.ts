import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  staffHasPermission,
  resolveScopedVenueId,
  requireScopedVenueId,
} = vi.hoisted(() => ({
  prisma: {
    collectionPickup: { findMany: vi.fn(), create: vi.fn() },
    collectionPartner: { findFirst: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  requireScopedVenueId: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId, requireScopedVenueId }))

import { GET, POST } from './route'

const getReq = (qs = '') =>
  new NextRequest(`http://localhost/api/admin/collection-pickups${qs ? `?${qs}` : ''}`)
const postReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/collection-pickups', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

const PARTNER = {
  id: 'cp1',
  venueId: 'v1',
  name: 'KEGSTAR',
  email: null,
  phone: null,
  portalUrl: null,
  instructions: null,
  supplierId: 's1',
  guideId: 'g1',
  isActive: true,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
  supplier: { id: 's1', name: 'ASAHI', email: 'info@asahi.example', repEmail: 'rep@asahi.example' },
  guide: {
    id: 'g1',
    title: 'KEG PICKUP',
    status: 'PUBLISHED',
    guideType: 'SUPPLIER_INFO',
    deletedAt: null,
    shareEnabled: true,
    shareToken: 'token-0123456789abcdef0123456789abcdef',
  },
}

const PICKUP = {
  id: 'p1',
  venueId: 'v1',
  partnerId: 'cp1',
  status: 'REQUESTED',
  pickupDate: new Date('2026-12-31T00:00:00.000Z'),
  reference: 'PO-1',
  notes: null,
  createdById: 'u1',
  bookedAt: null,
  collectedAt: null,
  cancelledAt: null,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  deletedAt: null,
  partner: PARTNER,
  lines: [
    {
      id: 'l1',
      pickupId: 'p1',
      inventoryItemId: 'i1',
      qty: 3,
      note: null,
      inventoryItem: {
        id: 'i1',
        name: 'ASAHI 50L',
        unit: 'EA',
        kegSizeLitres: 50,
        kegBrand: 'ASAHI',
        deletedAt: null,
      },
    },
  ],
  createdBy: { id: 'u1', firstName: 'ADA', lastName: 'LOVELACE' },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.collectionPickup.findMany.mockResolvedValue([PICKUP])
  prisma.collectionPartner.findFirst.mockResolvedValue({ id: 'cp1' })
  prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'i1' }])
  prisma.collectionPickup.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...PICKUP,
    ...data,
    partner: PARTNER,
    lines: PICKUP.lines,
    createdBy: PICKUP.createdBy,
  }))
})

describe('GET /api/admin/collection-pickups', () => {
  it('requires session, inventory view grant, venue scope and permission', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(getReq())).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')

    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValueOnce({ error: 'FORBIDDEN' })
    expect((await GET(getReq('venueId=v2'))).status).toBe(403)

    resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValueOnce(false)
    expect((await GET(getReq())).status).toBe(403)
    expect(prisma.collectionPickup.findMany).not.toHaveBeenCalled()
  })

  it('returns pickups newest first with partner guide link, item keg fields and creator name', async () => {
    const res = await GET(getReq('venueId=v1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.collectionPickup.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null },
        orderBy: { createdAt: 'desc' },
      }),
    )
    expect(body[0]).toMatchObject({
      id: 'p1',
      status: 'REQUESTED',
      createdBy: { id: 'u1', name: 'ADA LOVELACE' },
      partner: {
        id: 'cp1',
        pickupGuideUrl: 'http://localhost/g/token-0123456789abcdef0123456789abcdef',
      },
      lines: [
        expect.objectContaining({
          inventoryItemId: 'i1',
          qty: 3,
          inventoryItem: expect.objectContaining({
            name: 'ASAHI 50L',
            kegSizeLitres: 50,
            kegBrand: 'ASAHI',
            deletedAt: null,
          }),
        }),
      ],
    })
    expect(JSON.stringify(body)).not.toContain('shareToken')
  })
})

describe('POST /api/admin/collection-pickups', () => {
  const validBody = {
    venueId: 'v1',
    partnerId: 'cp1',
    pickupDate: '2026-12-31',
    reference: ' PO-1 ',
    notes: ' ',
    lines: [{ inventoryItemId: 'i1', qty: 3 }],
  }

  it('requires session, create grant, strict venue scope and permission', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await POST(postReq(validBody))).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq(validBody))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.create')

    guardAccess.mockResolvedValue(null)
    requireScopedVenueId.mockReturnValueOnce({ error: 'VENUE_REQUIRED' })
    const all = await POST(postReq({ ...validBody, venueId: undefined }))
    expect(all.status).toBe(400)
    expect(await all.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })

    requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValueOnce(false)
    expect((await POST(postReq(validBody))).status).toBe(403)
    expect(prisma.collectionPickup.create).not.toHaveBeenCalled()
  })

  it('rejects invalid bodies, missing or foreign partners, bad dates and bad lines', async () => {
    expect((await POST(postReq(null))).status).toBe(400)
    expect((await POST(postReq({ venueId: 'v1' }))).status).toBe(400)
    expect((await POST(postReq({ venueId: 'v1', partnerId: 'cp1', lines: [] }))).status).toBe(400)

    prisma.collectionPartner.findFirst.mockResolvedValueOnce(null)
    expect((await POST(postReq(validBody))).status).toBe(400)

    prisma.collectionPartner.findFirst.mockResolvedValue({ id: 'cp1' })
    expect(
      (await POST(postReq({ ...validBody, pickupDate: '2026-02-30' }))).status,
    ).toBe(400)
    expect((await POST(postReq({ ...validBody, lines: [{ inventoryItemId: 'i1', qty: 0 }] }))).status).toBe(400)

    prisma.inventoryItem.findMany.mockResolvedValueOnce([])
    const foreign = await POST(postReq(validBody))
    expect(foreign.status).toBe(400)
    expect(await foreign.json()).toEqual({
      error: 'PICKUP LINES MUST BE LIVE ITEMS IN THIS VENUE',
    })
    expect(prisma.collectionPickup.create).not.toHaveBeenCalled()
  })

  it('creates a REQUESTED pickup with lines and creator', async () => {
    const res = await POST(postReq(validBody))
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(prisma.collectionPartner.findFirst).toHaveBeenCalledWith({
      where: { id: 'cp1', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['i1'] }, venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.collectionPickup.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        partnerId: 'cp1',
        pickupDate: new Date('2026-12-31T00:00:00.000Z'),
        reference: 'PO-1',
        notes: null,
        createdById: 'u1',
        lines: { create: [{ inventoryItemId: 'i1', qty: 3, note: null }] },
      },
      include: expect.any(Object),
    })
    expect(body.id).toBe('p1')
    expect(body.createdBy).toEqual({ id: 'u1', name: 'ADA LOVELACE' })
  })
})
