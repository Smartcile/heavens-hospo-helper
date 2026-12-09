import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, resolveScopedVenueId, bcrypt, resolveSwiftPosIdentity, fetchLookups } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    staff: { findMany: vi.fn(), update: vi.fn(), create: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  bcrypt: { hash: vi.fn(), compare: vi.fn() },
  resolveSwiftPosIdentity: vi.fn(),
  fetchLookups: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('bcryptjs', () => ({ default: bcrypt }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return { ...actual, fetchLookups }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({ resolveSwiftPosIdentity }))

import { GET, POST } from './route'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { encryptSecret } from '@/lib/secret-encryption.server'

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)
const getReq = () =>
  ({
    nextUrl: new URL('http://localhost/api/admin/swiftpos/staff'),
    json: async () => null,
  }) as unknown as NextRequest

const target = {
  id: 's1',
  firstName: 'BEA',
  lastName: 'HORAN',
  swiftPosId: null,
  isActive: true,
  pin: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.venue.findUnique.mockResolvedValue({
    id: 'v1',
    name: 'VENUE',
    swiftPosBaseUrl: 'http://swift:5080',
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
  })
  prisma.staff.findMany.mockResolvedValue([target])
  prisma.staff.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ id: 's1', ...data }),
  )
  bcrypt.hash.mockResolvedValue('hashed-pin')
  bcrypt.compare.mockResolvedValue(false)
  fetchLookups.mockResolvedValue({})
  resolveSwiftPosIdentity.mockResolvedValue({
    status: 'OK',
    service: 'SwiftDOSNet',
    apiVersion: '1',
    authMode: 'none',
    message: 'SWIFTDOSNET — API 1 — AUTH NONE',
    canProceed: true,
  })
})

describe('GET /api/admin/swiftpos/staff identity guard', () => {
  it('blocks the clerk list on a MISMATCH before calling SwiftDOSnet', async () => {
    resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      service: 'OtherPOS',
      apiVersion: '1',
      authMode: 'none',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      canProceed: false,
    })

    const res = await GET(getReq())

    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(fetchLookups).not.toHaveBeenCalled()
  })

  it('returns a clear AUTH FAILED body on a 401 lookup', async () => {
    fetchLookups.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )

    const res = await GET(getReq())
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body.authFailed).toBe(true)
    expect(body.vendorCode).toBe('AUTH_INVALID')
  })

  it('returns the same clear message on a 403 scope denial', async () => {
    fetchLookups.mockRejectedValue(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )

    const res = await GET(getReq())
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body.authFailed).toBe(true)
    expect(body.vendorCode).toBe('SCOPE_DENIED')
  })

  it('passes the stored Bearer token to the lookup call on a TOKEN-mode venue', async () => {
    const token = 'sdos_StaffToken1234'
    prisma.venue.findUnique.mockResolvedValue({
      id: 'v1',
      name: 'VENUE',
      swiftPosBaseUrl: 'http://swift:5080',
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: encryptSecret(token),
    })

    const res = await GET(getReq())

    expect(res.status).toBe(200)
    expect(fetchLookups).toHaveBeenCalledWith(
      expect.objectContaining({ authMode: 'TOKEN', authToken: token }),
    )
  })
})

describe('POST /api/admin/swiftpos/staff LINK', () => {
  it('sets the worker PIN from the clerk id when the staff has no PIN', async () => {
    const res = await POST(req({ action: 'LINK', clerkId: '15', staffId: 's1' }))

    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          swiftPosId: '15',
          pin: 'hashed-pin',
          pinEncrypted: expect.stringMatching(/^v1:/),
        },
      }),
    )
    expect(await res.json()).toMatchObject({ ok: true, pinSet: true })
  })

  it('keeps an existing PIN (even when it matches the clerk id)', async () => {
    prisma.staff.findMany.mockResolvedValue([{ ...target, pin: 'existing-hash' }])
    bcrypt.compare.mockResolvedValue(true)

    const res = await POST(req({ action: 'LINK', clerkId: '15', staffId: 's1' }))

    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { swiftPosId: '15' } }),
    )
    expect(await res.json()).toMatchObject({
      pinSet: false,
      pinWarning: 'PIN ALREADY SET FROM CLERK ID',
    })
  })

  it('links without a PIN when another staff member already uses it', async () => {
    prisma.staff.findMany.mockResolvedValue([
      target,
      { id: 's2', firstName: 'SAM', lastName: 'WILSON', swiftPosId: null, isActive: true, pin: 'other-hash' },
    ])
    bcrypt.compare.mockImplementation(
      async (plain: string, hash: string) => plain === '15' && hash === 'other-hash',
    )

    const res = await POST(req({ action: 'LINK', clerkId: '15', staffId: 's1' }))

    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { swiftPosId: '15' } }),
    )
    expect(await res.json()).toMatchObject({
      pinSet: false,
      pinWarning: 'NO PIN SET — PIN 15 IS ALREADY IN USE BY SAM WILSON',
    })
  })
})

describe('POST /api/admin/swiftpos/staff CREATE', () => {
  beforeEach(() => {
    prisma.staff.findMany.mockResolvedValue([])
    prisma.staff.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ id: 's9', ...data }),
    )
  })

  it('creates the staff member with the clerk PIN and its encrypted copy', async () => {
    const res = await POST(req({ action: 'CREATE', clerkId: '15', clerkName: 'NEW PERSON' }))

    expect(res.status).toBe(201)
    expect(prisma.staff.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          swiftPosId: '15',
          pin: 'hashed-pin',
          pinEncrypted: expect.stringMatching(/^v1:/),
        }),
      }),
    )
  })
})
