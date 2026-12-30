import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    supplier: { findMany: vi.fn(), create: vi.fn() },
    supplierGroup: { findMany: vi.fn() },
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

import { GET, POST } from './route'

const request = (venueId?: string) =>
  new NextRequest(`http://localhost/api/admin/suppliers${venueId ? `?venueId=${venueId}` : ''}`)

const postRequest = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/suppliers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

describe('/api/admin/suppliers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    prisma.supplier.findMany.mockResolvedValue([
      {
        id: 's1',
        name: 'BIDFOOD',
        venueId: 'v1',
        deliveryDays: [1, 4],
        orderingDays: [3],
        minimumDeliverySpend: 150,
        minimumOrderQty: 2,
        freightCharge: 20,
        freightFreeThreshold: 250,
        repName: 'JANE DOE',
        repRole: 'ACCOUNT MANAGER',
        repEmail: 'jane@bidfood.co.nz',
        repPhone: '0800 123',
        portalShareEnabled: true,
        portalShareCreatedAt: new Date('2026-12-01T10:00:00.000Z'),
        portalShareTokenHash: 'HASH-SECRET-TOKEN',
        dropOffGuide: { id: 'g1', title: 'BIDFOOD DROP-OFF', status: 'PUBLISHED', guideType: 'SUPPLIER_INFO', deletedAt: null },
        supplierGroups: [
          {
            supplierGroup: {
              id: 'g2',
              name: 'BAR',
              departmentId: 'd2',
              sortOrder: 2,
              isActive: true,
              department: { name: 'FOH' },
            },
          },
          {
            supplierGroup: {
              id: 'g1',
              name: 'KITCHEN',
              departmentId: 'd1',
              sortOrder: 1,
              isActive: false,
              department: { name: 'BOH' },
            },
          },
        ],
      },
      {
        id: 's2',
        name: 'OLD SUPPLIER',
        venueId: 'v1',
        dropOffGuide: { id: 'g2', title: 'DELETED GUIDE', status: 'PUBLISHED', guideType: 'SUPPLIER_INFO', deletedAt: new Date() },
      },
      {
        id: 's4',
        name: 'RE-TYPED SUPPLIER',
        venueId: 'v1',
        dropOffGuide: { id: 'g4', title: 'NOW A HOW TO', status: 'PUBLISHED', guideType: 'HOW_TO', deletedAt: null },
      },
      {
        id: 's5',
        name: 'SHARED SUPPLIER',
        venueId: 'v1',
        dropOffGuide: {
          id: 'g5',
          title: 'SHARED DROP-OFF',
          status: 'PUBLISHED',
          guideType: 'SUPPLIER_INFO',
          deletedAt: null,
          shareEnabled: true,
          shareToken: 'shared-token-0123456789abcdef0123456789abcdef',
        },
      },
      { id: 's3', name: 'NO GUIDE', venueId: 'v1', dropOffGuide: null },
    ])
  })

  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)

    const res = await GET(request())

    expect(res.status).toBe(401)
    expect(prisma.supplier.findMany).not.toHaveBeenCalled()
  })

  it('requires the inventory view grant', async () => {
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }))

    const res = await GET(request())

    expect(res.status).toBe(403)
    expect(prisma.supplier.findMany).not.toHaveBeenCalled()
  })

  it('returns the live drop-off guide and hides a soft-deleted or re-typed one', async () => {
    const res = await GET(request())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.supplier.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null },
        include: expect.objectContaining({ dropOffGuide: expect.any(Object) }),
      }),
    )
    expect(body[0].dropOffGuide).toEqual({
      id: 'g1',
      title: 'BIDFOOD DROP-OFF',
      status: 'PUBLISHED',
      guideType: 'SUPPLIER_INFO',
      shareEnabled: false,
      shareUrl: null,
    })
    expect(body[0]).toMatchObject({
      deliveryDays: [1, 4],
      orderingDays: [3],
      minimumDeliverySpend: 150,
      minimumOrderQty: 2,
      freightCharge: 20,
      freightFreeThreshold: 250,
      repName: 'JANE DOE',
      repRole: 'ACCOUNT MANAGER',
      repEmail: 'jane@bidfood.co.nz',
      repPhone: '0800 123',
    })
    expect(body[0].groups).toEqual([
      {
        id: 'g1',
        name: 'KITCHEN',
        departmentId: 'd1',
        departmentName: 'BOH',
        sortOrder: 1,
        isActive: false,
      },
      {
        id: 'g2',
        name: 'BAR',
        departmentId: 'd2',
        departmentName: 'FOH',
        sortOrder: 2,
        isActive: true,
      },
    ])
    // Supplier list payloads expose only derived portal flags — never the hash.
    expect(body[0]).toMatchObject({
      portalEnabled: true,
      portalSharedAt: '2026-12-01T10:00:00.000Z',
    })
    expect(body[0]).not.toHaveProperty('portalShareTokenHash')
    expect(body[0]).not.toHaveProperty('portalShareEnabled')
    expect(body[0]).not.toHaveProperty('portalShareCreatedAt')
    expect(body[1]).toMatchObject({ portalEnabled: false, portalSharedAt: null })
    expect(JSON.stringify(body)).not.toContain('HASH-SECRET-TOKEN')
    expect(JSON.stringify(body)).not.toMatch(/portalShareTokenHash|portalShareEnabled|portalShareCreatedAt/)
    expect(body[1].groups).toEqual([])
    expect(prisma.supplier.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          supplierGroups: expect.objectContaining({
            where: { supplierGroup: { deletedAt: null } },
          }),
        }),
      }),
    )
    expect(body[1].dropOffGuide).toBeNull()
    expect(body[2].dropOffGuide).toBeNull()
    expect(body[3].dropOffGuide).toEqual({
      id: 'g5',
      title: 'SHARED DROP-OFF',
      status: 'PUBLISHED',
      guideType: 'SUPPLIER_INFO',
      shareEnabled: true,
      shareUrl: expect.stringMatching(/\/g\/shared-token-0123456789abcdef0123456789abcdef$/),
    })
    expect(body[3].dropOffGuide).not.toHaveProperty('shareToken')
    expect(body[4].dropOffGuide).toBeNull()
    // Supplier list payloads never expose ordering-account credentials (#679).
    expect(JSON.stringify(body)).not.toMatch(/passwordEncrypted|orderingAccounts|credentialReveals|"v1:/)
  })

  it('locks a manager to their own venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v-manager' } })

    await GET(request('v-other'))

    expect(prisma.supplier.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v-manager', deletedAt: null } }),
    )
  })
})

