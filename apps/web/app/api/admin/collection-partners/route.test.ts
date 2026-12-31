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
    collectionPartner: { findMany: vi.fn(), create: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    collectionPickup: { count: vi.fn() },
    supplier: { findFirst: vi.fn() },
    guide: { findFirst: vi.fn() },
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

const request = (qs = '') =>
  new NextRequest(`http://localhost/api/admin/collection-partners${qs ? `?${qs}` : ''}`)
const postReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/collection-partners', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

const PARTNER = {
  id: 'cp1',
  venueId: 'v1',
  name: 'KEGSTAR KEGS',
  email: 'collections@kegstar.example',
  phone: null,
  portalUrl: 'https://kegstar.example/collect',
  instructions: 'USE THE APP',
  supplierId: null,
  guideId: 'g1',
  isActive: true,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  deletedAt: null,
  supplier: null,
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

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.collectionPartner.findMany.mockResolvedValue([PARTNER])
  prisma.supplier.findFirst.mockResolvedValue({ id: 's1' })
  prisma.guide.findFirst.mockResolvedValue({ id: 'g1' })
  prisma.collectionPartner.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'cp-new',
    ...data,
    supplier: null,
    guide: null,
  }))
})

describe('GET /api/admin/collection-partners', () => {
  it('requires session, inventory view grant, venue scope and permission', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(request())).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(request())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')

    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValueOnce({ error: 'FORBIDDEN' })
    expect((await GET(request('venueId=v2'))).status).toBe(403)

    resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValueOnce(false)
    expect((await GET(request())).status).toBe(403)
    expect(staffHasPermission).toHaveBeenCalledWith('u1', 'v1', 'ops.inventory.view')
    expect(prisma.collectionPartner.findMany).not.toHaveBeenCalled()
  })

  it('returns venue partners with the published share link and strips the raw token', async () => {
    const res = await GET(request('venueId=v1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.collectionPartner.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null },
        orderBy: { name: 'asc' },
      }),
    )
    expect(body[0]).toMatchObject({
      id: 'cp1',
      name: 'KEGSTAR KEGS',
      guide: {
        id: 'g1',
        title: 'KEG PICKUP',
        status: 'PUBLISHED',
        shareEnabled: true,
        shareUrl: 'http://localhost/g/token-0123456789abcdef0123456789abcdef',
      },
      pickupGuideUrl: 'http://localhost/g/token-0123456789abcdef0123456789abcdef',
    })
    expect(body[0].guide).not.toHaveProperty('shareToken')
    expect(JSON.stringify(body)).not.toContain('shareToken')
  })

  it('omits the email pickup guide link for draft or unshared guides', async () => {
    prisma.collectionPartner.findMany.mockResolvedValueOnce([
      { ...PARTNER, id: 'cp2', guide: { ...PARTNER.guide, status: 'DRAFT' } },
      {
        ...PARTNER,
        id: 'cp3',
        guide: { ...PARTNER.guide, shareEnabled: false, shareToken: null },
      },
      { ...PARTNER, id: 'cp4', guide: { ...PARTNER.guide, deletedAt: new Date() } },
    ])

    const res = await GET(request())
    const body = await res.json()
    expect(body[0].pickupGuideUrl).toBeNull()
    expect(body[1].pickupGuideUrl).toBeNull()
    expect(body[1].guide.shareUrl).toBeNull()
    expect(body[2].guide).toBeNull()
    expect(body[2].pickupGuideUrl).toBeNull()
  })
})

describe('POST /api/admin/collection-partners', () => {
  it('requires session, create grant, strict venue scope and permission', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await POST(postReq({ name: 'X' }))).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ name: 'X' }))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.create')

    guardAccess.mockResolvedValue(null)
    requireScopedVenueId.mockReturnValueOnce({ error: 'VENUE_REQUIRED' })
    const allVenues = await POST(postReq({ name: 'X' }))
    expect(allVenues.status).toBe(400)
    expect(await allVenues.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })

    requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValueOnce(false)
    expect((await POST(postReq({ name: 'X', venueId: 'v1' }))).status).toBe(403)
    expect(prisma.collectionPartner.create).not.toHaveBeenCalled()
  })

  it('rejects non-object bodies and invalid fields with 400', async () => {
    expect((await POST(postReq(null))).status).toBe(400)
    expect((await POST(postReq([]))).status).toBe(400)

    for (const body of [
      { venueId: 'v1' },
      { venueId: 'v1', name: '  ' },
      { venueId: 'v1', name: 'X', email: 'not-an-email' },
      { venueId: 'v1', name: 'X', portalUrl: 'javascript:alert(1)' },
      { venueId: 'v1', name: 'X', isActive: 'yes' },
    ]) {
      const res = await POST(postReq(body))
      expect(res.status, JSON.stringify(body)).toBe(400)
    }
    expect(prisma.collectionPartner.create).not.toHaveBeenCalled()
  })

  it('requires linked supplier and guide to belong to the scoped venue', async () => {
    prisma.supplier.findFirst.mockResolvedValueOnce(null)
    const badSupplier = await POST(
      postReq({ venueId: 'v1', name: 'X', supplierId: 's-other' }),
    )
    expect(badSupplier.status).toBe(400)
    expect(prisma.supplier.findFirst).toHaveBeenCalledWith({
      where: { id: 's-other', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })

    prisma.supplier.findFirst.mockResolvedValue({ id: 's1' })
    prisma.guide.findFirst.mockResolvedValueOnce(null)
    const badGuide = await POST(postReq({ venueId: 'v1', name: 'X', supplierId: 's1', guideId: 'g9' }))
    expect(badGuide.status).toBe(400)
    expect(prisma.guide.findFirst).toHaveBeenCalledWith({
      where: { id: 'g9', venueId: 'v1', deletedAt: null, guideType: 'SUPPLIER_INFO' },
      select: { id: true },
    })
    expect(prisma.collectionPartner.create).not.toHaveBeenCalled()
  })

  it('creates the partner in the scoped venue with defaults and returns 201', async () => {
    const res = await POST(
      postReq({
        venueId: 'v1',
        name: ' kegstar ',
        email: ' collections@kegstar.example ',
        phone: ' 09 555 ',
        portalUrl: ' https://kegstar.example/collect ',
        instructions: ' USE THE APP ',
        supplierId: 's1',
        guideId: 'g1',
        isActive: false,
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(requireScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'v1')
    expect(prisma.collectionPartner.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        name: 'KEGSTAR',
        email: 'collections@kegstar.example',
        phone: '09 555',
        portalUrl: 'https://kegstar.example/collect',
        instructions: 'USE THE APP',
        supplierId: 's1',
        guideId: 'g1',
        isActive: false,
      },
      include: expect.objectContaining({ supplier: expect.any(Object), guide: expect.any(Object) }),
    })
    expect(body.id).toBe('cp-new')
    expect(body.name).toBe('KEGSTAR')
  })
})
