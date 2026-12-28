import { mockFullStaffAccess, mockNoStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  getServerSession,
  resolveScopedVenueId,
  typeFindMany,
  typeFindFirst,
  typeCreate,
  hashAdminPin,
  healthFindFirst,
  encryptSecret,
  prismaStaffFindUnique,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  typeFindMany: vi.fn(),
  typeFindFirst: vi.fn(),
  typeCreate: vi.fn(),
  hashAdminPin: vi.fn(),
  healthFindFirst: vi.fn(),
  encryptSecret: vi.fn(() => 'v1:encrypted'),
  prismaStaffFindUnique: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/ftp-credentials.server', () => ({ hashAdminPin }))
vi.mock('@/lib/secret-encryption.server', () => ({ encryptSecret }))
vi.mock('@hospo-ops/db', () => ({
  prisma: {
    ftpParkingType: {
      findMany: typeFindMany,
      findFirst: typeFindFirst,
      create: typeCreate,
    },
    ftpClaim: { findMany: vi.fn().mockResolvedValue([]) },
    parkingHealthCheck: { findFirst: healthFindFirst },
    venue: { findUnique: vi.fn().mockResolvedValue({ timezone: 'Pacific/Auckland' }) },
    staff: { findUnique: prismaStaffFindUnique },
  },
}))

const { resolveFtpContext } = vi.hoisted(() => ({ resolveFtpContext: vi.fn() }))
vi.mock('@/lib/ftp-source.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ftp-source.server')>()
  return { ...actual, resolveFtpContext }
})

function ownFtpContext(venueId: string) {
  return {
    consumerVenueId: venueId,
    consumerVenueName: venueId,
    effectiveVenueId: venueId,
    effectiveVenueName: venueId,
    shared: false,
    sourceVenueId: null,
    sourceVenueName: null,
    sourceVenue: null,
    timezone: 'Pacific/Auckland',
    sharedFrom: null,
  }
}
import { GET, POST } from './route'

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    venueId: 'v1',
    name: 'RAYC',
    windowLabel: '4 HOURS',
    durationMinutes: 240,
    claimUrl: 'https://vpermit.com.au/tld/ClaimableEvents/Claim?code=12345',
    claimCode: '12345',
    contactName: 'TEST MEMBER',
    contactEmail: 'test@example.com',
    contactPhone: null,
    logPlates: true,
    plateRemovalRequiresPin: false,
    adminPinEnabled: false,
    adminPinHash: null,
    adminPinHint: null,
    healthCheckMode: 'BROWSER',
    healthPlate: 'STELLA',
    lastCheckAt: null,
    lastCheckOk: null,
    lastCheckMessage: null,
    sortOrder: 0,
    isActive: true,
    notes: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    ...overrides,
  }
}

function req(body?: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/parking/ftp/types', {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}

const VALID = {
  name: 'RAYC',
  claimUrl: 'https://vpermit.com.au/tld/ClaimableEvents/Claim?code=12345',
  contactName: 'Test Member',
  contactEmail: 'test@example.com',
  isActive: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  typeFindMany.mockResolvedValue([row({ _count: { members: 2, claims: 5 } })])
  typeFindFirst.mockResolvedValue(null)
  typeCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    row({ ...data, id: 'created' }),
  )
  hashAdminPin.mockResolvedValue('hashed-pin')
  healthFindFirst.mockResolvedValue(null)
  prismaStaffFindUnique.mockResolvedValue(mockFullStaffAccess())
})

