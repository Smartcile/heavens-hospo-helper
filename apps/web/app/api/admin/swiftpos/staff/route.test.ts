import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  bcrypt,
  resolveSwiftPosIdentity,
  fetchLookups,
} = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), create: vi.fn() },
    swiftPosStaffSyncRun: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    swiftPosStaffLinkEvent: { findMany: vi.fn(), create: vi.fn() },
    swiftPosIgnoredClerk: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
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
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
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
  email: null,
  employeeNumber: null,
  isActive: true,
  pin: null,
  pinEncrypted: null,
}

const jane = {
  id: 's2',
  firstName: 'JANE',
  lastName: 'DOE',
  swiftPosId: null,
  email: null,
  employeeNumber: null,
  isActive: true,
  pin: null,
  pinEncrypted: null,
}

const RUN_ROW = {
  id: 'run1',
  source: 'MANUAL',
  status: 'OK',
  actorId: 'u1',
  clerkCount: 1,
  newCount: 0,
  renamedCount: 0,
  missingCount: 0,
  error: null,
  changes: null,
  startedAt: new Date('2026-12-15T18:00:00.000Z'),
  finishedAt: new Date('2026-12-15T18:00:01.000Z'),
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', name: 'ADMIN ONE', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.venue.findUnique.mockResolvedValue({
    id: 'v1',
    name: 'VENUE',
    timezone: 'Pacific/Auckland',
    swiftPosBaseUrl: 'http://swift:5080',
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
  })
  prisma.venue.findMany.mockResolvedValue([])
  prisma.staff.findMany.mockResolvedValue([target])
  prisma.staff.findFirst.mockResolvedValue(target)
  prisma.staff.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ ...target, ...data }),
  )
  prisma.staff.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ ...target, ...data, id: 's9' }),
  )
  prisma.swiftPosStaffSyncRun.findFirst.mockResolvedValue(null)
  prisma.swiftPosStaffSyncRun.findMany.mockResolvedValue([])
  prisma.swiftPosStaffSyncRun.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      ...RUN_ROW,
      ...data,
      id: 'run1',
      startedAt: (data.startedAt as Date | undefined) ?? RUN_ROW.startedAt,
      finishedAt: (data.finishedAt as Date | undefined) ?? RUN_ROW.finishedAt,
    }),
  )
  prisma.swiftPosStaffLinkEvent.findMany.mockResolvedValue([])
  prisma.swiftPosStaffLinkEvent.create.mockResolvedValue({ id: 'event1' })
  prisma.venue.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ id: 'v1', name: 'VENUE', ...data }),
  )
  prisma.swiftPosIgnoredClerk.findMany.mockResolvedValue([])
  prisma.swiftPosIgnoredClerk.findFirst.mockResolvedValue(null)
  prisma.swiftPosIgnoredClerk.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'ign-1',
      ...data,
      createdAt: new Date('2026-12-15T18:00:00.000Z'),
      deletedAt: null,
    }),
  )
  prisma.swiftPosIgnoredClerk.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
      id: where.id,
      clerkId: '9',
      clerkName: null,
      reason: null,
      createdById: null,
      createdByName: null,
      createdAt: new Date('2026-12-15T18:00:00.000Z'),
      deletedAt: null,
      ...data,
    }),
  )
  prisma.$transaction.mockImplementation(async (handler: unknown) => {
    if (typeof handler === 'function') {
      return (handler as (tx: typeof prisma) => Promise<unknown>)(prisma)
    }
    return handler
  })
  bcrypt.hash.mockResolvedValue('hashed-pin')
  bcrypt.compare.mockResolvedValue(false)
  fetchLookups.mockResolvedValue({ clerks: [] })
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

  it('returns the persisted run history and staff on a vendor failure', async () => {
    resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      service: 'OtherPOS',
      apiVersion: '1',
      authMode: 'none',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      canProceed: false,
    })
    prisma.swiftPosStaffSyncRun.findMany.mockResolvedValue([RUN_ROW])

    const res = await GET(getReq())
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.lastRun).toMatchObject({ id: 'run1', status: 'OK', clerkCount: 1 })
    expect(body.staff).toEqual([
      expect.objectContaining({ id: 's1', hasPin: false }),
    ])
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
      timezone: 'Pacific/Auckland',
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

  it('adds hasPin without exposing the PIN hash', async () => {
    prisma.staff.findMany.mockResolvedValue([{ ...target, pin: 'bcrypt-hash', pinEncrypted: 'v1:secret' }])

    const res = await GET(getReq())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.staff[0]).toMatchObject({ id: 's1', hasPin: true })
    expect(body.staff[0].pin).toBeUndefined()
    expect(body.staff[0].pinEncrypted).toBeUndefined()
  })

  it('returns ignored clerks, group fields, locations and the saved group map; ignored clerks are IGNORED (#444)', async () => {
    fetchLookups.mockResolvedValue({
      clerks: [
        { value: '1', text: 'API LOGIN', groupId: '1', groupName: 'ADMIN' },
        { value: '2', text: 'Jane Doe', groupId: '2', groupName: 'EATERY' },
      ],
      locations: [{ value: '10', text: 'Akarana Eatery' }],
    })
    prisma.venue.findUnique.mockResolvedValue({
      id: 'v1',
      name: 'VENUE',
      timezone: 'Pacific/Auckland',
      swiftPosBaseUrl: 'http://swift:5080',
      swiftPosAuthMode: 'NONE',
      swiftPosAuthToken: null,
      swiftPosClerkGroupMap: { '10': '2' },
    })
    prisma.staff.findMany.mockResolvedValue([jane])
    prisma.swiftPosIgnoredClerk.findMany.mockResolvedValue([
      {
        id: 'ign-1',
        clerkId: '1',
        clerkName: 'API LOGIN',
        reason: 'Vendor login',
        createdById: 'u1',
        createdByName: 'ADMIN ONE',
        createdAt: new Date('2026-12-15T17:00:00.000Z'),
        deletedAt: null,
      },
    ])

    const res = await GET(getReq())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.ignored).toEqual([
      {
        id: 'ign-1',
        clerkId: '1',
        clerkName: 'API LOGIN',
        reason: 'Vendor login',
        createdById: 'u1',
        createdByName: 'ADMIN ONE',
        createdAt: '2026-12-15T17:00:00.000Z',
      },
    ])
    expect(body.clerkGroupMap).toEqual({ '10': ['2'] })
    expect(body.locations).toEqual([{ id: '10', name: 'Akarana Eatery' }])
    expect(body.rows[0]).toMatchObject({
      clerkId: '1',
      status: 'IGNORED',
      groupId: '1',
      groupName: 'ADMIN',
      suggestedStaffId: null,
    })
    expect(body.rows[1]).toMatchObject({
      clerkId: '2',
      status: 'SUGGESTED',
      groupId: '2',
      groupName: 'EATERY',
      suggestedStaffId: 's2',
    })
  })
})

