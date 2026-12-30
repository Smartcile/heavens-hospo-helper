import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: {
    inventoryItem: { create: vi.fn() },
    collectionPartner: { findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))

import { POST } from './route'

function postReq(body: unknown, cookie?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/inventory', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.collectionPartner.findFirst.mockResolvedValue({ id: 'cp1' })
  prisma.inventoryItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'i-new',
    ...data,
  }))
})

describe('POST /api/admin/inventory — keg fields', () => {
  const base = { name: 'asahi keg', categoryId: 'c1' }

  it('requires session, create grant and permission', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await POST(postReq(base))).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq(base))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.create')

    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValueOnce(false)
    expect((await POST(postReq({ ...base, venueId: 'v1' }))).status).toBe(403)
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('refuses a multi-venue ALL VENUES write without a venueId (VENUE_REQUIRED 400)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await POST(postReq(base, 'admin-active-venue=all'))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('saves keg size, brand and collection partner', async () => {
    const res = await POST(
      postReq({
        ...base,
        kegSizeLitres: 50,
        kegBrand: ' ASAHI ',
        collectionPartnerId: 'cp1',
      }),
    )
    expect(res.status).toBe(201)
    expect(prisma.collectionPartner.findFirst).toHaveBeenCalledWith({
      where: { id: 'cp1', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.inventoryItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kegSizeLitres: 50,
        kegBrand: 'ASAHI',
        collectionPartnerId: 'cp1',
      }),
    })
  })

  it('defaults omitted or blank keg fields to null', async () => {
    const res = await POST(
      postReq({ ...base, kegSizeLitres: '', kegBrand: '   ', collectionPartnerId: '' }),
    )
    expect(res.status).toBe(201)
    expect(prisma.inventoryItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kegSizeLitres: null,
        kegBrand: null,
        collectionPartnerId: null,
      }),
    })
    expect(prisma.collectionPartner.findFirst).not.toHaveBeenCalled()
  })

  it('rejects invalid sizes, non-text brands and foreign partners with 400', async () => {
    for (const bad of [0, -1, 100.1, 101, 'abc']) {
      const res = await POST(postReq({ ...base, kegSizeLitres: bad }))
      expect(res.status, String(bad)).toBe(400)
    }

    const badBrand = await POST(postReq({ ...base, kegBrand: 42 }))
    expect(badBrand.status).toBe(400)

    prisma.collectionPartner.findFirst.mockResolvedValueOnce(null)
    const foreign = await POST(postReq({ ...base, collectionPartnerId: 'cp-other' }))
    expect(foreign.status).toBe(400)
    expect(await foreign.json()).toEqual({
      error: 'COLLECTION PARTNER MUST BE A LIVE COLLECTION PARTNER IN THIS VENUE',
    })
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })
})
