import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  getServerSession,
  resolveScopedVenueId,
  memberFindFirst,
  memberUpdate,
  typeFindFirst,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  memberFindFirst: vi.fn(),
  memberUpdate: vi.fn(),
  typeFindFirst: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({
  Prisma: {},
  prisma: {
    member: { findFirst: memberFindFirst, update: memberUpdate },
    ftpParkingType: { findFirst: typeFindFirst },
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
import { PUT } from './route'

vi.mock('@/lib/permissions', async () => {
  const { NextResponse } = await import('next/server')
  const systemKey = (key?: string) =>
    String(key ?? '').startsWith('settings.') ||
    key === 'team.staff.purge' ||
    key === 'bookings.bookings.override'
  const allowed = (
    session: { user?: { role?: string } } | null | undefined,
    key?: string,
  ) => {
    if (!session) return false
    const role = session.user?.role
    if (role === 'ADMIN') return true
    if (role === 'MANAGER') return !systemKey(key)
    return false
  }
  const deny = (session: unknown) =>
    NextResponse.json(
      { error: session ? 'Forbidden' : 'Unauthorized' },
      { status: session ? 403 : 401 },
    )
  return {
    guardGlobalAccess: vi.fn(async (session: { user?: { role?: string } } | null, key?: string) =>
      allowed(session, key) ? null : deny(session),
    ),
    guardAccess: vi.fn(async (session: { user?: { role?: string } } | null, _req: unknown, key?: string) =>
      allowed(session, key) ? null : deny(session),
    ),
    sessionHasPermissionAnywhere: vi.fn(async (session: { user?: { role?: string } } | null, key?: string) =>
      allowed(session, key),
    ),
    staffHasPermission: vi.fn(async () => true),
    canAccess: vi.fn(async (session: { user?: { role?: string } } | null, _req: unknown, key?: string) =>
      allowed(session, key),
    ),
    canAccessAtVenue: vi.fn(async () => true),
    resolveAccess: (grants: string[], key: string) => grants.includes(key),
    effectiveGrants: vi.fn(async () => ({ grants: [] })),
    guardFtpManage: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.integrations.manage') ? null : deny(session),
    ),
    canManageFtp: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.integrations.manage'),
    ),
    canManageVenueSharing: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.sharing.manage'),
    ),
    guardVenueSharingManage: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.sharing.manage') ? null : deny(session),
    ),
    sessionGrantedAreas: vi.fn(async () => []),
  }
})

const ROW = {
  id: 'm1',
  venueId: 'v1',
  membershipNumber: '12345',
  firstName: 'TEST',
  lastName: 'MEMBER',
  email: null,
  phone: null,
  parkingTypeId: 't1',
  isActive: true,
  isTest: false,
  savePlates: true,
  notes: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
  parkingType: { id: 't1', name: 'RAYC' },
  plates: [],
}

const VALID = {
  membershipNumber: '12345',
  firstName: 'Test',
  lastName: 'Member',
  parkingTypeId: 't1',
}

function req(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/parking/ftp/test-members/m1', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  memberFindFirst
    .mockResolvedValueOnce(ROW)
    .mockResolvedValueOnce(null)
  typeFindFirst.mockResolvedValue({ id: 't1' })
  memberUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...ROW,
    ...data,
  }))
})

describe('PUT /api/admin/parking/ftp/test-members/[id]', () => {
  it('persists an explicit savePlates preference', async () => {
    const res = await PUT(req({ ...VALID, savePlates: false }), {
      params: { id: 'm1' },
    })
    expect(res?.status).toBe(200)
    expect(memberUpdate.mock.calls[0][0].data).toMatchObject({ savePlates: false })
  })

  it('leaves savePlates untouched when the caller omits it', async () => {
    const res = await PUT(req(VALID), { params: { id: 'm1' } })
    expect(res?.status).toBe(200)
    expect(memberUpdate.mock.calls[0][0].data).not.toHaveProperty('savePlates')
  })
})