describe('POST /api/admin/swiftpos/staff LINK', () => {
  it('sets the worker PIN from the clerk id and audits the link', async () => {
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
    expect(prisma.swiftPosStaffLinkEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'LINK',
          clerkId: '15',
          actorId: 'u1',
          actorName: 'ADMIN ONE',
          pinSet: true,
          beforeJson: { swiftPosId: null },
          afterJson: { swiftPosId: '15' },
        }),
      }),
    )
    expect(JSON.stringify(prisma.swiftPosStaffLinkEvent.create.mock.calls)).not.toContain('hashed-pin')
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

  it('refuses LINK and BULK_LINK for a team.staff.view-only user', async () => {
    guardAccess.mockImplementation(async (_session: unknown, _req: unknown, key: string) =>
      key === 'team.staff.view'
        ? null
        : NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )

    const linkRes = await POST(req({ action: 'LINK', clerkId: '15', staffId: 's1' }))
    const bulkRes = await POST(req({ action: 'BULK_LINK', clerkIds: ['2'] }))

    expect(linkRes.status).toBe(403)
    expect(bulkRes.status).toBe(403)
    expect(prisma.staff.update).not.toHaveBeenCalled()
    expect(fetchLookups).not.toHaveBeenCalled()
  })

  it('links without a PIN when another staff member already uses it', async () => {
    prisma.staff.findMany.mockResolvedValue([
      target,
      { ...jane, firstName: 'SAM', lastName: 'WILSON', pin: 'other-hash' },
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

describe('POST /api/admin/swiftpos/staff UNLINK / CREATE', () => {
  it('unlinks and audits the previous clerk id', async () => {
    prisma.staff.findFirst.mockResolvedValue({ ...target, swiftPosId: '15' })

    const res = await POST(req({ action: 'UNLINK', staffId: 's1' }))

    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { swiftPosId: null } }),
    )
    expect(prisma.swiftPosStaffLinkEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'UNLINK',
          clerkId: '15',
          beforeJson: { swiftPosId: '15' },
          afterJson: { swiftPosId: null },
        }),
      }),
    )
  })

  it('creates the staff member with the clerk PIN and audits the create', async () => {
    prisma.staff.findMany.mockResolvedValue([])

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
    expect(prisma.swiftPosStaffLinkEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'CREATE', clerkId: '15', pinSet: true }),
      }),
    )
  })
})

