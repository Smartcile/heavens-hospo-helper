import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, loadParkingLiveBoard } = vi.hoisted(
  () => ({
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    resolveScopedVenueId: vi.fn(),
    loadParkingLiveBoard: vi.fn(),
  }),
)

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/parking-live.server', () => ({ loadParkingLiveBoard }))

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
import { GET } from './route'

const SESSION = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } }

const BOARD = {
  generatedAt: '2026-11-29T10:00:00.000Z',
  timezone: 'Pacific/Auckland',
  types: [],
  totals: {
    types: 0,
    parked: 0,
    starting: 0,
    capacity: null,
    remaining: null,
    fullTypes: 0,
    softHitsToday: 0,
    hardHitsToday: 0,
  },
}

function get() {
  return new NextRequest('http://localhost/api/admin/parking/live')
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue(SESSION)
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  loadParkingLiveBoard.mockResolvedValue(BOARD)
})

describe('GET /api/admin/parking/live', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(get())).status).toBe(401)
    expect(loadParkingLiveBoard).not.toHaveBeenCalled()
  })

  it('guards the parking view permission', async () => {
    guardAccess.mockResolvedValue(new Response(null, { status: 403 }))
    expect((await GET(get())).status).toBe(403)
    expect(loadParkingLiveBoard).not.toHaveBeenCalled()
  })

  it('rejects a venue the session cannot access', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'Forbidden' })
    expect((await GET(get())).status).toBe(403)
    expect(loadParkingLiveBoard).not.toHaveBeenCalled()
  })

  it('loads the scoped venue and answers no-store', async () => {
    const res = await GET(get())

    expect(res.status).toBe(200)
    expect(loadParkingLiveBoard).toHaveBeenCalledWith({ venueId: 'v1' })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ ...BOARD, shared: false, canEdit: true, sharedFrom: null })
  })

  it('reads a shared receiver live board from the source venue with additive flags (#424)', async () => {
    resolveScopedVenueId.mockReturnValue({ venueId: 'REC' })
    const sharedFrom = { venueId: 'SRC', venueName: 'SOURCE VENUE' }
    resolveFtpContext.mockResolvedValue({
      ok: true,
      context: {
        ...ownFtpContext('REC'),
        consumerVenueName: 'RECEIVER VENUE',
        effectiveVenueId: 'SRC',
        effectiveVenueName: 'SOURCE VENUE',
        shared: true,
        sourceVenueId: 'SRC',
        sourceVenueName: 'SOURCE VENUE',
        sharedFrom,
      },
    })

    const res = await GET(get())
    expect(res.status).toBe(200)
    expect(loadParkingLiveBoard).toHaveBeenCalledWith({ venueId: 'SRC' })
    expect(await res.json()).toMatchObject({ shared: true, canEdit: false, sharedFrom })
  })

  it('fails closed when the shared link is broken (#424)', async () => {
    resolveFtpContext.mockResolvedValue({
      ok: false,
      status: 409,
      error: 'SHARING IS OFF — RE-ENABLE SHARING OR CLEAR THE FREE THE PARKING LINK',
    })
    const res = await GET(get())
    expect(res.status).toBe(409)
    expect(loadParkingLiveBoard).not.toHaveBeenCalled()
  })
})