describe('POST /api/admin/suppliers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    prisma.supplierGroup.findMany.mockResolvedValue([])
    prisma.supplier.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 's-new',
      ...data,
    }))
  })

  it('saves all ordering, delivery and representative fields', async () => {
    const res = await POST(
      postRequest({
        name: ' bidfood ',
        contact: 'JO',
        deliveryDays: [4, 1, 1],
        orderingDays: [3],
        minimumDeliverySpend: '150.50',
        minimumOrderQty: '2.5',
        freightCharge: 20,
        freightFreeThreshold: '250',
        repName: ' Jane Doe ',
        repRole: 'Account Manager',
        repEmail: ' jane@example.com ',
        repPhone: ' 021 555 ',
        leadTimeDays: '2',
        deliveryWindowFrom: '06:00',
        deliveryWindowTo: '12:00',
        deliveryMethod: 'COURIER',
        orderCutoffDay: 2,
        orderCutoffTime: '15:00',
        orderingMethods: ['PORTAL', 'EMAIL', 'EMAIL'],
        orderingUrl: ' https://portal.example.com/order ',
        orderingNotes: '  Call before 8am  ',
      }),
    )

    expect(res.status).toBe(201)
    expect(prisma.supplier.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        name: 'BIDFOOD',
        deliveryDays: [1, 4],
        orderingDays: [3],
        minimumDeliverySpend: 150.5,
        minimumOrderQty: 2.5,
        freightCharge: 20,
        freightFreeThreshold: 250,
        repName: 'Jane Doe',
        repRole: 'Account Manager',
        repEmail: 'jane@example.com',
        repPhone: '021 555',
        leadTimeDays: 2,
        deliveryWindowFrom: '06:00',
        deliveryWindowTo: '12:00',
        deliveryMethod: 'COURIER',
        orderCutoffDay: 2,
        orderCutoffTime: '15:00',
        orderingMethods: ['EMAIL', 'PORTAL'],
        orderingUrl: 'https://portal.example.com/order',
        orderingNotes: 'Call before 8am',
      }),
    })
  })

  it('defaults omitted terms to empty days, null numbers and blank strings', async () => {
    const res = await POST(postRequest({ name: 'PLAIN SUPPLIER', repName: '  ' }))

    expect(res.status).toBe(201)
    expect(prisma.supplier.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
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
        leadTimeDays: null,
        deliveryWindowFrom: null,
        deliveryWindowTo: null,
        deliveryMethod: null,
        orderCutoffDay: null,
        orderCutoffTime: null,
        orderingMethods: [],
        orderingUrl: null,
        orderingNotes: null,
      }),
    })
  })

  it('saves optional groupIds as nested memberships after venue validation', async () => {
    prisma.supplierGroup.findMany.mockResolvedValue([{ id: 'g1' }, { id: 'g2' }])

    const res = await POST(
      postRequest({ name: 'GROUPED SUPPLIER', groupIds: ['g1', 'g2', 'g1'] }),
    )

    expect(res.status).toBe(201)
    expect(prisma.supplierGroup.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['g1', 'g2'] }, venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.supplier.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        supplierGroups: {
          create: [{ supplierGroupId: 'g1' }, { supplierGroupId: 'g2' }],
        },
      }),
    })
  })

  it('rejects malformed, foreign or deleted groupIds with 400', async () => {
    const malformed = await POST(postRequest({ name: 'X', groupIds: 'g1' }))
    expect(malformed.status).toBe(400)

    prisma.supplierGroup.findMany.mockResolvedValue([{ id: 'g1' }])
    const foreign = await POST(postRequest({ name: 'X', groupIds: ['g1', 'g-dead'] }))
    expect(foreign.status).toBe(400)
    expect(prisma.supplier.create).not.toHaveBeenCalled()
  })

  it('strips supplier portal secrets from the create response and adds derived flags', async () => {
    prisma.supplier.create.mockResolvedValueOnce({
      id: 's-new',
      name: 'BIDFOOD',
      portalShareEnabled: true,
      portalShareCreatedAt: new Date('2026-12-01T10:00:00.000Z'),
      portalShareTokenHash: 'HASH-SECRET-TOKEN',
    })

    const res = await POST(postRequest({ name: 'BIDFOOD' }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toMatchObject({
      id: 's-new',
      portalEnabled: true,
      portalSharedAt: '2026-12-01T10:00:00.000Z',
    })
    expect(JSON.stringify(body)).not.toMatch(
      /portalShareTokenHash|portalShareEnabled|portalShareCreatedAt|HASH-SECRET-TOKEN/,
    )
  })

  it('rejects invalid weekdays, money, timing and ordering fields with 400', async () => {
    const cases: Record<string, unknown>[] = [
      { name: 'BAD DAYS', deliveryDays: [7] },
      { name: 'NON-ARRAY DAYS', orderingDays: 'MON' },
      { name: 'FRACTIONAL DAY', deliveryDays: [1.5] },
      { name: 'NEGATIVE SPEND', minimumDeliverySpend: -1 },
      { name: 'JUNK SPEND', minimumDeliverySpend: '12abc' },
      { name: 'NEGATIVE QTY', minimumOrderQty: '-2' },
      { name: 'JUNK FREIGHT', freightCharge: 'free' },
      { name: 'INFINITY THRESHOLD', freightFreeThreshold: 'Infinity' },
      { name: 'NEGATIVE LEAD TIME', leadTimeDays: -1 },
      { name: 'FRACTIONAL LEAD TIME', leadTimeDays: 1.5 },
      { name: 'SHORT TIME', deliveryWindowFrom: '6:00', deliveryWindowTo: '12:00' },
      { name: 'HALF WINDOW', deliveryWindowFrom: '06:00' },
      { name: 'BACKWARDS WINDOW', deliveryWindowFrom: '12:00', deliveryWindowTo: '06:00' },
      { name: 'BAD METHOD', deliveryMethod: 'DRONE' },
      { name: 'BAD CUTOFF DAY', orderCutoffDay: 7, orderCutoffTime: '15:00' },
      { name: 'HALF CUTOFF', orderCutoffTime: '15:00' },
      { name: 'BAD CUTOFF TIME', orderCutoffDay: 2, orderCutoffTime: '3pm' },
      { name: 'BAD ORDERING METHODS', orderingMethods: ['EMAIL', 'DRONE'] },
      { name: 'NON-LIST ORDERING METHODS', orderingMethods: 'EMAIL' },
      { name: 'BAD ORDERING URL', orderingUrl: 'javascript:alert(1)' },
    ]
    for (const body of cases) {
      const res = await POST(postRequest(body))
      const json = await res.json()
      expect(res.status).toBe(400)
      expect(json.error).toBeTruthy()
    }
    expect(prisma.supplier.create).not.toHaveBeenCalled()
  })
})
