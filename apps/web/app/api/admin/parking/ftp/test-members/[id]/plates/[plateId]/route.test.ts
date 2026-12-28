import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  getServerSession,
  resolveScopedVenueId,
  memberFindFirst,
  applyMemberPlateAction,
  removeMemberPlate,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  memberFindFirst: vi.fn(),
  applyMemberPlateAction: vi.fn(),
  removeMemberPlate: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/ftp-member-plates.server', () => ({
  applyMemberPlateAction,
  removeMemberPlate,
}))
vi.mock('@hospo-ops/db', () => ({
  prisma: { member: { findFirst: memberFindFirst } },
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
import { DELETE, PATCH } from './route'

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

function req(method: 'PATCH' | 'DELETE', body?: Record<string, unknown>) {
  return new NextRequest(
    'http://localhost/api/admin/parking/ftp/test-members/m1/plates/p1',
    {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  )
}

const PARAMS = { params: { id: 'm1', plateId: 'p1' } }
const PLATES = [{ id: 'p2', plate: 'XYZ789', isDefault: true }]

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  memberFindFirst.mockResolvedValue({ id: 'm1' })
  applyMemberPlateAction.mockResolvedValue({ ok: true, plates: PLATES })
  removeMemberPlate.mockResolvedValue({ ok: true })
})

describe('PATCH/DELETE /api/admin/parking/ftp/test-members/[id]/plates/[plateId]', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await PATCH(req('PATCH', { action: 'SET_DEFAULT' }), PARAMS)
    expect(res?.status).toBe(401)
  })

  it('refuses a member outside the scoped venue', async () => {
    memberFindFirst.mockResolvedValue(null)
    const res = await PATCH(req('PATCH', { action: 'SET_DEFAULT' }), PARAMS)
    expect(res?.status).toBe(404)
    expect(applyMemberPlateAction).not.toHaveBeenCalled()
  })

  it('sets a plate as the default through the shared helper', async () => {
    const res = await PATCH(req('PATCH', { action: 'SET_DEFAULT' }), PARAMS)
    expect(res?.status).toBe(200)
    expect(await res!.json()).toEqual({ ok: true, plates: PLATES })
    expect(applyMemberPlateAction).toHaveBeenCalledWith({
      venueId: 'v1',
      memberId: 'm1',
      plateId: 'p1',
      action: 'SET_DEFAULT',
    })
  })

  it('returns 404 for an unknown plate on PATCH', async () => {
    applyMemberPlateAction.mockResolvedValue({
      ok: false,
      reason: 'NOT_FOUND',
      plates: [],
    })
    const res = await PATCH(req('PATCH', { action: 'REMOVE' }), PARAMS)
    expect(res?.status).toBe(404)
    expect(applyMemberPlateAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'REMOVE' }),
    )
  })

  it('removes (retires) a plate through the shared helper', async () => {
    const res = await DELETE(req('DELETE'), PARAMS)
    expect(res?.status).toBe(200)
    expect(await res!.json()).toEqual({ ok: true })
    expect(removeMemberPlate).toHaveBeenCalledWith({
      venueId: 'v1',
      memberId: 'm1',
      plateId: 'p1',
    })
  })

  it('returns 404 for an unknown plate on DELETE', async () => {
    removeMemberPlate.mockResolvedValue({ ok: false, reason: 'NOT_FOUND' })
    const res = await DELETE(req('DELETE'), PARAMS)
    expect(res?.status).toBe(404)
  })
})
