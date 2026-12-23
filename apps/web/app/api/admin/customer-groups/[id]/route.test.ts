import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  customerGroupView,
  validateParkingTypeLink,
  syncCustomerGroupToParking,
} = vi.hoisted(() => ({
  prisma: {
    customerGroup: { findFirst: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  customerGroupView: vi.fn((group: Record<string, unknown>) => ({
    id: group.id,
    name: group.name,
  })),
  validateParkingTypeLink: vi.fn(),
  syncCustomerGroupToParking: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@/lib/customer-groups.server', () => ({
  customerGroupInclude: {},
  customerGroupView,
  validateParkingTypeLink,
}))
vi.mock('@/lib/customer-group-parking.server', () => ({ syncCustomerGroupToParking }))

import { PUT } from './route'

const params = { params: { id: 'g1' } }

function putReq(body: unknown) {
  return { json: async () => body, nextUrl: new URL('http://localhost') } as unknown as NextRequest
}

const group = {
  id: 'g1',
  venueId: 'v1',
  name: 'GIFT CARDS',
  slug: 'gift-cards',
  kind: 'GIFT_CARD',
  description: null,
  colour: null,
  isActive: true,
  sortOrder: 999,
  areas: [{ area: 'CUSTOMERS' }, { area: 'GIFT_CARDS' }],
  parkingTypeId: null,
  swiftPosTypeActive: 4,
  swiftPosStatusActive: 1,
  swiftPosTypeRemoved: 9,
  swiftPosStatusRemoved: 0,
  swiftPosGroupCode: 0,
  exportEncoding: 'UTF8_BOM',
  _count: { memberships: 0 },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.customerGroup.findFirst.mockImplementation(
    async ({ where }: { where?: { id?: unknown } }) =>
      typeof where?.id === 'string' ? group : null,
  )
  prisma.customerGroup.update.mockResolvedValue(group)
  validateParkingTypeLink.mockResolvedValue({ ok: true })
  syncCustomerGroupToParking.mockResolvedValue({
    linked: false,
    parkingTypeId: null,
    synced: 0,
    deactivated: 0,
    skipped: 0,
  })
})

describe('PUT /api/admin/customer-groups/[id]', () => {
  it('preserves the saved SwiftPOS mapping and group scope when the fields are omitted', async () => {
    const res = await PUT(
      putReq({ venueId: 'v1', name: 'Gift Cards', kind: 'GIFT_CARD', areas: ['CUSTOMERS'] }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.customerGroup.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'g1' },
        data: expect.objectContaining({
          swiftPosTypeActive: 4,
          swiftPosStatusActive: 1,
          swiftPosTypeRemoved: 9,
          swiftPosStatusRemoved: 0,
          swiftPosGroupCode: 0,
          exportEncoding: 'UTF8_BOM',
        }),
      }),
    )
  })

  it('updates the group scope when explicitly provided (0 stays 0)', async () => {
    prisma.customerGroup.findFirst.mockImplementation(
      async ({ where }: { where?: { id?: unknown } }) =>
        typeof where?.id === 'string' ? { ...group, swiftPosGroupCode: null } : null,
    )
    const res = await PUT(
      putReq({ venueId: 'v1', name: 'Gift Cards', kind: 'GIFT_CARD', swiftPosGroupCode: 0 }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.customerGroup.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ swiftPosGroupCode: 0 }),
      }),
    )
  })

  it('returns 403 when the session is not allowed to edit', async () => {
    guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const res = await PUT(putReq({ venueId: 'v1', name: 'Gift Cards' }), params)
    expect(res.status).toBe(403)
    expect(prisma.customerGroup.update).not.toHaveBeenCalled()
  })
})
