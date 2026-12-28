import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  getServerSession,
  guardAccess,
  canAccess,
  ivvyBookingPanel,
  refreshIvvyBeos,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  ivvyBookingPanel: vi.fn(),
  refreshIvvyBeos: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/ivvy.server', () => ({ ivvyBookingPanel, refreshIvvyBeos }))

import { GET } from './route'

const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const PANEL = {
  sharedRoom: false,
  booking: {
    id: 55,
    name: 'SMITH WEDDING',
    code: 'ABC123',
    status: 'CONFIRMED',
    contact: 'JANE SMITH',
    pax: 120,
    date: '2026-12-12',
    startTime: '18:00',
    endTime: '23:00',
    areaName: 'BALLROOM',
    beoNumbers: ['BEO-001'],
  },
  beos: [],
  importedEventId: null,
}

function get(query = '') {
  return new NextRequest(`http://localhost/api/admin/ivvy/beos${query}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(MANAGER)
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  ivvyBookingPanel.mockResolvedValue(PANEL)
  refreshIvvyBeos.mockResolvedValue({ ok: true, downloaded: 0, skipped: 0, errors: [] })
})

describe('GET /api/admin/ivvy/beos', () => {
  it('returns the BEO panel for an owned booking with refresh enabled', async () => {
    const res = await GET(get('?bookingId=55'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({
      sharedRoom: false,
      canImport: true,
      canRefresh: true,
      refreshErrors: [],
    })
  })

  it('keeps refresh disabled for a shared-room booking while allowing import (#456)', async () => {
    ivvyBookingPanel.mockResolvedValue({ ...PANEL, sharedRoom: true })
    const res = await GET(get('?bookingId=55'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ sharedRoom: true, canImport: true, canRefresh: false })
  })

  it('refuses a refresh request on a shared-room booking without calling iVvy (#456)', async () => {
    ivvyBookingPanel.mockResolvedValue({ ...PANEL, sharedRoom: true })
    const res = await GET(get('?bookingId=55&refresh=1'))
    expect(res.status).toBe(403)
    expect(refreshIvvyBeos).not.toHaveBeenCalled()
  })

  it('refreshes an owned booking on request', async () => {
    const res = await GET(get('?bookingId=55&refresh=1'))
    expect(res.status).toBe(200)
    expect(refreshIvvyBeos).toHaveBeenCalledWith('v1', 55)
    expect(ivvyBookingPanel).toHaveBeenCalledTimes(2)
  })

  it('404s a booking that is not in this venue’s calendar', async () => {
    ivvyBookingPanel.mockResolvedValue(null)
    const res = await GET(get('?bookingId=55'))
    expect(res.status).toBe(404)
  })

  it('400s an invalid booking id', async () => {
    const res = await GET(get('?bookingId=nope'))
    expect(res.status).toBe(400)
  })

  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(get('?bookingId=55'))).status).toBe(401)
  })
})