describe('POST /api/admin/swiftpos/staff REFRESH', () => {
  it('uses team.staff.view, persists a manual run and returns rows', async () => {
    fetchLookups.mockResolvedValue({
      clerks: [{ value: '2', text: 'Jane Doe', email: 'jane@example.com' }],
    })
    prisma.staff.findMany.mockResolvedValue([{ ...jane, email: 'jane@example.com' }])

    const res = await POST(req({ action: 'REFRESH', venueId: 'v1' }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'team.staff.view',
    )
    expect(prisma.swiftPosStaffSyncRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ source: 'MANUAL', status: 'OK', clerkCount: 1 }),
      }),
    )
    expect(body).toMatchObject({ ok: true, venueId: 'v1' })
    expect(body.rows[0]).toMatchObject({
      clerkId: '2',
      status: 'SUGGESTED',
      suggestConfidence: 'HIGH',
      suggestReason: 'EMAIL MATCH',
      suggestedStaffId: 's2',
    })
  })

  it('persists a FAILED run on a vendor failure and still returns history', async () => {
    fetchLookups.mockRejectedValue(new Error('connection refused'))

    const res = await POST(req({ action: 'REFRESH', venueId: 'v1' }))
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(prisma.swiftPosStaffSyncRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ source: 'MANUAL', status: 'FAILED' }),
      }),
    )
    expect(body.run).toMatchObject({ status: 'FAILED' })
    expect(body.staff).toBeTruthy()
  })

  it('refuses a manager venue outside their scope', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    const res = await POST(req({ action: 'REFRESH', venueId: 'v2' }))
    expect(res.status).toBe(403)
    expect(prisma.swiftPosStaffSyncRun.create).not.toHaveBeenCalled()
  })

  it('returns the auth guard response', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(req({ action: 'REFRESH' }))
    expect(res.status).toBe(403)
    expect(fetchLookups).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/swiftpos/staff IGNORE_CLERK / UNIGNORE_CLERK / SAVE_CLERK_GROUP_MAP (#444)', () => {
  it('refuses IGNORE / UNIGNORE / SAVE mapping for a team.staff.view-only user', async () => {
    guardAccess.mockImplementation(async (_session: unknown, _req: unknown, key: string) =>
      key === 'team.staff.view'
        ? null
        : NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )

    const ignoreRes = await POST(req({ action: 'IGNORE_CLERK', venueId: 'v1', clerkId: '7' }))
    const unignoreRes = await POST(req({ action: 'UNIGNORE_CLERK', venueId: 'v1', clerkId: '7' }))
    const mapRes = await POST(
      req({ action: 'SAVE_CLERK_GROUP_MAP', venueId: 'v1', clerkGroupMap: {} }),
    )

    expect(ignoreRes.status).toBe(403)
    expect(unignoreRes.status).toBe(403)
    expect(mapRes.status).toBe(403)
    expect(prisma.swiftPosIgnoredClerk.findFirst).not.toHaveBeenCalled()
    expect(prisma.venue.update).not.toHaveBeenCalled()
  })

  it('ignores a clerk with an optional reason, audits it and enforces venue scope', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    const forbidden = await POST(
      req({ action: 'IGNORE_CLERK', venueId: 'v2', clerkId: '7' }),
    )
    expect(forbidden.status).toBe(403)

    resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
    const res = await POST(
      req({
        action: 'IGNORE_CLERK',
        venueId: 'v1',
        clerkId: '7',
        clerkName: 'API LOGIN',
        reason: 'Vendor login',
      }),
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ok: true,
      ignored: { clerkId: '7', clerkName: 'API LOGIN', reason: 'Vendor login' },
    })
    expect(prisma.swiftPosStaffLinkEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'IGNORE_CLERK',
          clerkId: '7',
          clerkName: 'API LOGIN',
          note: 'Vendor login',
          actorId: 'u1',
          actorName: 'ADMIN ONE',
        }),
      }),
    )
  })

  it('unignores an ignored clerk and 404s when it is not ignored', async () => {
    prisma.swiftPosIgnoredClerk.findFirst.mockResolvedValueOnce(null)
    const missing = await POST(req({ action: 'UNIGNORE_CLERK', venueId: 'v1', clerkId: '7' }))
    expect(missing.status).toBe(404)
    expect((await missing.json()).error).toBe('CLERK IS NOT IGNORED')

    prisma.swiftPosIgnoredClerk.findFirst.mockResolvedValueOnce({
      id: 'ign-1',
      clerkId: '7',
      clerkName: 'API LOGIN',
      reason: 'Vendor login',
      createdById: 'u1',
      createdByName: 'ADMIN ONE',
      createdAt: new Date('2026-12-15T00:00:00.000Z'),
      deletedAt: null,
    })
    const res = await POST(req({ action: 'UNIGNORE_CLERK', venueId: 'v1', clerkId: '7' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, clerkId: '7' })
    expect(prisma.swiftPosIgnoredClerk.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ign-1' },
        data: expect.objectContaining({ deletedAt: expect.any(Date) }),
      }),
    )
    expect(prisma.swiftPosStaffLinkEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'UNIGNORE_CLERK', clerkId: '7' }),
      }),
    )
  })

  it('saves the normalised location -> group map as arrays (legacy strings accepted)', async () => {
    const res = await POST(
      req({
        action: 'SAVE_CLERK_GROUP_MAP',
        venueId: 'v1',
        clerkGroupMap: { '10': [' 2 ', '2', ' 1 '], '11': '', '12': ' 3 ' },
      }),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      clerkGroupMap: { '10': ['1', '2'], '12': ['3'] },
    })
    expect(prisma.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'v1' },
        data: { swiftPosClerkGroupMap: { '10': ['1', '2'], '12': ['3'] } },
      }),
    )
  })
})

