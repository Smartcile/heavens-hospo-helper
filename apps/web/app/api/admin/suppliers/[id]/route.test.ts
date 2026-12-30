import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    supplier: { findFirst: vi.fn(), update: vi.fn() },
    guide: { findFirst: vi.fn() },
    supplierGroup: { findMany: vi.fn() },
    supplierGroupMember: { deleteMany: vi.fn(), createMany: vi.fn() },
    supplierOrderingAccount: { updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))

import { PUT } from './route'
import { DELETE } from './route'

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)
const params = { params: { id: 's1' } }

describe('PUT /api/admin/suppliers/[id] drop-off guide', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    prisma.supplier.findFirst.mockResolvedValue({ id: 's1', venueId: 'v1' })
    prisma.guide.findFirst.mockResolvedValue({ id: 'g1' })
    prisma.supplier.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 's1',
      ...data,
      dropOffGuide: null,
    }))
  })

  it('assigns a live SUPPLIER_INFO guide from the same venue', async () => {
    const res = await PUT(req({ dropOffGuideId: 'g1' }), params)

    expect(res.status).toBe(200)
    expect(prisma.guide.findFirst).toHaveBeenCalledWith({
      where: { id: 'g1', venueId: 'v1', deletedAt: null, guideType: 'SUPPLIER_INFO' },
      select: { id: true },
    })
    expect(prisma.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ dropOffGuideId: 'g1' }) }),
    )
  })

  it('allows a DRAFT guide (the UI warns to publish it)', async () => {
    const res = await PUT(req({ dropOffGuideId: 'g1' }), params)

    expect(res.status).toBe(200)
    expect(prisma.supplier.update).toHaveBeenCalled()
  })

  it('rejects a guide that is not a live SUPPLIER_INFO guide in this venue', async () => {
    prisma.guide.findFirst.mockResolvedValue(null)

    const res = await PUT(req({ dropOffGuideId: 'g-cross-venue' }), params)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.error).toMatch(/SUPPLIER INFO GUIDE/)
    expect(prisma.supplier.update).not.toHaveBeenCalled()
  })

  it('clears the link with a null id', async () => {
    const res = await PUT(req({ dropOffGuideId: null }), params)

    expect(res.status).toBe(200)
    expect(prisma.guide.findFirst).not.toHaveBeenCalled()
    expect(prisma.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ dropOffGuideId: null }) }),
    )
  })

  it('leaves the link untouched when the field is omitted', async () => {
    await PUT(req({ notes: 'NEW NOTE' }), params)

    expect(prisma.guide.findFirst).not.toHaveBeenCalled()
    expect(prisma.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { notes: 'NEW NOTE' } }),
    )
  })

  it('still blocks a manager editing another venue’s supplier', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v-other' } })

    const res = await PUT(req({ dropOffGuideId: 'g1' }), params)

    expect(res.status).toBe(403)
    expect(prisma.supplier.update).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/suppliers/[id] ordering terms', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    prisma.supplier.findFirst.mockResolvedValue({
      id: 's1',
      venueId: 'v1',
      deliveryWindowFrom: null,
      deliveryWindowTo: null,
      orderCutoffDay: null,
      orderCutoffTime: null,
    })
    prisma.guide.findFirst.mockResolvedValue({ id: 'g1' })
    prisma.supplierGroup.findMany.mockResolvedValue([])
    prisma.supplier.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 's1',
      ...data,
      dropOffGuide: null,
    }))
  })

  it('updates every term and representative field', async () => {
    const res = await PUT(
      req({
        deliveryDays: [4, 1, 1],
        orderingDays: [2],
        minimumDeliverySpend: '150.25',
        minimumOrderQty: 2.5,
        freightCharge: 0,
        freightFreeThreshold: '250',
        repName: 'Jane',
        repRole: 'Rep',
        repEmail: 'jane@x',
        repPhone: '021',
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          deliveryDays: [1, 4],
          orderingDays: [2],
          minimumDeliverySpend: 150.25,
          minimumOrderQty: 2.5,
          freightCharge: 0,
          freightFreeThreshold: 250,
          repName: 'Jane',
          repRole: 'Rep',
          repEmail: 'jane@x',
          repPhone: '021',
        },
      }),
    )
  })

  it('clears fields with null, [] or blank strings', async () => {
    const res = await PUT(
      req({
        deliveryDays: null,
        orderingDays: [],
        minimumDeliverySpend: null,
        minimumOrderQty: '',
        freightCharge: null,
        freightFreeThreshold: null,
        repName: '',
        repRole: null,
        repEmail: '  ',
        repPhone: null,
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          deliveryDays: [],
          orderingDays: [],
          minimumDeliverySpend: null,
          minimumOrderQty: null,
          freightCharge: null,
          freightFreeThreshold: null,
          repName: null,
          repRole: null,
          repEmail: null,
          repPhone: null,
        },
      }),
    )
  })

  it('leaves omitted terms untouched and keeps drop-off-only saves single-field', async () => {
    await PUT(req({ notes: 'NEW NOTE' }), params)
    expect(prisma.supplier.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { notes: 'NEW NOTE' } }),
    )

    await PUT(req({ dropOffGuideId: 'g1' }), params)
    expect(prisma.supplier.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { dropOffGuideId: 'g1' } }),
    )
  })

  it('replaces master-group memberships in a transaction and clears with []', async () => {
    prisma.supplierGroup.findMany.mockResolvedValue([{ id: 'g1' }, { id: 'g2' }])
    prisma.supplierGroupMember.deleteMany.mockResolvedValue({ count: 1 })
    prisma.supplierGroupMember.createMany.mockResolvedValue({ count: 2 })
    prisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          supplierGroupMember: {
            deleteMany: prisma.supplierGroupMember.deleteMany,
            createMany: prisma.supplierGroupMember.createMany,
          },
          supplier: { update: prisma.supplier.update },
        }),
    )

    const res = await PUT(req({ groupIds: ['g1', 'g2', 'g1'] }), params)

    expect(res.status).toBe(200)
    expect(prisma.supplierGroup.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['g1', 'g2'] }, venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.supplierGroupMember.deleteMany).toHaveBeenCalledWith({
      where: { supplierId: 's1' },
    })
    expect(prisma.supplierGroupMember.createMany).toHaveBeenCalledWith({
      data: [
        { supplierId: 's1', supplierGroupId: 'g1' },
        { supplierId: 's1', supplierGroupId: 'g2' },
      ],
    })
    expect(prisma.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 's1' } }),
    )

    prisma.supplierGroupMember.createMany.mockClear()
    const cleared = await PUT(req({ groupIds: [] }), params)
    expect(cleared.status).toBe(200)
    expect(prisma.supplierGroup.findMany).toHaveBeenCalledTimes(1)
    expect(prisma.supplierGroupMember.deleteMany).toHaveBeenCalledTimes(2)
    expect(prisma.supplierGroupMember.createMany).not.toHaveBeenCalled()
  })

  it('leaves groups untouched on a drop-off-only save and rejects foreign/invalid groupIds', async () => {
    await PUT(req({ dropOffGuideId: 'g1' }), params)
    expect(prisma.supplierGroupMember.deleteMany).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()

    expect((await PUT(req({ groupIds: ['g1'] }), params)).status).toBe(400)
    prisma.supplierGroup.findMany.mockResolvedValue([{ id: 'g1' }])
    expect((await PUT(req({ groupIds: ['g1', 'g-dead'] }), params)).status).toBe(400)
    expect((await PUT(req({ groupIds: 'g1' }), params)).status).toBe(400)
    expect(prisma.supplierGroupMember.deleteMany).not.toHaveBeenCalled()
  })

  it('updates and clears timing and ordering fields', async () => {
    const res = await PUT(
      req({
        leadTimeDays: '2',
        deliveryWindowFrom: '06:00',
        deliveryWindowTo: '12:00',
        deliveryMethod: 'COURIER',
        orderCutoffDay: 2,
        orderCutoffTime: '15:00',
        orderingMethods: ['PORTAL', 'EMAIL', 'EMAIL'],
        orderingUrl: ' https://portal.example.com/order ',
        orderingNotes: '  Call before 8am ',
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          leadTimeDays: 2,
          deliveryWindowFrom: '06:00',
          deliveryWindowTo: '12:00',
          deliveryMethod: 'COURIER',
          orderCutoffDay: 2,
          orderCutoffTime: '15:00',
          orderingMethods: ['EMAIL', 'PORTAL'],
          orderingUrl: 'https://portal.example.com/order',
          orderingNotes: 'Call before 8am',
        },
      }),
    )

    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    prisma.supplier.findFirst.mockResolvedValue({
      id: 's1',
      venueId: 'v1',
      deliveryWindowFrom: '06:00',
      deliveryWindowTo: '12:00',
      orderCutoffDay: 2,
      orderCutoffTime: '15:00',
    })
    prisma.supplier.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 's1',
      ...data,
    }))
    const cleared = await PUT(
      req({
        leadTimeDays: null,
        deliveryWindowFrom: '',
        deliveryWindowTo: null,
        deliveryMethod: '',
        orderCutoffDay: null,
        orderCutoffTime: '',
        orderingMethods: null,
        orderingUrl: '',
        orderingNotes: '  ',
      }),
      params,
    )
    expect(cleared.status).toBe(200)
    expect(prisma.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          leadTimeDays: null,
          deliveryWindowFrom: null,
          deliveryWindowTo: null,
          deliveryMethod: null,
          orderCutoffDay: null,
          orderCutoffTime: null,
          orderingMethods: [],
          orderingUrl: null,
          orderingNotes: null,
        },
      }),
    )
  })

  it('merges partial window and cut-off patches with the stored pair', async () => {
    prisma.supplier.findFirst.mockResolvedValue({
      id: 's1',
      venueId: 'v1',
      deliveryWindowFrom: '06:00',
      deliveryWindowTo: '12:00',
      orderCutoffDay: 2,
      orderCutoffTime: '15:00',
    })

    const window = await PUT(req({ deliveryWindowTo: '10:00' }), params)
    expect(window.status).toBe(200)
    expect(prisma.supplier.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { deliveryWindowTo: '10:00' } }),
    )

    const cutoffTime = await PUT(req({ orderCutoffTime: '16:00' }), params)
    expect(cutoffTime.status).toBe(200)
    expect(prisma.supplier.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { orderCutoffTime: '16:00' } }),
    )

    const cutoffDay = await PUT(req({ orderCutoffDay: 3 }), params)
    expect(cutoffDay.status).toBe(200)
    expect(prisma.supplier.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { orderCutoffDay: 3 } }),
    )

    // Clearing one half of either pair against a stored half is refused.
    expect((await PUT(req({ deliveryWindowFrom: null }), params)).status).toBe(400)
    expect((await PUT(req({ orderCutoffDay: null }), params)).status).toBe(400)
  })

  it('strips the portal token hash from the update response and adds derived flags', async () => {
    prisma.supplier.update.mockResolvedValueOnce({
      id: 's1',
      name: 'BIDFOOD',
      portalShareEnabled: true,
      portalShareCreatedAt: new Date('2026-12-01T10:00:00.000Z'),
      portalShareTokenHash: 'HASH-SECRET-TOKEN',
      dropOffGuide: null,
    })

    const res = await PUT(req({ notes: 'NEW NOTE' }), params)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({
      id: 's1',
      portalEnabled: true,
      portalSharedAt: '2026-12-01T10:00:00.000Z',
    })
    expect(JSON.stringify(body)).not.toMatch(
      /portalShareTokenHash|portalShareEnabled|portalShareCreatedAt|HASH-SECRET-TOKEN/,
    )
  })

  it('rejects a partial first window or cut-off when nothing is stored', async () => {
    expect((await PUT(req({ deliveryWindowFrom: '06:00' }), params)).status).toBe(400)
    expect((await PUT(req({ orderCutoffDay: 2 }), params)).status).toBe(400)
    expect(prisma.supplier.update).not.toHaveBeenCalled()
  })

  it('rejects invalid weekdays, money, timing and ordering fields with 400 and does not update', async () => {
    const cases: Record<string, unknown>[] = [
      { deliveryDays: [9] },
      { orderingDays: [1.5] },
      { orderingDays: 'MON' },
      { minimumDeliverySpend: -5 },
      { minimumOrderQty: 'abc' },
      { freightCharge: 'Infinity' },
      { freightFreeThreshold: -0.01 },
      { leadTimeDays: -1 },
      { leadTimeDays: '1.5' },
      { deliveryWindowFrom: '6:00', deliveryWindowTo: '12:00' },
      { deliveryWindowFrom: '12:00', deliveryWindowTo: '06:00' },
      { deliveryWindowFrom: '06:00' },
      { deliveryMethod: 'DRONE' },
      { orderCutoffDay: 7, orderCutoffTime: '15:00' },
      { orderCutoffDay: 2 },
      { orderCutoffTime: '3pm' },
      { orderingMethods: ['DRONE'] },
      { orderingMethods: 'EMAIL' },
      { orderingUrl: 'portal.example.com' },
    ]
    for (const body of cases) {
      const res = await PUT(req(body), params)
      const json = await res.json()
      expect(res.status).toBe(400)
      expect(json.error).toBeTruthy()
    }
    expect(prisma.supplier.update).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/admin/suppliers/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    prisma.supplier.findFirst.mockResolvedValue({ id: 's1', venueId: 'v1' })
    prisma.supplier.update.mockResolvedValue({ id: 's1' })
  })

  it('soft-deletes a live supplier and its live ordering accounts', async () => {
    prisma.supplierOrderingAccount.updateMany.mockResolvedValue({ count: 1 })
    const res = await DELETE(req({}), params)

    expect(res.status).toBe(200)
    expect(prisma.supplier.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.supplierOrderingAccount.updateMany).toHaveBeenCalledWith({
      where: { supplierId: 's1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
  })
})
