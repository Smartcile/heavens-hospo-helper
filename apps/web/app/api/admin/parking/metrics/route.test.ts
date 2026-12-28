import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, loadParkingMetrics } = vi.hoisted(
  () => ({
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    resolveScopedVenueId: vi.fn(),
    loadParkingMetrics: vi.fn(),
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
vi.mock('@/lib/parking-metrics.server', () => ({ loadParkingMetrics }))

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

function get(query = '') {
  return new NextRequest(`http://localhost/api/admin/parking/metrics${query}`)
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
  loadParkingMetrics.mockResolvedValue({
    metrics: { plateEntries: 0 },
    range: { from: null, to: '2026-11-12T00:00:00.000Z', timezone: 'Pacific/Auckland' },
  })
})

describe('GET /api/admin/parking/metrics', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(get())).status).toBe(401)
  })

  it('guards the parking view permission', async () => {
    guardAccess.mockResolvedValue(new Response(null, { status: 403 }))
    expect((await GET(get())).status).toBe(403)
  })

  it('defaults to the last 30 days', async () => {
    const res = await GET(get())
    expect(res.status).toBe(200)
    expect(loadParkingMetrics).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'v1', from: expect.any(Date) }),
    )
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('passes a null from for all time', async () => {
    await GET(get('?range=all'))
    expect(loadParkingMetrics).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'v1', from: null }),
    )
  })

  it('falls back to 30 days for an unknown range', async () => {
    await GET(get('?range=nope'))
    const args = loadParkingMetrics.mock.calls[0][0]
    expect(args.from).toBeInstanceOf(Date)
  })
})