describe('POST /api/admin/swiftpos/staff BULK_LINK', () => {
  it('re-resolves suggestions, links the matching pair and skips stale rows', async () => {
    fetchLookups.mockResolvedValue({
      clerks: [
        { value: '2', text: 'Jane Doe' },
        { value: '3', text: 'Nobody Here' },
      ],
    })
    prisma.staff.findMany.mockResolvedValue([target, jane])

    const res = await POST(
      req({ action: 'BULK_LINK', venueId: 'v1', clerkIds: ['2', '3', '99'] }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({ ok: true, linked: 1, skipped: 2 })
    expect(body.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ clerkId: '2', status: 'LINKED', pinSet: true }),
        expect.objectContaining({ clerkId: '3', status: 'SKIPPED', reason: 'NO SUGGESTION' }),
        expect.objectContaining({ clerkId: '99', status: 'SKIPPED', reason: 'CLERK NO LONGER LISTED' }),
      ]),
    )
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 's2' },
        data: expect.objectContaining({ swiftPosId: '2' }),
      }),
    )
    expect(prisma.swiftPosStaffLinkEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'LINK', note: expect.stringContaining('BULK') }),
      }),
    )
  })

  it('caps a bulk batch at 20 and reports the overflow', async () => {
    const clerkIds = Array.from({ length: 21 }, (_, i) => String(100 + i))
    const res = await POST(req({ action: 'BULK_LINK', venueId: 'v1', clerkIds }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.linked).toBe(0)
    expect(body.skipped).toBe(21)
    expect(body.results.filter((r: { reason?: string }) => r.reason === 'CLERK NO LONGER LISTED')).toHaveLength(20)
    expect(body.results[20]).toMatchObject({
      clerkId: '120',
      status: 'SKIPPED',
      reason: 'MAX 20 PER BATCH',
    })
  })

  it('requires an array of clerk ids', async () => {
    const res = await POST(req({ action: 'BULK_LINK', venueId: 'v1' }))
    expect(res.status).toBe(400)
    expect(fetchLookups).not.toHaveBeenCalled()
  })
})