describe('/api/admin/parking/ftp/types', () => {
  it('lists types with counts', async () => {
    const res = await GET(req())
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.types[0]).toMatchObject({ name: 'RAYC', memberCount: 2, claimCount: 5 })
  })

  it('exposes entry mode, one-off window, slots and usage', async () => {
    typeFindMany.mockResolvedValue([
      row({
        credentialMode: 'PIN',
        kioskPinHash: 'hash',
        kioskPinHint: '78',
        availableFrom: new Date('2026-11-29T00:00:00.000Z'),
        availableUntil: new Date('2026-11-29T00:00:00.000Z'),
        slotLimit: 2,
        _count: { members: 1, claims: 3 },
      }),
    ])

    const res = await GET(req())
    const body = await res.json()

    expect(body.types[0]).toMatchObject({
      credentialMode: 'PIN',
      kioskPinSet: true,
      availableFrom: '2026-11-29',
      availableUntil: '2026-11-29',
      slotLimit: 2,
      slotUsed: 0,
      slotFull: false,
    })
    expect(JSON.stringify(body)).not.toContain('kioskPinHash')
  })

  it('exposes the latest 5-minute claim-pipeline result per type', async () => {
    healthFindFirst.mockResolvedValue({
      checkedAt: new Date('2026-12-03T09:55:00.000Z'),
      ok: false,
      message: 'CLAIM PIPELINE FAILED: database down',
    })

    const res = await GET(req())
    const body = await res.json()

    expect(healthFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          venueId: 'v1',
          source: 'FTP_CLAIM_PIPELINE',
          typeId: 't1',
        }),
      }),
    )
    expect(body.types[0]).toMatchObject({
      pipelineCheckAt: '2026-12-03T09:55:00.000Z',
      pipelineCheckOk: false,
      pipelineCheckMessage: 'CLAIM PIPELINE FAILED: database down',
    })
  })

  it('rejects an invalid type', async () => {
    const res = await POST(req({ ...VALID, name: '' }))
    expect(res.status).toBe(422)
  })

  it('rejects a duplicate name', async () => {
    typeFindFirst.mockResolvedValue({ id: 'other' })
    const res = await POST(req(VALID))
    expect(res.status).toBe(409)
  })

  it('hashes an admin PIN, stores the encrypted copy and creates the type', async () => {
    const res = await POST(req({ ...VALID, adminPinEnabled: true, adminPin: '1234' }))
    expect(res.status).toBe(201)
    expect(hashAdminPin).toHaveBeenCalledWith('1234')
    expect(encryptSecret).toHaveBeenCalledWith('1234')
    const data = typeCreate.mock.calls[0][0].data
    expect(data).toMatchObject({
      venueId: 'v1',
      name: 'RAYC',
      adminPinEnabled: true,
      adminPinHash: 'hashed-pin',
      adminPinHint: '34',
      adminPinEncrypted: 'v1:encrypted',
    })
  })

  it('rejects plate-removal PIN when no admin PIN is supplied', async () => {
    const res = await POST(
      req({ ...VALID, plateRemovalRequiresPin: true, adminPinEnabled: true }),
    )
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({
      error: 'SET AN ADMIN PIN BEFORE REQUIRING IT FOR PLATE REMOVAL',
    })
    expect(typeCreate).not.toHaveBeenCalled()
  })

  it('rejects plate-removal PIN when the admin PIN switch is off', async () => {
    const res = await POST(req({ ...VALID, plateRemovalRequiresPin: true }))
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({
      error: 'SET AN ADMIN PIN BEFORE REQUIRING IT FOR PLATE REMOVAL',
    })
  })

  it('accepts plate-removal PIN with an admin PIN', async () => {
    const res = await POST(
      req({
        ...VALID,
        plateRemovalRequiresPin: true,
        adminPinEnabled: true,
        adminPin: '1234',
      }),
    )
    expect(res.status).toBe(201)
    expect(typeCreate.mock.calls[0][0].data).toMatchObject({
      plateRemovalRequiresPin: true,
      adminPinEnabled: true,
      adminPinHash: 'hashed-pin',
    })
  })

  it('rejects creating a PIN-mode type before the event PIN exists', async () => {
    const res = await POST(req({ ...VALID, credentialMode: 'PIN' }))
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({
      error: 'SAVE THE TYPE FIRST, THEN SET THE EVENT PIN AND CHOOSE SHARED PIN ENTRY',
    })
    expect(typeCreate).not.toHaveBeenCalled()
  })

  it('saves the entry mode, window and slot limit as dates and ints', async () => {
    const res = await POST(
      req({
        ...VALID,
        availableFrom: '2026-11-29',
        availableUntil: '2026-11-30',
        slotLimit: 50,
      }),
    )
    expect(res.status).toBe(201)
    expect(typeCreate.mock.calls[0][0].data).toMatchObject({
      credentialMode: 'MEMBER',
      availableFrom: new Date('2026-11-29T00:00:00.000Z'),
      availableUntil: new Date('2026-11-30T00:00:00.000Z'),
      slotLimit: 50,
    })
  })

  it('rejects a backwards event window', async () => {
    const res = await POST(
      req({ ...VALID, availableFrom: '2026-11-30', availableUntil: '2026-11-29' }),
    )
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({
      error: 'THE END DATE MUST BE ON OR AFTER THE START DATE',
    })
  })

  it('forbids a restricted manager from listing or creating types', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prismaStaffFindUnique.mockResolvedValue(mockNoStaffAccess())

    expect((await GET(req())).status).toBe(403)
    expect((await POST(req(VALID))).status).toBe(403)
    expect(typeFindMany).not.toHaveBeenCalled()
    expect(typeCreate).not.toHaveBeenCalled()
  })

  it('lets an unrestricted manager list types', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prismaStaffFindUnique.mockResolvedValue(mockFullStaffAccess())

    expect((await GET(req())).status).toBe(200)
  })
})