describe('SwiftPOS staff sync — shared SwiftPOS source + shared staff (#423)', () => {
  const SOURCE = {
    id: 'SRC',
    name: 'SOURCE VENUE',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true },
    sharedSwiftPosVenueId: null,
    swiftPosBaseUrl: 'http://swift-source:5080',
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    swiftPosTokenUpdatedAt: null,
    swiftPosTradingDayStart: '06:00',
    swiftPosSalesPullTime: '06:05',
    swiftPosSalesRefreshMinutes: 5,
    swiftPosDocketRefreshSeconds: 5,
  }

  it('GET reads clerks through the shared source connection', async () => {
    prisma.venue.findUnique.mockResolvedValue({
      id: 'v1',
      name: 'VENUE',
      timezone: 'Pacific/Auckland',
      swiftPosBaseUrl: null,
      swiftPosAuthMode: 'NONE',
      swiftPosAuthToken: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: 'SRC',
      sharedSwiftPosVenue: SOURCE,
    })
    fetchLookups.mockResolvedValue({ clerks: [] })
    const res = await GET(getReq())
    expect(res.status).toBe(200)
    expect(fetchLookups).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-source:5080' }),
    )
  })

  it('fails closed with 409 when the shared source has not enabled SWIFTPOS', async () => {
    prisma.venue.findUnique.mockResolvedValue({
      id: 'v1',
      name: 'VENUE',
      timezone: 'Pacific/Auckland',
      swiftPosBaseUrl: null,
      swiftPosAuthMode: 'NONE',
      swiftPosAuthToken: null,
      sharingEnabled: true,
      sharedSwiftPosVenueId: 'SRC',
      sharedSwiftPosVenue: { ...SOURCE, sharingScopes: null },
    })
    const res = await GET(getReq())
    expect(res.status).toBe(409)
    expect(fetchLookups).not.toHaveBeenCalled()
  })

  it('blocks a receiving-venue manager from editing a shared staff clerk link, but allows ADMIN', async () => {
    prisma.venue.findMany.mockResolvedValue([
      { id: 'HOME', name: 'HOME', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: { staff: true } },
    ])
    prisma.staff.findMany.mockResolvedValue([{ ...target, venueId: 'HOME' }])

    getServerSession.mockResolvedValue({ user: { id: 'm1', name: 'MANAGER', role: 'MANAGER', venueId: 'v1' } })
    const blocked = await POST(req({ action: 'LINK', venueId: 'v1', clerkId: '15', staffId: 's1' }))
    expect(blocked.status).toBe(403)
    expect((await blocked.json()).error).toContain('HOME VENUE')
    expect(prisma.staff.update).not.toHaveBeenCalled()

    getServerSession.mockResolvedValue({ user: { id: 'u1', name: 'ADMIN', role: 'ADMIN', venueId: 'v1' } })
    const allowed = await POST(req({ action: 'LINK', venueId: 'v1', clerkId: '15', staffId: 's1' }))
    expect(allowed.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalled()
  })
})
